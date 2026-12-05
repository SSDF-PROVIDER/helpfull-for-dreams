-- Issue #23: two-person actions. An action is requested by one person and carried out only when a
-- DIFFERENT person approves it. The database refuses an approval by the person who asked.
CREATE TABLE two_person_actions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL,
  subject      text,                                -- what it is about (an id), never a personal value
  payload      jsonb NOT NULL DEFAULT '{}',
  reason       text,
  initiated_by uuid NOT NULL REFERENCES persons(id),
  initiated_at timestamptz NOT NULL,
  expires_at   timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'rejected', 'cancelled', 'expired')),
  decided_by   uuid REFERENCES persons(id),          -- the second person (approved or rejected)
  decided_at   timestamptz,
  cancelled_at timestamptz,
  CHECK (decided_by IS NULL OR decided_by <> initiated_by)
);
CREATE INDEX two_person_actions_open ON two_person_actions (kind, status);
