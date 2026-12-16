#!/bin/bash
# Run once, as your normal user: asks for the web address and the email account, makes the secret keys, writes deploy/.env.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
[ ! -e .env ] || { echo "deploy/.env already exists. It holds the keys to all data, so it is not replaced. Edit it by hand if needed."; exit 1; }
read -rp "Web address, without https:// (for example ssdf-fund.duckdns.org): " DOMAIN
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || { echo "That is not a web address."; exit 1; }
read -rp "Gmail address that sends the codes: " ADDR
read -rsp "Google app password (16 letters, stays hidden): " PW; echo
read -rp "Email that is told when a backup fails: " ALERT
export ADDR PW SMTP_HOST=${SMTP_HOST:-smtps://smtp.gmail.com:465}
SMTP_URL=$(python3 -c 'import os,urllib.parse as u; s,h=os.environ["SMTP_HOST"].split("://"); print(s+"://"+u.quote(os.environ["ADDR"].strip(),safe="")+":"+u.quote("".join(os.environ["PW"].split()),safe="")+"@"+h)')
DB_PASSWORD=$(openssl rand -hex 24)
cat > .env <<ENV
# The real site's settings. NEVER commit, email or share this file. Without MASTER_KEY, INDEX_KEY and BACKUP_PASSPHRASE
# no backup can be read: keep a copy in a password manager that two owners can open.
SITE_DOMAIN=$DOMAIN
PUBLIC_BASE_URL=https://$DOMAIN
APP_ENV=production
SMS_PROVIDER=real
DB_PASSWORD=$DB_PASSWORD
DATABASE_URL=postgres://ssdf:$DB_PASSWORD@db:5432/ssdf
MASTER_KEY=$(openssl rand -base64 32)
INDEX_KEY=$(openssl rand -base64 32)
SCAN_PROVIDER=clamd
CLAMD_HOST=clamav
SMTP_URL=$SMTP_URL
EMAIL_FROM='SSDF <$ADDR>'
ALERT_EMAIL=$ALERT
BACKUP_PASSPHRASE=$(openssl rand -hex 32)
# Where backups are copied outside this server, as an rclone remote (see README.md), for example offsite:ssdf-backups
BACKUP_REMOTE=
ENV
echo "Saved deploy/.env. Copy it to a password manager NOW. Then run: docker compose up -d --build"
