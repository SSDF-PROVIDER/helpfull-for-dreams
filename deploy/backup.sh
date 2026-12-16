#!/bin/bash
# Makes one encrypted backup of the database (documents are inside it), checks that it can be read, and copies it off the server.
set -euo pipefail
cd "$(dirname "$0")"; umask 077; mkdir -p backups
setting() { sed -n "s/^$1=//p" .env; }
fail() { trap - ERR; echo "$(date -Is) BACKUP FAILED: $1"; rm -f "${F:-none}.part"
  timeout 90 docker compose exec -T -e TO="$(setting ALERT_EMAIL)" -e WHY="$1" worker node -e 'require("nodemailer").createTransport(process.env.SMTP_URL).sendMail({from:process.env.EMAIL_FROM,to:process.env.TO,subject:"SSDF: the backup failed",text:process.env.WHY+". Please look at deploy/backup.log on the server."})' < /dev/null || echo "The alert could not be sent either."
  exit 1; }
trap 'fail "The backup stopped early"' ERR
export BACKUP_PASSPHRASE; BACKUP_PASSPHRASE=$(setting BACKUP_PASSPHRASE); [ -n "$BACKUP_PASSPHRASE" ] || fail "BACKUP_PASSPHRASE is not set"
F=backups/ssdf-$(date -u +%Y%m%d-%H%M%S).dump.enc
docker compose exec -T db pg_dump -U ssdf -Fc ssdf < /dev/null | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:BACKUP_PASSPHRASE -out "$F.part"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$F.part" | docker compose exec -T db sh -c 'cat > /tmp/check.dump && pg_restore -f /dev/null /tmp/check.dump; r=$?; rm -f /tmp/check.dump; exit $r' || fail "The new backup could not be read back"
mv "$F.part" "$F"
REMOTE=$(setting BACKUP_REMOTE)
if [ -n "$REMOTE" ]; then rclone copy "$F" "$REMOTE" || fail "The backup could not be copied off the server"; else echo "WARNING: BACKUP_REMOTE is not set, so the only copy is on this server."; fi
find backups -name 'ssdf-*.dump.enc' -mtime +14 -delete
echo "$(date -Is) backup done: $F"
