#!/bin/bash
# Starts PULSE with its secrets read from Secrets Manager at start-up (nothing is written to disk).
#   run-pulse api               the API (systemd: pulse-api.service)
#   run-pulse job <name>        one background job pass: holidays | notifications (systemd timers)
set -euo pipefail
set -a; . /etc/pulse/pulse.conf; set +a
secret() { aws secretsmanager get-secret-value --secret-id "$1" --query SecretString --output text; }

app_pw=$(secret "$DB_APP_SECRET_ARN" | jq -r .password)
export PULSE_DATABASE_URL="postgresql+psycopg://pulse:${app_pw}@${DB_HOST}:${DB_PORT}/${DB_NAME}?sslmode=require"
PULSE_FIELD_KEY=$(secret "$FIELD_KEY_SECRET_ARN")
export PULSE_FIELD_KEY
export PULSE_COOKIE_SECURE=true        # users always reach PULSE over HTTPS (CloudFront)
export PULSE_TRUSTED_PROXY_HOPS=1      # trust only the X-Forwarded-For entry CloudFront adds
export PULSE_RUN_JOBS=false            # jobs run once, from systemd timers, not in every API worker
unset app_pw

cd /opt/pulse/current/backend
py=/opt/pulse/current/venv/bin/python
case "${1:-api}" in
  api) exec "$py" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 2 --no-access-log --no-server-header ;;
  job) exec "$py" -m app.jobs "$2" ;;
  *) echo "usage: run-pulse api | job <holidays|notifications>" >&2; exit 2 ;;
esac
