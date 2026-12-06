-- Issue #74: course completion proof (plan v0 section 3, courses).
-- A course claim is AWAITING COMPLETION PROOF after its first part is paid. The student uploads the certificate, result
-- or completion letter before claims.proof_due_at (course end + 30 days [default], India time); reminders go 7 days
-- before and on the due date. A sponsor verifies it: verified releases part 2 (set aside, READY TO PAY); rejected goes
-- back to the student, who can upload again before the due date. Past the due date the claim is PROOF OVERDUE: new
-- claims are blocked (not Emergency) and the part already paid goes to recovery (#73).
CREATE TABLE course_proof_reviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id    uuid NOT NULL REFERENCES claims(id),
  outcome     text NOT NULL CHECK (outcome IN ('verified', 'rejected')),
  note        text CHECK (note IS NULL OR length(note) <= 500),
  reviewed_by uuid NOT NULL REFERENCES persons(id),
  reviewed_at timestamptz NOT NULL,
  CHECK (outcome = 'verified' OR length(btrim(coalesce(note, ''))) >= 3)   -- a rejection says what is wrong
);
CREATE INDEX course_proof_reviews_claim ON course_proof_reviews (claim_id, reviewed_at DESC);

CREATE FUNCTION course_proof_reviews_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'a proof review is kept as made (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER course_proof_reviews_guard BEFORE UPDATE OR DELETE ON course_proof_reviews FOR EACH ROW EXECUTE FUNCTION course_proof_reviews_guard();
CREATE TRIGGER course_proof_reviews_no_truncate BEFORE TRUNCATE ON course_proof_reviews FOR EACH STATEMENT EXECUTE FUNCTION course_proof_reviews_guard();

-- A verified proof releases part 2; when the fund is short it waits in the queue like any approved claim.
-- (The same move is added to src/lib/claim-status.ts; the list is otherwise fixed, so its guard is lifted for this one row.)
ALTER TABLE claim_transitions DISABLE TRIGGER claim_transitions_fixed;
INSERT INTO claim_transitions (from_status, to_status) VALUES ('proof_submitted', 'waiting_for_funds');
ALTER TABLE claim_transitions ENABLE TRIGGER claim_transitions_fixed;
