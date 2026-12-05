-- Issue #67: the pause switch and payment limits (plan v0 section 20 S4).
-- Pauses: any one sponsor pauses all payments; resuming needs two different people. A reconciliation mismatch (#64)
-- opens the same kind of pause. At most one pause is open at a time; the history is kept.
CREATE TABLE payment_pauses (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind               text NOT NULL CHECK (kind IN ('manual', 'reconciliation')),
  reason             text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  paused_by          uuid REFERENCES persons(id),                 -- null when the system paused (reconciliation)
  paused_at          timestamptz NOT NULL,
  resume_action_id   uuid REFERENCES two_person_actions(id),      -- the two-person request that resumed it
  resumed_by         uuid REFERENCES persons(id),                 -- who asked to resume
  resume_approved_by uuid REFERENCES persons(id),                 -- the second person
  resumed_at         timestamptz,
  CHECK (kind = 'reconciliation' OR paused_by IS NOT NULL),
  CHECK ((resumed_at IS NULL) = (resume_approved_by IS NULL) AND (resumed_at IS NULL) = (resumed_by IS NULL)),
  CHECK (resume_approved_by IS NULL OR resume_approved_by <> resumed_by)
);
CREATE UNIQUE INDEX payment_pauses_one_open ON payment_pauses ((true)) WHERE resumed_at IS NULL;

-- A pause is never deleted, and once resumed it is history.
CREATE FUNCTION payment_pauses_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'payment pauses are never deleted (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.resumed_at IS NOT NULL OR NEW.kind <> OLD.kind OR NEW.reason <> OLD.reason OR NEW.paused_by IS DISTINCT FROM OLD.paused_by OR NEW.paused_at <> OLD.paused_at THEN
    RAISE EXCEPTION 'a pause can only be resumed, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payment_pauses_guard BEFORE UPDATE OR DELETE ON payment_pauses FOR EACH ROW EXECUTE FUNCTION payment_pauses_guard();
CREATE TRIGGER payment_pauses_no_truncate BEFORE TRUNCATE ON payment_pauses FOR EACH STATEMENT EXECUTE FUNCTION payment_pauses_guard();

-- Which bank account a payment went to, as a keyed fingerprint (the number itself stays encrypted), so payments to
-- the same account can be counted across students. Set when the payment is recorded.
ALTER TABLE payments ADD COLUMN payee_index text;
CREATE INDEX payments_payee ON payments (payee_index, recorded_at) WHERE status <> 'returned';
CREATE FUNCTION payments_payee_index_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.payee_index IS DISTINCT FROM OLD.payee_index THEN
    RAISE EXCEPTION 'a recorded payment cannot be changed (payee)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payments_payee_index_fixed BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION payments_payee_index_fixed();

-- Same bank account paid too often → held until a sponsor reviews it. The review is recorded here and lets that one
-- claim be paid to that one account.
CREATE TABLE payment_hold_releases (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id    uuid NOT NULL REFERENCES claims(id),
  payee_index text NOT NULL,
  released_by uuid NOT NULL REFERENCES persons(id),
  note        text NOT NULL CHECK (length(btrim(note)) BETWEEN 3 AND 500),
  released_at timestamptz NOT NULL,
  UNIQUE (claim_id, payee_index)
);
CREATE FUNCTION payment_hold_releases_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'hold reviews are write-once (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payment_hold_releases_write_once BEFORE UPDATE OR DELETE ON payment_hold_releases FOR EACH ROW EXECUTE FUNCTION payment_hold_releases_write_once();
CREATE TRIGGER payment_hold_releases_no_truncate BEFORE TRUNCATE ON payment_hold_releases FOR EACH STATEMENT EXECUTE FUNCTION payment_hold_releases_write_once();
