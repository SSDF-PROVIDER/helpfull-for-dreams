-- Issue #69: student returns, donation refunds and reversals (plan v0 section 6, money rules).
--
-- Student return (RET-...): a student pays unused money back into the trust account and enters the UTR. Like a
-- donation it is UNCONFIRMED until a different person, or a matching bank statement credit, confirms it.
-- Ledger: recording moves paid_to_students → returns_unconfirmed (for the claim); confirming moves it
-- returns_unconfirmed → trust_bank (back in the pool); cancelling reverses the record.
ALTER TABLE ledger_accounts DROP CONSTRAINT ledger_accounts_code_check;
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_code_check CHECK (code IN ('sponsor_funds', 'donations_unconfirmed', 'trust_bank', 'reserved',
  'payments_unconfirmed', 'paid_to_students', 'student_receivable', 'bank_charges', 'write_off_expense', 'returns_unconfirmed'));
INSERT INTO ledger_accounts (code, normal) VALUES ('returns_unconfirmed', 'debit');

ALTER TABLE reference_counters DROP CONSTRAINT reference_counters_kind_check;
ALTER TABLE reference_counters ADD CONSTRAINT reference_counters_kind_check CHECK (kind IN ('claim', 'payment', 'donation', 'return', 'writeoff', 'refund'));

