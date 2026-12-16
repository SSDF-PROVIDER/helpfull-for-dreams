-- Issue #81: finished backups and restore tests, written by ops/backup/record.sh. The app alerts the owners when the newest is too old.
CREATE TABLE backup_runs (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('full', 'restore_test')),
  finished_at timestamptz NOT NULL DEFAULT now(),
  detail      text NOT NULL DEFAULT '' CHECK (length(detail) <= 500)
);
CREATE INDEX backup_runs_newest ON backup_runs (kind, finished_at);
