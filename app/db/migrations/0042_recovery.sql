-- Issue #73: money paid but never accounted for (plan v0 section 7).
-- An advance whose bill is overdue, or a course whose completion proof is overdue (#74), holds money that was paid and
-- not accounted for. Day 30 (day 0 is the confirmed payment; for a course, 15 days before its proof was due, so the
-- due date is day 15 as for a bill): whoever approved it is asked to message the student. Day 45: the sponsors are
-- alerted "UNACCOUNTED Rs X". After that a sponsor decides: the student returns it, it is deducted from what the
-- student is paid next (only while they are still a student), or it is written off (WO-, with a reason and two
-- persons), which flags the student so every later claim needs a person to approve it.

-- A write-off: the money is booked as an expense and the claim is closed. Two distinct persons, kept as made.
CREATE TABLE write_offs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref          text NOT NULL UNIQUE,
  claim_id     uuid NOT NULL UNIQUE REFERENCES claims(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  requested_by uuid NOT NULL REFERENCES persons(id),
  approved_by  uuid NOT NULL REFERENCES persons(id),
  action_id    uuid NOT NULL REFERENCES two_person_actions(id),
  written_off_at timestamptz NOT NULL,
  CHECK (requested_by <> approved_by)
);

CREATE FUNCTION write_offs_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'a write-off is kept as made' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER write_offs_write_once BEFORE UPDATE OR DELETE ON write_offs FOR EACH ROW EXECUTE FUNCTION write_offs_write_once();
CREATE TRIGGER write_offs_no_truncate BEFORE TRUNCATE ON write_offs FOR EACH STATEMENT EXECUTE FUNCTION write_offs_write_once();

-- What was taken of a deduction (#72, and #73's "deduct") when money was set aside for the student's next claim.
-- If that claim then stops waiting to be paid (cancelled, expired), the taking is undone and the deduction is open again.
CREATE TABLE deduction_takings (
  id           bigserial PRIMARY KEY,
  deduction_id uuid NOT NULL REFERENCES student_deductions(id),
  claim_id     uuid NOT NULL REFERENCES claims(id),   -- the claim whose payment it was taken from
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  taken_at     timestamptz NOT NULL,
  undone_at    timestamptz,
  CHECK (undone_at IS NULL OR undone_at >= taken_at)
);
CREATE INDEX deduction_takings_deduction ON deduction_takings (deduction_id);
CREATE INDEX deduction_takings_claim ON deduction_takings (claim_id) WHERE undone_at IS NULL;

CREATE FUNCTION deduction_takings_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL
     OR (NEW.id, NEW.deduction_id, NEW.claim_id, NEW.amount_paise, NEW.taken_at) IS DISTINCT FROM (OLD.id, OLD.deduction_id, OLD.claim_id, OLD.amount_paise, OLD.taken_at) THEN
    RAISE EXCEPTION 'a deduction taking is kept as made; it is only undone, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER deduction_takings_guard BEFORE UPDATE OR DELETE ON deduction_takings FOR EACH ROW EXECUTE FUNCTION deduction_takings_guard();
CREATE TRIGGER deduction_takings_no_truncate BEFORE TRUNCATE ON deduction_takings FOR EACH STATEMENT EXECUTE FUNCTION deduction_takings_guard();

-- A deduction is APPLIED once it is fully taken, and OPEN again if a taking is undone. Nothing else about it changes.
CREATE OR REPLACE FUNCTION student_deductions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.status = 'cancelled' OR NEW.status = OLD.status
     OR (OLD.status = 'applied' AND NEW.status <> 'open')
     OR (NEW.id, NEW.student_person_id, NEW.claim_id, NEW.amount_paise, NEW.reason, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.student_person_id, OLD.claim_id, OLD.amount_paise, OLD.reason, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a deduction is applied or cancelled once and never changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
