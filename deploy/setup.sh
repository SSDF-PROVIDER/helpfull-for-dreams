#!/bin/bash
# Run once, as your normal user: asks for the web address, the email account and the support address, makes the secret keys, writes deploy/.env.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
[ ! -e .env ] || { echo "deploy/.env already exists. It holds the keys to all data, so it is not replaced. Edit it by hand if needed."; exit 1; }
read -rp "Web address, without https:// (for example ssdf-fund.duckdns.org): " DOMAIN
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || { echo "That is not a web address."; exit 1; }
read -rp "Gmail address that sends the codes: " ADDR
read -rsp "Google app password (16 letters, stays hidden): " PW; echo
read -rp "Support email students write to (Enter to skip): " SUPPORT
[ -z "$SUPPORT" ] || [[ "$SUPPORT" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || { echo "That is not an email address."; exit 1; }
export ADDR PW SMTP_HOST=${SMTP_HOST:-smtps://smtp.gmail.com:465}
SMTP_URL=$(python3 -c 'import os,urllib.parse as u; s,h=os.environ["SMTP_HOST"].split("://"); print(s+"://"+u.quote(os.environ["ADDR"].strip(),safe="")+":"+u.quote("".join(os.environ["PW"].split()),safe="")+"@"+h)')
DB_PASSWORD=$(openssl rand -hex 24)
cat > .env <<ENV
# The real site's settings. NEVER commit, email or share this file. Without MASTER_KEY and INDEX_KEY
# nobody can read the data again: keep a copy of this file and of backup.env in a password manager that the
# owner (and later a second owner) can open.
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
${SUPPORT:+SUPPORT_EMAIL=$SUPPORT}
ENV
./backup-storage.sh
echo "Copy deploy/.env and deploy/backup.env to a password manager NOW. Then run: docker compose up -d --build && ./backup.sh"
