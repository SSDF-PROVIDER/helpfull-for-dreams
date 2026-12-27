#!/bin/bash
# Puts the database back from the backups, and pauses payments until the sponsors have compared them with the bank
# (two sponsors, or the owner alone in one-owner mode).
#   ./restore.sh                              the newest state
#   ./restore.sh "2026-12-11 10:30:00+05:30"  just before a mistake
set -euo pipefail
cd "$(dirname "$0")"
db() { docker compose run --rm -T --no-deps "$@" < /dev/null; }
HOW=(--type=default); [ -z "${1:-}" ] || HOW=(--type=time "--target=$1" --target-action=promote)
INFO=$(db -u postgres db pgbackrest info); echo "$INFO"; [[ "$INFO" == *"full backup"* ]] || { echo "No backup was found. Nothing was changed."; exit 1; }
read -rp "This replaces all data on this server. Type RESTORE to go on: " OK; [ "$OK" = RESTORE ] || { echo "Nothing was changed."; exit 1; }
docker compose stop caddy app worker db
echo "Keeping the present data in the volume ssdf_db-before-restore..."
db -u root --entrypoint sh -v ssdf_db-before-restore:/old db -c 'find /old -mindepth 1 -delete; cp -a /var/lib/postgresql/data/. /old/'
db -u postgres db pgbackrest --delta "${HOW[@]}" restore
docker compose up -d db
echo "Replaying the changes since the backup..."
until [ "$(docker compose exec -T db psql -qXAt -h 127.0.0.1 -U ssdf -d ssdf -c 'SELECT pg_is_in_recovery()' 2>/dev/null < /dev/null || true)" = f ]; do
  [ -n "$(docker compose ps -q --status running db)" ] || { docker compose logs --tail 30 db; echo "The database did not start. The earlier data is in the volume ssdf_db-before-restore."; exit 1; }
  sleep 2
done
db worker npx tsx scripts/restore-check.ts || { echo "THE CHECK FAILED. The site stays closed. The earlier data is in the volume ssdf_db-before-restore."; exit 1; }
db worker npx tsx scripts/after-restore.ts
docker compose up -d
./backup.sh
echo "Restored. Payments are paused. A sponsor now imports the latest bank statement and records every payment missing here; then two sponsors sign off (or the owner alone, in one-owner mode)."
echo "When all is well, remove the old copy: docker volume rm ssdf_db-before-restore"
