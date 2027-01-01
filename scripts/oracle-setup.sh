#!/usr/bin/env bash
# One-time setup of the receptionist on an Ubuntu server (made for Oracle Cloud Always Free,
# works on any Ubuntu 22.04/24.04 VPS). Step-by-step guide: docs/ORACLE.md.
#
#   sudo bash scripts/oracle-setup.sh [your-domain]
#
# Without a domain it uses <public-ip>.sslip.io, which points at this server, so HTTPS works
# straight away. It installs Node 22 and Caddy (automatic HTTPS), opens ports 80 and 443,
# creates the settings file /etc/receptionist.env (secrets are typed in there, never here),
# and runs the app as a service that restarts by itself. Safe to run again.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Run with sudo: sudo bash $0 [domain]"; exit 1; fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="${SUDO_USER:-ubuntu}"
ENV_FILE=/etc/receptionist.env
DATA_DIR=/var/lib/receptionist
PORT=3000
export DEBIAN_FRONTEND=noninteractive

step() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

[[ -f "$APP_DIR/package.json" ]] || { echo "Run this from inside the cloned repository."; exit 1; }
id "$RUN_USER" >/dev/null 2>&1 || { echo "User $RUN_USER not found."; exit 1; }

step "Installing system packages"
apt-get update -q
apt-get install -y -q ca-certificates curl git gnupg build-essential python3 sqlite3 \
  debian-keyring debian-archive-keyring apt-transport-https

# Small servers (1 GB) need swap for npm install.
if [[ -z "$(swapon --show)" ]] && (( $(awk '/MemTotal/ {print $2}' /proc/meminfo) < 2000000 )); then
  step "Adding 2 GB of swap (this server has little memory)"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v node >/dev/null || (( $(node -p 'process.versions.node.split(".")[0]') < 22 )); then
  step "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi
echo "Node $(node -v)"

if ! command -v caddy >/dev/null; then
  step "Installing Caddy (web server with automatic HTTPS)"
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -y -q caddy
fi

step "Opening ports 80 and 443 in the server's firewall"
# Oracle's Ubuntu images block everything but SSH in iptables, as well as in the cloud's
# security list (that part is done in the Oracle console, see docs/ORACLE.md).
if command -v ufw >/dev/null && grep -q "Status: active" <<<"$(ufw status)"; then
  ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null
else
  apt-get install -y -q iptables netfilter-persistent iptables-persistent
  for p in 80 443; do
    iptables -C INPUT -p tcp -m state --state NEW --dport "$p" -j ACCEPT 2>/dev/null ||
      iptables -I INPUT 1 -p tcp -m state --state NEW --dport "$p" -j ACCEPT
  done
  netfilter-persistent save >/dev/null
fi

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then
  IP="$(curl -4 -fsS --max-time 10 https://api.ipify.org || true)"
  [[ -n "$IP" ]] || { echo "Could not find this server's public IP; run again with your domain."; exit 1; }
  DOMAIN="${IP//./-}.sslip.io"
fi
echo "Web address: https://$DOMAIN"

step "Preparing the data folder $DATA_DIR"
mkdir -p "$DATA_DIR/backups"
chown -R "$RUN_USER:$RUN_USER" "$DATA_DIR"
chmod 750 "$DATA_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  step "Creating the settings file $ENV_FILE"
  cat > "$ENV_FILE" <<EOF
# Receptionist settings. Edit with: sudo nano $ENV_FILE
# Then restart: sudo systemctl restart receptionist
# Quote values that contain spaces, e.g. OPERATOR_NAME="Raju Tech Solutions"

PORT=$PORT
PUBLIC_BASE_URL=https://$DOMAIN
DATABASE_PATH=$DATA_DIR/receptionist.db
BACKUP_DIR=$DATA_DIR/backups
AI_MODEL=claude-haiku-5-5
DEMO_MODE=false
STANDBY_MODE=true
HOSTING_PROVIDER="Oracle Cloud"
BACKUP_S3_RETENTION_DAYS=

