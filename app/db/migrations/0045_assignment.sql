-- Issue #48: the assignment engine and response times (plan v0 section 5).
-- A claim waiting for an approver (and a bill waiting to be verified) is given round-robin to an eligible approver
-- (approvers.ts eligibleApprovers); none eligible sends it to the sponsors. Emergency: 8 working hours to decide, every
-- eligible approver told; otherwise 3 days. Past the time it goes to another approver and the sponsors are alerted.

-- Every assignment, kept: who had a claim and why it ended (decided, response time passed, approver unavailable...).
-- Later rules read it: a second approval or an appeal goes to a DIFFERENT approver (#50, #51).
CREATE TABLE claim_assignments (
  id                 bigserial PRIMARY KEY,
  claim_id           uuid NOT NULL REFERENCES claims(id),
  approver_person_id uuid NOT NULL REFERENCES persons(id),
  assigned_at        timestamptz NOT NULL,
  due_at             timestamptz NOT NULL,              -- the response time
  ended_at           timestamptz,
  end_reason         text CHECK (end_reason IN ('decided', 'response_time', 'unavailable', 'conflict')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX claim_assignments_one_open ON claim_assignments (claim_id) WHERE ended_at IS NULL;
CREATE INDEX claim_assignments_approver ON claim_assignments (approver_person_id, assigned_at);

CREATE FUNCTION claim_assignments_guard() RETURNS trigger AS $$
BEGIN
  -- An open assignment is ended once, or its response time restarted (the student answered a request for information).
  IF TG_OP <> 'UPDATE' OR OLD.ended_at IS NOT NULL
     OR (NEW.id, NEW.claim_id, NEW.approver_person_id, NEW.assigned_at) IS DISTINCT FROM (OLD.id, OLD.claim_id, OLD.approver_person_id, OLD.assigned_at) THEN
    RAISE EXCEPTION 'an assignment is kept as made; it is only ended, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claim_assignments_guard BEFORE UPDATE OR DELETE ON claim_assignments FOR EACH ROW EXECUTE FUNCTION claim_assignments_guard();
CREATE TRIGGER claim_assignments_no_truncate BEFORE TRUNCATE ON claim_assignments FOR EACH STATEMENT EXECUTE FUNCTION claim_assignments_guard();

-- Round-robin: the approver given a claim longest ago (or never) is next.
ALTER TABLE approvers ADD COLUMN last_assigned_at timestamptz;
