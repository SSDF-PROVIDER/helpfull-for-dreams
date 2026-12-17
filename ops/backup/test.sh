#!/bin/sh
# The whole cycle, for CI: back up, change more data, lose the database, restore, check. Needs app/node_modules (npm ci).
#   CONTAINER_TOOL=podman ops/backup/test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
D=${CONTAINER_TOOL:-docker}; export CONTAINER_TOOL=$D
id=ssdf-backup-ci-$$; img=ssdf-db-test; node=docker.io/library/node:22-alpine
tmp=$(mktemp -d)
cleanup() { $D rm -f "$id" >/dev/null 2>&1 || true; $D volume rm "$id-data" "$id-repo" >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT
trap 'exit 1' INT TERM
app="--security-opt label=disable -v $root/app:/app:ro -w /app"
printf 'PGBACKREST_REPO1_PATH=/var/lib/pgbackrest\nPGBACKREST_REPO1_CIPHER_PASS=ci-only-passphrase\n' > "$tmp/ok.env"
printf 'PGBACKREST_REPO1_PATH=/var/lib/pgbackrest\nPGBACKREST_REPO1_CIPHER_PASS=another-passphrase\n' > "$tmp/wrong.env"

$D build -q -t "$img" "$here"
$D run -d --name "$id" --env-file "$tmp/ok.env" -e POSTGRES_USER=ssdf -e POSTGRES_PASSWORD=ssdf -e POSTGRES_DB=ssdf \
  -v "$id-data:/var/lib/postgresql/data" -v "$id-repo:/var/lib/pgbackrest" "$img" \
  postgres -c archive_mode=on -c "archive_command=pgbackrest archive-push %p" -c archive_timeout=300 >/dev/null
sql() { $D exec -i "$id" psql -v ON_ERROR_STOP=1 -qXAt -h 127.0.0.1 -U ssdf -d ssdf "$@"; }
# Over TCP: while the image initialises, its temporary server answers only on the socket.
n=0; until sql -c 'SELECT 1' >/dev/null 2>&1; do n=$((n+1)); [ $n -lt 60 ] || { $D logs "$id"; exit 1; }; sleep 1; done
# shellcheck disable=SC2086
$D run --rm --network "container:$id" $app -e DATABASE_URL=postgres://ssdf@127.0.0.1:5432/ssdf -e APP_ENV=test $node node scripts/migrate.mjs | tail -1
money() { sql <<SQL
BEGIN;
WITH t AS (INSERT INTO ledger_transactions (kind, created_at) VALUES ('test', now()) RETURNING id)
INSERT INTO ledger_entries (transaction_id, account, amount_paise) SELECT t.id, a, m FROM t, (VALUES ('trust_bank', $1::bigint), ('sponsor_funds', -$1::bigint)) AS v(a, m);
INSERT INTO job_runs (job, slot_at, status, started_at) VALUES ('test', now(), 'succeeded', now());
COMMIT;
SQL
}
money 100000
$D exec -u postgres "$id" ssdf-backup
[ "$(sql -c "SELECT count(*) FROM backup_runs WHERE kind = 'full'")" = 1 ]
money 50000   # only in the WAL, not in the full backup
wal=$(sql -c 'SELECT pg_walfile_name(pg_current_wal_lsn())'); sql -c 'SELECT pg_switch_wal()' >/dev/null
n=0; until [ "$(sql -c "SELECT last_archived_wal >= '$wal' FROM pg_stat_archiver")" = t ]; do n=$((n+1)); [ $n -lt 60 ] || { echo "WAL was not archived"; exit 1; }; sleep 1; done

echo "== the database is lost"
$D rm -f "$id" >/dev/null; $D volume rm "$id-data" >/dev/null
export DB_IMAGE=$img CHECK_IMAGE=$node DB_ARGS="-v $id-repo:/var/lib/pgbackrest" CHECK_ARGS="$app"
out=$(sh "$here/restore-test.sh" "$tmp/ok.env") || { echo "$out"; exit 1; }
echo "$out"
echo "$out" | grep -q '"trust_bank": *150000' || { echo "the change made after the full backup is missing"; exit 1; }
echo "== data older than the limit, and a wrong passphrase, must both fail"
if MAX_LAG_MINUTES=0 sh "$here/restore-test.sh" "$tmp/ok.env" >"$tmp/old.log" 2>&1; then echo "stale data passed"; exit 1; fi
grep -q 'minutes old' "$tmp/old.log"
if sh "$here/restore-test.sh" "$tmp/wrong.env" >/dev/null 2>&1; then echo "the backup opened with a wrong passphrase"; exit 1; fi
[ -z "$($D volume ls -q | grep ssdf-restore-test- || true)" ] || { echo "a restored copy was left behind"; exit 1; }
echo "BACKUP TEST PASSED"
