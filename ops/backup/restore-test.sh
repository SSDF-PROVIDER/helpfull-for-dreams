#!/bin/sh
# The monthly restore test. Run on the staging server (never on production):
#   ops/backup/restore-test.sh backup.env
# Restores the newest backup and every change after it into a throwaway database, checks it (the ledger adds up, the audit log's
# chain is whole, the data is at most 15 minutes old) and destroys it again, whatever happens. It never writes to the backups
# (archiving is off, and the file should hold a read-only storage key) and never needs MASTER_KEY: personal data stays encrypted.
set -eu
env_file=${1:?usage: restore-test.sh backup.env}
D=${CONTAINER_TOOL:-docker}
DB_IMAGE=${DB_IMAGE:-ssdf-db}                          # built from ops/backup
CHECK_IMAGE=${CHECK_IMAGE:-ssdf-worker}                # built from app, target worker
MAX_LAG=${MAX_LAG_MINUTES:-15}                         # the plan's RPO
WAIT=${RECOVERY_WAIT_SECONDS:-7200}
name=ssdf-restore-test-$$
cleanup() { $D rm -f "$name" >/dev/null 2>&1 || true; $D volume rm "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 1' INT TERM

user=$($D run --rm --env-file "$env_file" "$DB_IMAGE" printenv PGBACKREST_PG1_USER); base=$($D run --rm --env-file "$env_file" "$DB_IMAGE" printenv PGBACKREST_PG1_DATABASE)
started=$(date -u +%Y-%m-%dT%H:%M:%SZ); t0=$(date +%s)
$D volume create "$name" >/dev/null
echo "Restoring the newest backup..."
# shellcheck disable=SC2086  # the *_ARGS are lists of options
$D run --rm -u postgres --env-file "$env_file" ${DB_ARGS:-} -v "$name:/var/lib/postgresql/data" "$DB_IMAGE" pgbackrest --type=default restore
echo "Replaying the changes since..."
# shellcheck disable=SC2086
$D run -d --name "$name" --env-file "$env_file" ${DB_ARGS:-} -v "$name:/var/lib/postgresql/data" "$DB_IMAGE" postgres -c archive_mode=off >/dev/null
until [ "$($D exec "$name" psql -qXAt -h 127.0.0.1 -U "$user" -d "$base" -c 'SELECT pg_is_in_recovery()' 2>/dev/null || true)" = f ]; do
  if [ "$($D inspect -f '{{.State.Running}}' "$name")" != true ] || [ $(($(date +%s) - t0)) -gt "$WAIT" ]; then
    $D logs --tail 40 "$name" >&2; echo "RESTORE TEST FAILED: the restored database did not start" >&2; exit 1
  fi
  sleep 2
done
echo "Checking..."
# shellcheck disable=SC2086
if ! $D run --rm --network "container:$name" -e "DATABASE_URL=postgres://$user@127.0.0.1:5432/$base" ${CHECK_ARGS:-} "$CHECK_IMAGE" \
     npx tsx scripts/restore-check.ts --as-of "$started" --max-lag-minutes "$MAX_LAG"; then
  echo "RESTORE TEST FAILED" >&2; exit 1
fi
echo "RESTORE TEST PASSED in $(( ($(date +%s) - t0) / 60 )) min (limit: 240). Record it on production:"
echo "  docker compose -f docker-compose.yml -f docker-compose.backup.yml exec -T -u postgres db ssdf-record-backup restore_test"