CREATE TABLE student_returns (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref               text NOT NULL UNIQUE,                       -- RET-2026-0007
  student_person_id uuid NOT NULL REFERENCES persons(id),
  claim_id          uuid NOT NULL REFERENCES claims(id),        -- the claim the money was paid for
  amount_paise      bigint NOT NULL CHECK (amount_paise > 0),
  mode              text NOT NULL CHECK (mode IN ('neft', 'rtgs', 'imps', 'upi', 'cheque')),
  utr               text NOT NULL CHECK (utr = upper(btrim(utr)) AND utr <> ''),
  paid_on           date NOT NULL,
  reason            text NOT NULL,
  status            text NOT NULL DEFAULT 'unconfirmed' CHECK (status IN ('unconfirmed', 'confirmed', 'cancelled')),
  recorded_by       uuid NOT NULL REFERENCES persons(id),
  recorded_at       timestamptz NOT NULL,
  confirmed_via     text CHECK (confirmed_via IN ('person', 'statement')),
  confirmed_by      uuid REFERENCES persons(id),
  confirmed_at      timestamptz,
  statement_line_id text,
  cancelled_by      uuid REFERENCES persons(id),
  cancelled_at      timestamptz,
  cancel_reason     text,
  CHECK (confirmed_by IS NULL OR confirmed_by <> recorded_by),
  CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL)),
  CHECK (status <> 'confirmed' OR (confirmed_via = 'person' AND confirmed_by IS NOT NULL) OR (confirmed_via = 'statement' AND statement_line_id IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE UNIQUE INDEX student_returns_utr ON student_returns (utr) WHERE status <> 'cancelled';
CREATE UNIQUE INDEX student_returns_statement_line ON student_returns (statement_line_id) WHERE statement_line_id IS NOT NULL;
CREATE INDEX student_returns_status ON student_returns (status, recorded_at);
CREATE INDEX student_returns_student ON student_returns (student_person_id, recorded_at);

-- Refund (REF-...): confirmed donation money paid back to the donor. Sponsor only, with a reason and a step-up; above
-- the refund threshold a second sponsor approves first. Approved: trust_bank → reserved (set aside, out of the pool).
-- Paid in net banking and recorded with its UTR: reserved → sponsor_funds. A statement debit then links to it.
CREATE TABLE refunds (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref               text NOT NULL UNIQUE,
  donation_id       uuid NOT NULL REFERENCES donations(id),
  amount_paise      bigint NOT NULL CHECK (amount_paise > 0),
  reason            text NOT NULL,
  status            text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'paid')),
  requested_by      uuid NOT NULL REFERENCES persons(id),
  approved_by       uuid REFERENCES persons(id),                -- the second person; null at or below the threshold
  action_id         uuid REFERENCES two_person_actions(id),
  approved_at       timestamptz NOT NULL,
  utr               text CHECK (utr = upper(btrim(utr)) AND utr <> ''),
  mode              text CHECK (mode IN ('neft', 'rtgs', 'imps', 'upi', 'cheque')),
  paid_on           date,
  paid_by           uuid REFERENCES persons(id),
  paid_at           timestamptz,
  statement_line_id text,
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK ((approved_by IS NULL) = (action_id IS NULL)),
  CHECK ((status = 'paid') = (utr IS NOT NULL AND mode IS NOT NULL AND paid_on IS NOT NULL AND paid_by IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE UNIQUE INDEX refunds_utr ON refunds (utr) WHERE utr IS NOT NULL;
CREATE UNIQUE INDEX refunds_statement_line ON refunds (statement_line_id) WHERE statement_line_id IS NOT NULL;
CREATE INDEX refunds_donation ON refunds (donation_id);

-- Reversal: a donation a person confirmed by mistake (the money never arrived; no statement shows it) is reversed,
-- with the same rules as a refund. Its record and confirmation leave the ledger; the row stays, marked reversed.
ALTER TABLE donations DROP CONSTRAINT donations_status_check;
ALTER TABLE donations ADD CONSTRAINT donations_status_check CHECK (status IN ('unconfirmed', 'confirmed', 'cancelled', 'reversed'));
ALTER TABLE donations ADD COLUMN reversed_by uuid REFERENCES persons(id), ADD COLUMN reversed_at timestamptz, ADD COLUMN reverse_reason text,
  ADD COLUMN reverse_approved_by uuid REFERENCES persons(id);
ALTER TABLE donations ADD CONSTRAINT donations_reversed CHECK ((status = 'reversed') = (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reverse_reason IS NOT NULL)
  AND (status <> 'reversed' OR statement_line_id IS NULL) AND (reverse_approved_by IS NULL OR reverse_approved_by <> reversed_by));
-- "confirmed_at is set exactly when confirmed" now also holds for a reversed donation, which was confirmed.
ALTER TABLE donations DROP CONSTRAINT donations_check1;
ALTER TABLE donations ADD CONSTRAINT donations_confirmed_at CHECK ((status IN ('confirmed', 'reversed')) = (confirmed_at IS NOT NULL));

-- Never deleted; what was paid, by whom and for what never changes. Status, confirmation and payment are written later.
CREATE FUNCTION student_returns_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'returns are never deleted (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'unconfirmed' AND (NEW.status <> OLD.status OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by)
     OR (OLD.statement_line_id IS NOT NULL AND NEW.statement_line_id IS DISTINCT FROM OLD.statement_line_id)
     OR NEW.ref <> OLD.ref OR NEW.student_person_id <> OLD.student_person_id OR NEW.claim_id <> OLD.claim_id OR NEW.amount_paise <> OLD.amount_paise
     OR NEW.mode <> OLD.mode OR NEW.utr <> OLD.utr OR NEW.paid_on <> OLD.paid_on OR NEW.recorded_by <> OLD.recorded_by OR NEW.recorded_at <> OLD.recorded_at THEN
    RAISE EXCEPTION 'a recorded return cannot be changed; cancel it and record it again' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER student_returns_guard BEFORE UPDATE OR DELETE ON student_returns FOR EACH ROW EXECUTE FUNCTION student_returns_guard();
CREATE TRIGGER student_returns_no_truncate BEFORE TRUNCATE ON student_returns FOR EACH STATEMENT EXECUTE FUNCTION student_returns_guard();

CREATE FUNCTION refunds_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'refunds are never deleted (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (OLD.status = 'paid' AND (NEW.status <> OLD.status OR NEW.utr IS DISTINCT FROM OLD.utr OR NEW.paid_on IS DISTINCT FROM OLD.paid_on OR NEW.paid_by IS DISTINCT FROM OLD.paid_by))
     OR (OLD.statement_line_id IS NOT NULL AND NEW.statement_line_id IS DISTINCT FROM OLD.statement_line_id)
     OR NEW.ref <> OLD.ref OR NEW.donation_id <> OLD.donation_id OR NEW.amount_paise <> OLD.amount_paise OR NEW.reason <> OLD.reason
     OR NEW.requested_by <> OLD.requested_by OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at <> OLD.approved_at THEN
    RAISE EXCEPTION 'a refund is approved once and paid once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER refunds_guard BEFORE UPDATE OR DELETE ON refunds FOR EACH ROW EXECUTE FUNCTION refunds_guard();
CREATE TRIGGER refunds_no_truncate BEFORE TRUNCATE ON refunds FOR EACH STATEMENT EXECUTE FUNCTION refunds_guard();

-- The bank statement (#64) also shows refunds going out and student returns coming in.
ALTER TABLE bank_statement_lines DROP CONSTRAINT bank_statement_lines_matched_type_check;
ALTER TABLE bank_statement_lines ADD CONSTRAINT bank_statement_lines_matched_type_check
  CHECK (matched_type IN ('unmatched', 'payment', 'donation', 'payment_return', 'bank_charge', 'interest', 'refund', 'student_return'));
ALTER TABLE bank_statement_lines ADD CONSTRAINT bank_statement_lines_refund_return
  CHECK ((matched_type NOT IN ('refund', 'student_return') OR matched_id IS NOT NULL)
     AND (matched_type <> 'refund' OR direction = 'debit') AND (matched_type <> 'student_return' OR direction = 'credit'));
