-- Issue #41: emergency claims. A student says which kind of emergency it is, and may send the proof (a bill, a report, a letter)
-- up to a few days AFTER submitting. This tracks that window: when the proof is due, when it arrived, and whether a sponsor was
-- told it did not.
ALTER TABLE claim_details ADD COLUMN emergency_kind text CHECK (emergency_kind IN ('medical', 'accident', 'death_in_family', 'disaster'));

CREATE TABLE emergency_claims (
  claim_id            uuid PRIMARY KEY REFERENCES claims(id),
  proof_due_at        timestamptz NOT NULL,   -- the first moment it is too late, worked out from the rules in force at submit
  proof_received_at   timestamptz,            -- when the first proof arrived (set once)
  overdue_noted_at    timestamptz             -- when sponsors were told no usable proof arrived (set once)
  -- Both can be set: proof arrived, and a virus check then found it infected, so after the due date none was usable.
);
CREATE INDEX emergency_claims_awaiting ON emergency_claims (proof_due_at) WHERE overdue_noted_at IS NULL;

-- When the proof is due never changes; the two times can each be set once, from empty, and never undone. Never deleted.
CREATE FUNCTION emergency_claims_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'emergency claim records are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.claim_id <> OLD.claim_id OR NEW.proof_due_at <> OLD.proof_due_at
     OR (OLD.proof_received_at IS NOT NULL AND NEW.proof_received_at IS DISTINCT FROM OLD.proof_received_at)
     OR (OLD.overdue_noted_at IS NOT NULL AND NEW.overdue_noted_at IS DISTINCT FROM OLD.overdue_noted_at) THEN
    RAISE EXCEPTION 'an emergency claim''s proof dates cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER emergency_claims_guard BEFORE UPDATE OR DELETE ON emergency_claims FOR EACH ROW EXECUTE FUNCTION emergency_claims_guard();
CREATE TRIGGER emergency_claims_no_truncate BEFORE TRUNCATE ON emergency_claims FOR EACH STATEMENT EXECUTE FUNCTION emergency_claims_guard();
