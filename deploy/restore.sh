#!/bin/bash
# Replaces ALL data on this server with a backup: ./restore.sh backups/ssdf-....dump.enc
set -euo pipefail
FILE=$(realpath "${1:?usage: ./restore.sh <backup file>}"); cd "$(dirname "$0")"
export BACKUP_PASSPHRASE; BACKUP_PASSPHRASE=$(sed -n 's/^BACKUP_PASSPHRASE=//p' .env)
open_backup() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$FILE"; }
read -rp "This deletes everything entered since the backup. Type RESTORE to go on: " OK; [ "$OK" = RESTORE ] || { echo "Nothing was changed."; exit 1; }
docker compose up -d --wait db
open_backup | docker compose exec -T db sh -c 'cat > /tmp/r.dump && pg_restore -f /dev/null /tmp/r.dump' || { echo "That backup cannot be read. Nothing was changed."; exit 1; }
docker compose stop caddy app worker
docker compose exec -T db sh -c 'set -e; dropdb -U ssdf --force --if-exists ssdf_new; createdb -U ssdf ssdf_new; pg_restore -U ssdf --exit-on-error -d ssdf_new /tmp/r.dump; rm /tmp/r.dump
  dropdb -U ssdf --force ssdf; psql -U ssdf -d postgres -qc "ALTER DATABASE ssdf_new RENAME TO ssdf"' < /dev/null
docker compose up -d
echo "Restored. Before anyone pays: compare the payments with the latest bank statement. A backup can miss payments that really happened."
