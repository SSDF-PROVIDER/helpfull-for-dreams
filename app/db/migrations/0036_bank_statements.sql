-- Issue #64: bank statement import, matching and reconciliation (plan v0 section 6, S1 #3 and #5).
-- A sponsor uploads the trust account's statement (CSV from net banking, weekly by default). Each line is matched to
-- a recorded payment or donation by its reference (UTR) and amount, within 2 days. The ledger is then compared with
-- the statement's closing balance; a difference pauses payments until two sponsors sign off.
CREATE TABLE bank_statement_imports (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_sha256               text NOT NULL UNIQUE,                     -- the same file twice is refused
  period_from               date NOT NULL,
  period_to                 date NOT NULL CHECK (period_to >= period_from),
  opening_balance_paise     bigint NOT NULL,
  closing_balance_paise     bigint NOT NULL,
  lines_total               integer NOT NULL,
  lines_new                 integer NOT NULL,                         -- lines not already imported from an earlier file
  uploaded_by               uuid NOT NULL REFERENCES persons(id),
  uploaded_at               timestamptz NOT NULL,
  -- Reconciliation at import (recomputed after fixes, see reconcile()):
  expected_balance_paise    bigint,
  difference_paise          bigint,
  accepted_difference_paise bigint,                                   -- set when two sponsors signed off a difference
  signoff_action_id         uuid REFERENCES two_person_actions(id)
);

CREATE TABLE bank_statement_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id     uuid NOT NULL REFERENCES bank_statement_imports(id),
  line_no       integer NOT NULL,
  txn_date      date NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_paise  bigint NOT NULL CHECK (amount_paise > 0),
  reference     text NOT NULL DEFAULT '',
  narration     text NOT NULL DEFAULT '',
  balance_paise bigint,
  fingerprint   text NOT NULL UNIQUE,                                 -- overlapping statements: a line is imported once
  -- What it turned out to be. Unmatched until then.
  matched_type  text NOT NULL DEFAULT 'unmatched' CHECK (matched_type IN ('unmatched', 'payment', 'donation', 'payment_return', 'bank_charge', 'interest')),
  matched_id    uuid,
  matched_by    uuid REFERENCES persons(id),                          -- null: matched automatically
  matched_at    timestamptz,
  note          text,
  CHECK ((matched_type = 'unmatched') = (matched_at IS NULL)),
  CHECK (matched_type NOT IN ('payment', 'donation', 'payment_return') OR matched_id IS NOT NULL),
  CHECK (matched_type NOT IN ('bank_charge', 'interest') OR (matched_by IS NOT NULL AND note IS NOT NULL)),
  CHECK (direction = 'debit' OR matched_type NOT IN ('payment', 'bank_charge')),
  CHECK (direction = 'credit' OR matched_type NOT IN ('donation', 'payment_return', 'interest'))
);
CREATE INDEX bank_statement_lines_unmatched ON bank_statement_lines (txn_date) WHERE matched_type = 'unmatched';
-- A payment or donation is seen on the statement once; a payment's return (the money coming back) once more.
ALTER TABLE payments ADD COLUMN return_statement_line_id text;
CREATE UNIQUE INDEX payments_statement_line ON payments (statement_line_id) WHERE statement_line_id IS NOT NULL;
CREATE UNIQUE INDEX payments_return_statement_line ON payments (return_statement_line_id) WHERE return_statement_line_id IS NOT NULL;
CREATE UNIQUE INDEX donations_statement_line ON donations (statement_line_id) WHERE statement_line_id IS NOT NULL;

-- Statements are records for 8 years: never deleted. A line is what the bank said, matched once and then fixed.
CREATE FUNCTION bank_statements_no_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'bank statements are never deleted (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE FUNCTION bank_statement_imports_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.file_sha256 <> OLD.file_sha256 OR NEW.closing_balance_paise <> OLD.closing_balance_paise OR NEW.opening_balance_paise <> OLD.opening_balance_paise
     OR NEW.period_to <> OLD.period_to OR NEW.period_from <> OLD.period_from OR NEW.uploaded_by <> OLD.uploaded_by THEN
    RAISE EXCEPTION 'an imported statement is what the bank said' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE FUNCTION bank_statement_lines_fixed() RETURNS trigger AS $$
BEGIN
  IF OLD.matched_type <> 'unmatched' OR NEW.import_id <> OLD.import_id OR NEW.txn_date <> OLD.txn_date OR NEW.direction <> OLD.direction
     OR NEW.amount_paise <> OLD.amount_paise OR NEW.reference <> OLD.reference OR NEW.narration <> OLD.narration OR NEW.fingerprint <> OLD.fingerprint THEN
    RAISE EXCEPTION 'a statement line is what the bank said; it is matched once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER bank_statement_imports_guard BEFORE UPDATE ON bank_statement_imports FOR EACH ROW EXECUTE FUNCTION bank_statement_imports_fixed();
CREATE TRIGGER bank_statement_imports_no_delete BEFORE DELETE ON bank_statement_imports FOR EACH ROW EXECUTE FUNCTION bank_statements_no_delete();
CREATE TRIGGER bank_statement_imports_no_truncate BEFORE TRUNCATE ON bank_statement_imports FOR EACH STATEMENT EXECUTE FUNCTION bank_statements_no_delete();
CREATE TRIGGER bank_statement_lines_guard BEFORE UPDATE ON bank_statement_lines FOR EACH ROW EXECUTE FUNCTION bank_statement_lines_fixed();
CREATE TRIGGER bank_statement_lines_no_delete BEFORE DELETE ON bank_statement_lines FOR EACH ROW EXECUTE FUNCTION bank_statements_no_delete();
CREATE TRIGGER bank_statement_lines_no_truncate BEFORE TRUNCATE ON bank_statement_lines FOR EACH STATEMENT EXECUTE FUNCTION bank_statements_no_delete();

-- A payment's statement links are set once (null → a line) and never changed. A returned payment stays final except
-- for those links: its debit and the money coming back still show up on later statements.
CREATE OR REPLACE FUNCTION payments_returned_final() RETURNS trigger AS $$
DECLARE
  rest payments;
BEGIN
  IF (OLD.statement_line_id IS NOT NULL AND NEW.statement_line_id IS DISTINCT FROM OLD.statement_line_id)
     OR (OLD.return_statement_line_id IS NOT NULL AND NEW.return_statement_line_id IS DISTINCT FROM OLD.return_statement_line_id) THEN
    RAISE EXCEPTION 'a payment is matched to a statement line once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'returned' THEN
    rest := NEW;
    rest.statement_line_id := OLD.statement_line_id;
    rest.return_statement_line_id := OLD.return_statement_line_id;
    IF rest IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'a returned payment is final; record a new payment' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
