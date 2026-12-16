#!/bin/bash
# Says where the backups are kept and writes deploy/backup.env. Run it again when you have a storage account; the passphrase stays the same.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
PASS=$(sed -n 's/^PGBACKREST_REPO1_CIPHER_PASS=//p' backup.env 2>/dev/null || true); [ -n "$PASS" ] || PASS=$(openssl rand -hex 32)
echo "Backups belong outside this server. With Cloudflare R2: make a private bucket and an API token that can read and write only that bucket."
read -rp "Storage address, like ACCOUNT_ID.r2.cloudflarestorage.com (leave empty if you have none yet): " HOST
HOST=${HOST#https://}; HOST=${HOST%%/*}
if [ -n "$HOST" ]; then
  read -rp "Bucket name: " BUCKET; read -rp "Access key ID: " KEY; read -rsp "Secret access key (stays hidden): " SECRET; echo
  [ -n "$BUCKET" ] && [ -n "$KEY" ] && [ -n "$SECRET" ] || { echo "Something is missing. Nothing was changed."; exit 1; }
  cat > backup.env.new <<ENV
PGBACKREST_REPO1_TYPE=s3
PGBACKREST_REPO1_PATH=/ssdf
PGBACKREST_REPO1_S3_ENDPOINT=$HOST
PGBACKREST_REPO1_S3_BUCKET=$BUCKET
PGBACKREST_REPO1_S3_REGION=${S3_REGION:-auto}
PGBACKREST_REPO1_S3_URI_STYLE=path
PGBACKREST_REPO1_S3_KEY=$KEY
PGBACKREST_REPO1_S3_KEY_SECRET=$SECRET
ENV
else
  printf 'PGBACKREST_REPO1_TYPE=posix\nPGBACKREST_REPO1_PATH=/var/lib/pgbackrest\n' > backup.env.new
  echo "WARNING: backups stay on this server only. If the server is lost, so are they. Enough for a trial, not for real payments."
fi
echo "PGBACKREST_REPO1_CIPHER_PASS=$PASS" >> backup.env.new
mv backup.env.new backup.env
echo "Saved deploy/backup.env. If the site is already running: docker compose up -d && ./backup.sh"
