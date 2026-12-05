-- Issue #28: notifications. Each notification is an in-app message with queued email / SMS deliveries.
-- Rows are created in the same transaction as the event they describe, so nothing is sent for work that
-- rolled back (money notifications go out only after commit). No address or number is stored here:
-- contact details are looked up from the personal-data store at the moment of sending.
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id  uuid NOT NULL REFERENCES persons(id),
  template   text NOT NULL,
  category   text NOT NULL,
  vars       jsonb NOT NULL DEFAULT '{}',      -- references, amounts and dates only, never personal details
  created_at timestamptz NOT NULL,
  read_at    timestamptz,
  dedupe_key text
);
CREATE INDEX notifications_inbox ON notifications (person_id, created_at DESC);
CREATE UNIQUE INDEX notifications_dedupe ON notifications (person_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE TABLE notification_deliveries (
  id              bigserial PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel         text NOT NULL CHECK (channel IN ('email', 'sms')),   -- in-app is the notification itself
  channel_order   integer NOT NULL,                                     -- email 2, then SMS 3
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  attempts        integer NOT NULL DEFAULT 0,
  scheduled_for   timestamptz NOT NULL,
  sent_at         timestamptz,
  error           text,
  dlt_template_id text
);
CREATE INDEX notification_deliveries_due ON notification_deliveries (status, scheduled_for);

-- What a person agreed to, and which version of the wording (claim declarations, privacy notice, terms).
CREATE TABLE consents (
  id          bigserial PRIMARY KEY,
  person_id   uuid NOT NULL REFERENCES persons(id),
  kind        text NOT NULL,
  version     text NOT NULL,
  accepted_at timestamptz NOT NULL,
  ip          text
);
CREATE INDEX consents_person_kind ON consents (person_id, kind, accepted_at DESC);
