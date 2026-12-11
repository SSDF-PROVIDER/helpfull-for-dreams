#!/bin/sh
# Records a finished backup or restore test in the production database:  ssdf-record-backup full|restore_test [detail]
set -eu
psql -v ON_ERROR_STOP=1 -qX -U "$PGBACKREST_PG1_USER" -d "$PGBACKREST_PG1_DATABASE" -v kind="${1:?full or restore_test}" -v detail="${2:-}" <<'SQL'
INSERT INTO backup_runs (kind, detail) VALUES (:'kind', :'detail');
SQL
