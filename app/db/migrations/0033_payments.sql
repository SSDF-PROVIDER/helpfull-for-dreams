-- Issues #62 and #63: recording manual payments and confirming them (plan v0 sections 6 and 20).
-- A sponsor pays a READY TO PAY claim in net banking and records it here. A different person, or a matching bank
-- statement line, confirms it. The payee is the verified bank-account version at the moment of payment (snapshot).

-- A payment's optional screenshot is stored like any other upload.
ALTER TABLE documents DROP CONSTRAINT documents_kind_check;
ALTER TABLE documents ADD CONSTRAINT documents_kind_check CHECK (kind IN ('claim_proof', 'bill', 'completion_proof', 'bank_proof', 'payment_proof'));

CREATE TABLE payments (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref                     text NOT NULL UNIQUE,                                  -- PAY-2026-0981
  claim_id                uuid NOT NULL REFERENCES claims(id),
  tranche_no              integer NOT NULL CHECK (tranche_no IN (1, 2)),         -- 2 only for the second part of a course
  bank_account_version_id uuid NOT NULL REFERENCES bank_account_versions(id),    -- the payee snapshot
  amount_paise            bigint NOT NULL CHECK (amount_paise > 0),
  mode                    text NOT NULL CHECK (mode IN ('neft', 'rtgs', 'imps', 'upi', 'cheque')),
  utr                     text NOT NULL CHECK (utr = upper(btrim(utr)) AND utr <> ''),
  paid_on                 date NOT NULL,
  from_account            text NOT NULL CHECK (length(btrim(from_account)) BETWEEN 2 AND 60), -- which trust account it left
  screenshot_document_id  uuid REFERENCES documents(id),
  status                  text NOT NULL DEFAULT 'unconfirmed' CHECK (status IN ('unconfirmed', 'confirmed', 'returned')),
  paid_by                 uuid NOT NULL REFERENCES persons(id),
  recorded_at             timestamptz NOT NULL,
  confirmed_via           text CHECK (confirmed_via IN ('person', 'statement')),
  confirmed_by            uuid REFERENCES persons(id),
  confirmed_at            timestamptz,
  statement_line_id       text,
  CHECK (confirmed_by IS NULL OR confirmed_by <> paid_by),                       -- the confirmer is never the payer
  CHECK ((confirmed_at IS NOT NULL) = (confirmed_via IS NOT NULL)),
  CHECK (confirmed_via IS NULL OR (confirmed_via = 'person' AND confirmed_by IS NOT NULL) OR (confirmed_via = 'statement' AND statement_line_id IS NOT NULL)),
  CHECK (status <> 'confirmed' OR confirmed_at IS NOT NULL)
);
-- One payment per claim part, and a bank reference is used once. A returned payment (#65) frees both.
CREATE UNIQUE INDEX payments_one_per_part ON payments (claim_id, tranche_no) WHERE status <> 'returned';
CREATE UNIQUE INDEX payments_utr ON payments (utr) WHERE status <> 'returned';
CREATE INDEX payments_unconfirmed ON payments (recorded_at) WHERE status = 'unconfirmed';

-- Payments are never deleted; only their confirmation and return are recorded later.
CREATE FUNCTION payments_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'payments are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.claim_id <> OLD.claim_id OR NEW.tranche_no <> OLD.tranche_no OR NEW.bank_account_version_id <> OLD.bank_account_version_id
     OR NEW.amount_paise <> OLD.amount_paise OR NEW.paid_by <> OLD.paid_by OR NEW.ref <> OLD.ref THEN
    RAISE EXCEPTION 'a recorded payment cannot be changed (only a typo in the bank reference, audited)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payments_guard BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION payments_guard();
CREATE TRIGGER payments_no_truncate BEFORE TRUNCATE ON payments FOR EACH STATEMENT EXECUTE FUNCTION payments_guard();

-- "Being paid by Sponsor A": who opened a claim on the ready-to-pay list, so two sponsors do not both pay it.
CREATE TABLE payment_openings (
  claim_id  uuid PRIMARY KEY REFERENCES claims(id),
  opened_by uuid NOT NULL REFERENCES persons(id),
  opened_at timestamptz NOT NULL
);
