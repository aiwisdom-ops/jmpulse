#!/bin/bash
# Installs a PULSE release on the app server: code, Python packages, database setup and migrations,
# nginx and the systemd services. Run by /opt/pulse/bin/pulse-update (first boot, and every deploy via SSM).
#   install.sh <unpacked release dir>
set -euo pipefail
src="$1"
set -a; . /etc/pulse/pulse.conf; set +a

rel="/opt/pulse/releases/$(date -u +%Y%m%dT%H%M%SZ)"
echo "Installing PULSE release into $rel"
mkdir -p "$rel"
cp -r "$src/backend" "$src/frontend" "$src/database" "$src/server" "$rel/"

python3.12 -m venv "$rel/venv"
"$rel/venv/bin/pip" install --quiet --disable-pip-version-check -r "$rel/backend/requirements.txt"
chmod -R a+rX "$rel"

# Database: role, database, schema and data on first run; new migrations on every run.
bash "$rel/server/db-setup.sh" "$rel"

install -m 755 "$rel/server/run-pulse.sh" /opt/pulse/bin/run-pulse
install -m 644 "$rel/server/nginx.conf" /etc/nginx/nginx.conf
install -m 644 "$rel"/server/systemd/* /etc/systemd/system/
ln -sfn "$rel" /opt/pulse/current

systemctl daemon-reload
nginx -t
systemctl enable --now nginx
systemctl reload nginx
systemctl enable pulse-api.service pulse-notifications.timer pulse-holidays.timer
systemctl restart pulse-api.service
systemctl start pulse-notifications.timer pulse-holidays.timer

# Health check through nginx, the same path CloudFront uses.
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null http://127.0.0.1/api/v1/openapi.json; then
    echo "PULSE is up."
    ls -1dt /opt/pulse/releases/* | tail -n +4 | xargs -r rm -rf   # keep the last 3 releases
    exit 0
  fi
  sleep 2
done
echo "PULSE API did not become healthy:" >&2
journalctl -u pulse-api.service -n 80 --no-pager >&2
exit 1
