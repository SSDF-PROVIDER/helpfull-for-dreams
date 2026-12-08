-- Issue #82: a student's privacy rights (plan section 11). A student asks for their data (a JSON + PDF summary, made at once)
-- or for erasure. Erasure waits until every claim is closed, nothing is owed, and the period claim and payment records are kept
-- for has passed since the last claim closed; it then destroys the person's key (crypto-shredding: the audit log and ledger keep
-- only the id, so the hash chain and the money trail stay intact) and closes the account.
CREATE TABLE erasure_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id     uuid NOT NULL REFERENCES persons(id),
  requested_at  timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'cancelled', 'done')),
  ended_at      timestamptz,
  CHECK ((status = 'waiting') = (ended_at IS NULL))
);
CREATE UNIQUE INDEX erasure_requests_one_waiting ON erasure_requests (person_id) WHERE status = 'waiting';

CREATE FUNCTION erasure_requests_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'erasure requests are kept' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'waiting' OR NEW.person_id <> OLD.person_id OR NEW.requested_at <> OLD.requested_at THEN
    RAISE EXCEPTION 'an erasure request only ends once (done or cancelled)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER erasure_requests_guard BEFORE UPDATE OR DELETE ON erasure_requests FOR EACH ROW EXECUTE FUNCTION erasure_requests_guard();

-- The student record stays (the id and passing year the claims and ledger point to); its personal details are gone.
ALTER TABLE students ADD COLUMN erased_at timestamptz;
