#!/bin/bash
# First run: creates the 'pulse' role and database, loads schema.sql and the reference + customer data, and
# replaces the published default password with the generated one in Secrets Manager.
# Every run: syncs the app role's password and applies migrations not yet recorded in pulse.schema_migration.
#   db-setup.sh <release dir>
set -euo pipefail
rel="$1"
set -a; . /etc/pulse/pulse.conf; set +a
secret() { aws secretsmanager get-secret-value --secret-id "$1" --query SecretString --output text; }

export PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGSSLMODE=require
master=$(secret "$DB_MASTER_SECRET_ARN")
app_pw=$(secret "$DB_APP_SECRET_ARN" | jq -r .password)

# ---- As the RDS master user: role and database.
PGUSER=$(jq -r .username <<<"$master") PGPASSWORD=$(jq -r .password <<<"$master") \
  psql -v ON_ERROR_STOP=1 -q -d postgres -v app_pw="$app_pw" <<'SQL'
SELECT 'CREATE ROLE pulse LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pulse')\gexec
ALTER ROLE pulse WITH LOGIN PASSWORD :'app_pw';
GRANT pulse TO CURRENT_USER;
SELECT 'CREATE DATABASE pulse OWNER pulse' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'pulse')\gexec
SQL
unset master

# ---- As the app user: schema, data, migrations.
export PGUSER=pulse PGPASSWORD="$app_pw" PGDATABASE="$DB_NAME"
q() { psql -v ON_ERROR_STOP=1 -q "$@"; }

fresh=0
if [ -z "$(q -tAc "SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pulse'")" ]; then
  fresh=1
  echo "New database: loading schema, reference data and customer data"
  q -f "$rel/database/schema.sql"
  q -f "$rel/database/dml/01_reference_data.sql"
  q -f "$rel/database/dml/02_customer_data.sql"
  # The README's default password must not work on an internet-facing server.
  hash=$(secret "$INITIAL_PASSWORD_SECRET_ARN" | (cd "$rel/backend" && "$rel/venv/bin/python" -c \
    'import sys; from app.security import hash_password; print(hash_password(sys.stdin.read().strip()))'))
  q -v h="$hash" <<'SQL'
UPDATE pulse.auth_setting SET default_password_hash = :'h', default_set_at = now() WHERE id = 1;
SQL
fi

q -c "CREATE TABLE IF NOT EXISTS pulse.schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in "$rel"/database/migrations/*.sql; do
  [ -e "$f" ] || continue
  name=$(basename "$f")
  if [ -z "$(q -tA -v n="$name" <<<"SELECT 1 FROM pulse.schema_migration WHERE name = :'n'")" ]; then
    # schema.sql already contains every migration, so a new database only records them.
    if [ "$fresh" = 0 ]; then
      echo "Applying migration $name"
      q -f "$f"
    fi
    q -v n="$name" <<<"INSERT INTO pulse.schema_migration (name) VALUES (:'n')"
  fi
done
echo "Database ready."
