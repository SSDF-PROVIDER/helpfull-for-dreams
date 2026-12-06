-- Issue #72: bill verification and the one extension (plan v0 section 7).
-- An approver or sponsor compares an advance's bill with what was paid:
--   match      → BILL VERIFIED → SETTLED
--   spent less → BILL VERIFIED; the unused amount comes back: the student returns it (UTR, → RETURNED) or a sponsor
--                has it deducted from what the student is paid next (→ ADJUSTED; the deduction is a student_deductions row)
--   spent more → BILL VERIFIED → SETTLED; the student may file ONE reimbursement for the difference, linked to this claim
--   mismatch   → back to the student and re-blocked at once (BILL OVERDUE)
-- Each check is kept (a resubmitted bill is checked again). One extension of at most 7 days [default], with a reason.
ALTER TABLE claims
  ADD COLUMN bill_extended_at      timestamptz,
  ADD COLUMN bill_extended_by      uuid REFERENCES persons(id),
  ADD COLUMN bill_extension_reason text,
  ADD COLUMN linked_claim_id       uuid REFERENCES claims(id),
  ADD CONSTRAINT claims_bill_extension CHECK (
    (bill_extended_at IS NULL) = (bill_extended_by IS NULL) AND (bill_extended_at IS NULL) = (bill_extension_reason IS NULL)
    AND (bill_extended_at IS NULL OR claim_type = 'advance')),
  ADD CONSTRAINT claims_linked_reimbursement CHECK (linked_claim_id IS NULL OR claim_type = 'reimbursement');
-- One live reimbursement for the difference per advance (a cancelled or expired one can be made again).
CREATE UNIQUE INDEX claims_one_linked ON claims (linked_claim_id) WHERE linked_claim_id IS NOT NULL AND status NOT IN ('cancelled', 'expired');

CREATE TABLE bill_checks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id            uuid NOT NULL REFERENCES claims(id),
  outcome             text NOT NULL CHECK (outcome IN ('match', 'spent_less', 'spent_more', 'mismatch')),
  paid_paise          bigint NOT NULL CHECK (paid_paise > 0),
  bill_paise          bigint CHECK (bill_paise > 0),                 -- what the bill shows; none for a mismatch
  note                text CHECK (note IS NULL OR length(note) <= 500),
  checked_by          uuid NOT NULL REFERENCES persons(id),
  checker_role        text NOT NULL CHECK (checker_role IN ('approver', 'sponsor')),
  checked_at          timestamptz NOT NULL,
  recovery            text CHECK (recovery IN ('return', 'deduct')),  -- spent less: how the unused amount comes back (a sponsor decides)
  recovery_decided_by uuid REFERENCES persons(id),
  recovery_decided_at timestamptz,
  CHECK ((outcome = 'mismatch') = (bill_paise IS NULL)),
  CHECK (outcome <> 'mismatch' OR length(btrim(coalesce(note, ''))) >= 3),
  CHECK (outcome <> 'match' OR bill_paise = paid_paise),
  CHECK (outcome <> 'spent_less' OR bill_paise < paid_paise),
  CHECK (outcome <> 'spent_more' OR bill_paise > paid_paise),
  CHECK (recovery IS NULL OR outcome = 'spent_less'),
  CHECK ((recovery IS NULL) = (recovery_decided_by IS NULL) AND (recovery IS NULL) = (recovery_decided_at IS NULL))
);
CREATE INDEX bill_checks_claim ON bill_checks (claim_id, checked_at DESC);

-- Money a student owes the fund, taken from what they are paid next (#72 spent less; #73 recovery).
CREATE TABLE student_deductions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_person_id uuid NOT NULL REFERENCES persons(id),
  claim_id          uuid NOT NULL REFERENCES claims(id),             -- the claim the money is owed on
  amount_paise      bigint NOT NULL CHECK (amount_paise > 0),
  reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'cancelled')),
  created_by        uuid NOT NULL REFERENCES persons(id),
  created_at        timestamptz NOT NULL
);
CREATE UNIQUE INDEX student_deductions_one_open ON student_deductions (claim_id) WHERE status = 'open';
CREATE INDEX student_deductions_student ON student_deductions (student_person_id) WHERE status = 'open';

-- A check is written once; only the recovery decision is added to a spent-less check, once.
CREATE FUNCTION bill_checks_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.recovery IS NOT NULL OR NEW.recovery IS NULL
     OR (NEW.id, NEW.claim_id, NEW.outcome, NEW.paid_paise, NEW.bill_paise, NEW.note, NEW.checked_by, NEW.checker_role, NEW.checked_at)
        IS DISTINCT FROM (OLD.id, OLD.claim_id, OLD.outcome, OLD.paid_paise, OLD.bill_paise, OLD.note, OLD.checked_by, OLD.checker_role, OLD.checked_at) THEN
    RAISE EXCEPTION 'a bill check is kept as made; only its recovery is decided, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER bill_checks_guard BEFORE UPDATE OR DELETE ON bill_checks FOR EACH ROW EXECUTE FUNCTION bill_checks_guard();
CREATE TRIGGER bill_checks_no_truncate BEFORE TRUNCATE ON bill_checks FOR EACH STATEMENT EXECUTE FUNCTION bill_checks_guard();

CREATE FUNCTION student_deductions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.status <> 'open'
     OR (NEW.id, NEW.student_person_id, NEW.claim_id, NEW.amount_paise, NEW.reason, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.student_person_id, OLD.claim_id, OLD.amount_paise, OLD.reason, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a deduction is applied or cancelled once and never changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER student_deductions_guard BEFORE UPDATE OR DELETE ON student_deductions FOR EACH ROW EXECUTE FUNCTION student_deductions_guard();
CREATE TRIGGER student_deductions_no_truncate BEFORE TRUNCATE ON student_deductions FOR EACH STATEMENT EXECUTE FUNCTION student_deductions_guard();
