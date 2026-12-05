-- Issue #27: record of every scheduled job run. One row per job and schedule slot, so a slot is
-- never run twice, a missed slot is visible, and a crashed run can be picked up again.
CREATE TABLE job_runs (
  id          bigserial PRIMARY KEY,
  job         text NOT NULL,
  slot_at     timestamptz NOT NULL,          -- the schedule slot this run belongs to
  status      text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  attempts    integer NOT NULL DEFAULT 1,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,
  result      jsonb,
  error       text,
  UNIQUE (job, slot_at)
);
CREATE INDEX job_runs_job_slot ON job_runs (job, slot_at DESC);
