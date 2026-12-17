#!/bin/sh
# The nightly full backup. Runs in the database container as the postgres user:
#   docker compose ... exec -T -u postgres db ssdf-backup
# On success it records the backup in the database; the app alerts the owners when no recent one is recorded, so a backup
# that fails and one that never ran are both noticed.
set -eu
pgbackrest stanza-create            # does nothing when it already exists
pgbackrest check                    # a WAL file really reaches the repository
pgbackrest --type=full backup       # also removes backups past PGBACKREST_REPO1_RETENTION_FULL
ssdf-record-backup full
