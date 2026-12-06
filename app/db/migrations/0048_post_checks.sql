-- Issue #55: a share of automatic approvals (rule post_check_sample_pct, 5% by default) is checked by a person afterwards.
-- The check goes to an approver (round-robin among those who could have approved it); a sponsor may also do one no
-- approver holds. A failed check flags the claim (claim_flags 'failed_post_check') and the student (student_flags, so every
-- later claim needs a person), and the sponsors decide what is recovered: nothing, a return, or a deduction.
CREATE TABLE post_checks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id            uuid NOT NULL UNIQUE REFERENCES claims(id),
  selected_at         timestamptz NOT NULL,
  approver_person_id  uuid REFERENCES persons(id),           -- who holds it now; NULL while nobody does (the sponsors may do it)
  assigned_at         timestamptz,
  outcome             text CHECK (outcome IN ('passed', 'failed')),
  note                text CHECK (note IS NULL OR length(note) BETWEEN 3 AND 1000),
  checked_by          uuid REFERENCES persons(id),
  checked_role        text CHECK (checked_role IN ('approver', 'sponsor')),
  checked_at          timestamptz,
  recovery            text CHECK (recovery IN ('none', 'return', 'deduct')),   -- the sponsors' decision after a failure
  recovery_paise      bigint CHECK (recovery_paise IS NULL OR recovery_paise > 0),
  recovery_by         uuid REFERENCES persons(id),
  recovery_at         timestamptz,
  CHECK ((outcome IS NULL) = (checked_by IS NULL) AND (outcome IS NULL) = (checked_at IS NULL) AND (outcome IS NULL) = (checked_role IS NULL)),
  CHECK (outcome IS DISTINCT FROM 'failed' OR note IS NOT NULL),
  CHECK (recovery IS NULL OR outcome = 'failed'),
  CHECK ((recovery IS NULL) = (recovery_by IS NULL) AND (recovery IS NULL) = (recovery_at IS NULL)),
  CHECK ((recovery IN ('return', 'deduct')) = (recovery_paise IS NOT NULL))
);
CREATE INDEX post_checks_open ON post_checks (approver_person_id) WHERE outcome IS NULL;
CREATE INDEX post_checks_recovery ON post_checks (checked_at) WHERE outcome = 'failed' AND recovery IS NULL;

-- Once checked, the result stands; once decided, the recovery stands. Only the holder changes while it is open.
CREATE FUNCTION post_checks_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'post-checks are kept' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.claim_id <> OLD.claim_id OR NEW.selected_at <> OLD.selected_at THEN
    RAISE EXCEPTION 'a post-check keeps its claim and when it was chosen' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.outcome IS NOT NULL AND (NEW.outcome IS DISTINCT FROM OLD.outcome OR NEW.note IS DISTINCT FROM OLD.note OR NEW.checked_by IS DISTINCT FROM OLD.checked_by
      OR NEW.checked_at IS DISTINCT FROM OLD.checked_at OR NEW.checked_role IS DISTINCT FROM OLD.checked_role
      OR NEW.approver_person_id IS DISTINCT FROM OLD.approver_person_id OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at) THEN
    RAISE EXCEPTION 'a post-check result stands once given' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.recovery IS NOT NULL AND (NEW.recovery IS DISTINCT FROM OLD.recovery OR NEW.recovery_paise IS DISTINCT FROM OLD.recovery_paise
      OR NEW.recovery_by IS DISTINCT FROM OLD.recovery_by OR NEW.recovery_at IS DISTINCT FROM OLD.recovery_at) THEN
    RAISE EXCEPTION 'a recovery decision stands once made' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER post_checks_guard BEFORE UPDATE OR DELETE ON post_checks FOR EACH ROW EXECUTE FUNCTION post_checks_guard();
CREATE TRIGGER post_checks_no_truncate BEFORE TRUNCATE ON post_checks FOR EACH STATEMENT EXECUTE FUNCTION fraud_records_write_once();

-- A failed post-check is a flag on the claim, like the fraud checks' (it matches no other claim).
ALTER TABLE claim_flags DROP CONSTRAINT claim_flags_kind_check;
ALTER TABLE claim_flags ADD CONSTRAINT claim_flags_kind_check CHECK (kind IN ('same_file', 'same_bill', 'student_flagged', 'failed_post_check'));
ALTER TABLE claim_flags DROP CONSTRAINT claim_flags_check;
ALTER TABLE claim_flags ADD CONSTRAINT claim_flags_matched_only_for_matches CHECK ((kind IN ('same_file', 'same_bill')) = (matched_claim_id IS NOT NULL));