# Secrets: paste them here on the server only.
ANTHROPIC_API_KEY=
WHATSAPP_TOKEN=
WHATSAPP_APP_SECRET=
WHATSAPP_VERIFY_TOKEN=$(openssl rand -hex 16)

# Who runs the service and the website
OPERATOR_PHONES=
OPERATOR_NAME=
PRIVACY_EMAIL=
PRODUCT_NAME=Swagatham
BUSINESS_ADDRESS=
BUSINESS_PHONE=
CONTACT_EMAIL=
SITE_DEMO_CLINIC=

# Optional: voice notes, off-site backups (see README for the full list)
SARVAM_API_KEY=
BACKUP_S3_URL=
BACKUP_S3_ACCESS_KEY_ID=
BACKUP_S3_SECRET_ACCESS_KEY=
BACKUP_ENCRYPTION_KEY=
EOF
else
  step "Keeping the existing settings file $ENV_FILE"
  sed -i "s|^PUBLIC_BASE_URL=.*|PUBLIC_BASE_URL=https://$DOMAIN|" "$ENV_FILE"
fi
chown "root:$RUN_USER" "$ENV_FILE"
chmod 640 "$ENV_FILE"

step "Installing the app's packages"
chown -R "$RUN_USER:$RUN_USER" "$APP_DIR"
sudo -u "$RUN_USER" -H bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund"

step "Setting up the service (starts on boot, restarts if it stops)"
cat > /etc/systemd/system/receptionist.service <<EOF
[Unit]
Description=Clinic WhatsApp receptionist
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable receptionist >/dev/null 2>&1
systemctl restart receptionist

step "Setting up HTTPS for $DOMAIN"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$PORT
}
EOF
systemctl enable caddy >/dev/null 2>&1
systemctl reload caddy || systemctl restart caddy

step "Adding helper commands"
# receptionist-run <npm script> [args]: run add-clinic, add-staff, preflight and so on with the settings.
cat > /usr/local/bin/receptionist-run <<EOF
#!/usr/bin/env bash
set -euo pipefail
[[ \$# -ge 1 ]] || { echo "Usage: receptionist-run <add-clinic|add-staff|preflight|backup|delete-patient|restore-backup|verify-restore> [args]"; exit 1; }
exec sudo -u $RUN_USER -H bash -c 'set -a; . $ENV_FILE; set +a; cd $APP_DIR; script="\$1"; shift; npm run -s "\$script" -- "\$@"' _ "\$@"
EOF
# receptionist-update: fetch the latest main branch, install, restart.
cat > /usr/local/bin/receptionist-update <<EOF
#!/usr/bin/env bash
set -euo pipefail
sudo -u $RUN_USER -H bash -c 'cd $APP_DIR && git pull --ff-only && npm ci --no-audit --no-fund'
sudo systemctl restart receptionist
echo "Updated to \$(sudo -u $RUN_USER git -C $APP_DIR log -1 --format='%h %s')"
EOF
chmod 755 /usr/local/bin/receptionist-run /usr/local/bin/receptionist-update

sleep 4
if systemctl is-active --quiet receptionist && curl -fsS --max-time 5 "http://127.0.0.1:$PORT/health" >/dev/null; then
  APP_OK="running"
else
  APP_OK="NOT running yet: see  sudo journalctl -u receptionist -n 50"
fi

cat <<EOF

Setup finished. The app is $APP_OK.

Next steps (details in docs/ORACLE.md):
 1. Fill in the secrets and details:   sudo nano $ENV_FILE
 2. Restart:                            sudo systemctl restart receptionist
 3. Check in a browser:                 https://$DOMAIN/health
    (the first visit can take a minute while the HTTPS certificate is issued)
 4. Follow docs/HOST-CUTOVER.md before changing the webhook or enabling the scheduler.
    New installations start in standby. Existing installations keep their settings.
 5. After activation and owner setup:  receptionist-run preflight <clinic-id>

Later: update with  receptionist-update   |   logs:  sudo journalctl -u receptionist -f
EOF
