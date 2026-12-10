-- Issue #82, part 2: retention (plan section 11). Personal data is removed once its keeping period has passed; the money
-- trail stays whole. What goes: bank details (account number, holder name, UPI id, passbook photo) after graduation plus the
-- rule's years, and only once every claim is closed; claim documents, bills and completion proofs 8 years after the claim
-- closed; payment screenshots 8 years after the payment; a statement line's description and reference 8 years after the
-- transaction. What stays: every row, amount, date, UTR, last 4 digits, IFSC, document fingerprint, the ledger and the audit
-- log. Each guard below allows exactly that removal, once, and nothing else.

-- ---------- documents: the bytes go, the record stays ----------
ALTER TABLE document_versions ADD COLUMN purged_at timestamptz;
ALTER TABLE document_versions DROP CONSTRAINT document_versions_check1;   -- content_enc IS NOT NULL OR scan_status = 'infected'
ALTER TABLE document_versions ADD CONSTRAINT document_versions_has_bytes CHECK (content_enc IS NOT NULL OR scan_status = 'infected' OR purged_at IS NOT NULL);
ALTER TABLE document_versions ADD CONSTRAINT document_versions_purged_empty CHECK (purged_at IS NULL OR content_enc IS NULL);

CREATE OR REPLACE FUNCTION document_versions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'document_versions are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.document_id, NEW.version, NEW.content_type, NEW.size_bytes, NEW.sha256, NEW.uploaded_by, NEW.uploaded_at)
     IS DISTINCT FROM (OLD.id, OLD.document_id, OLD.version, OLD.content_type, OLD.size_bytes, OLD.sha256, OLD.uploaded_by, OLD.uploaded_at) THEN
    RAISE EXCEPTION 'document version content is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.purged_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'a removed document stays removed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- Retention: the bytes are removed and nothing else changes.
  IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL THEN
    IF NEW.content_enc IS NOT NULL OR NEW.scan_status <> OLD.scan_status OR NEW.scanned_at IS DISTINCT FROM OLD.scanned_at THEN
      RAISE EXCEPTION 'removing a document only empties its bytes' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.scan_status <> 'pending' THEN
    RAISE EXCEPTION 'a scanned document version is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.content_enc IS DISTINCT FROM OLD.content_enc AND NEW.scan_status <> 'infected' THEN
    RAISE EXCEPTION 'document bytes may only be removed when the scan finds a virus' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------- bank details: the account number, name and UPI id go; last 4 digits and IFSC stay ----------
ALTER TABLE bank_account_versions ADD COLUMN purged_at timestamptz;
ALTER TABLE bank_account_versions ALTER COLUMN holder_name_enc DROP NOT NULL;
ALTER TABLE bank_account_versions ALTER COLUMN account_number_enc DROP NOT NULL;
ALTER TABLE bank_account_versions ADD CONSTRAINT bank_versions_details_or_purged CHECK (
  (purged_at IS NULL AND holder_name_enc IS NOT NULL AND account_number_enc IS NOT NULL)
  OR (purged_at IS NOT NULL AND holder_name_enc IS NULL AND account_number_enc IS NULL AND upi_id_enc IS NULL));
-- Removed details are never payable.
ALTER TABLE bank_account_versions ADD CONSTRAINT bank_versions_purged_not_payable CHECK (purged_at IS NULL OR status IN ('superseded', 'cancelled', 'rejected'));

CREATE OR REPLACE FUNCTION bank_versions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'bank account versions are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.account_last4 <> OLD.account_last4 OR NEW.ifsc <> OLD.ifsc OR NEW.proof_document_id <> OLD.proof_document_id
     OR NEW.student_person_id <> OLD.student_person_id OR NEW.version <> OLD.version THEN
    RAISE EXCEPTION 'bank details are never edited; enter a new version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.purged_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'removed bank details stay removed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The encrypted details change only by being removed (retention), never to another value.
  IF NEW.purged_at IS NULL AND (NEW.holder_name_enc IS DISTINCT FROM OLD.holder_name_enc OR NEW.account_number_enc IS DISTINCT FROM OLD.account_number_enc
     OR NEW.upi_id_enc IS DISTINCT FROM OLD.upi_id_enc) THEN
    RAISE EXCEPTION 'bank details are never edited; enter a new version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------- statement lines: the description and reference go; date, amount and match stay ----------
ALTER TABLE bank_statement_lines ADD COLUMN purged_at timestamptz;

CREATE OR REPLACE FUNCTION bank_statement_lines_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.import_id <> OLD.import_id OR NEW.txn_date <> OLD.txn_date OR NEW.direction <> OLD.direction
     OR NEW.amount_paise <> OLD.amount_paise OR NEW.fingerprint <> OLD.fingerprint THEN
    RAISE EXCEPTION 'a statement line is what the bank said; it is matched once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.purged_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'a removed statement description stays removed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- Retention: the description and reference are emptied and nothing else changes.
  IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL THEN
    IF NEW.narration <> '' OR NEW.reference <> '' OR (NEW.matched_type, NEW.matched_id, NEW.matched_by, NEW.matched_at, NEW.note)
       IS DISTINCT FROM (OLD.matched_type, OLD.matched_id, OLD.matched_by, OLD.matched_at, OLD.note) THEN
      RAISE EXCEPTION 'removing a statement description only empties it' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.matched_type <> 'unmatched' OR NEW.reference <> OLD.reference OR NEW.narration <> OLD.narration THEN
    RAISE EXCEPTION 'a statement line is what the bank said; it is matched once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
