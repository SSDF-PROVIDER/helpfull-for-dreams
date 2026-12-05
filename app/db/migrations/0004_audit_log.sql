-- Issue #24: write-once, hash-chained audit log.
-- Personal values are stored only as ciphertext (per-person key), and the hash is
-- computed over that ciphertext, so destroying a key keeps the chain valid.
CREATE TABLE audit_events (
  seq               bigint PRIMARY KEY,
  occurred_at       timestamptz NOT NULL,
  actor_person_id   uuid,
  actor_role        text,
  action            text NOT NULL,
  entity_type       text NOT NULL,
  entity_id         text NOT NULL,
  subject_person_id uuid,
  field_names       text[] NOT NULL DEFAULT '{}',
  changes_enc       jsonb NOT NULL DEFAULT '{}',
  reason            text,
  ip                text,
  device            text,
  request_id        text,
  prev_hash         text NOT NULL,
  hash              text NOT NULL UNIQUE
);
CREATE INDEX audit_events_entity ON audit_events (entity_type, entity_id);
CREATE INDEX audit_events_actor ON audit_events (actor_person_id);

CREATE FUNCTION audit_events_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is write-once (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_write_once();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_write_once();
