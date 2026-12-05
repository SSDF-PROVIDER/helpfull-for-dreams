-- Issue #60: student bank details and sponsor verification (plan v0 sections 6 and 20).
-- Every entry or change is a NEW version; versions are never edited except to record the check, and never deleted.
-- Holder name, account number and UPI id are stored encrypted under the student's own key; only the last 4 digits
-- and the IFSC (a public branch code) are in clear. A payment stores the version it was paid to (the payee snapshot).

-- A change of bank details is a contact change: code, 48 hours, alert to the old mobile and email, "Not you? Report".
ALTER TABLE contact_change_requests DROP CONSTRAINT contact_change_requests_field_check;
ALTER TABLE contact_change_requests ADD CONSTRAINT contact_change_requests_field_check CHECK (field IN ('mobile', 'email', 'bank'));
ALTER TABLE otp_codes DROP CONSTRAINT otp_codes_purpose_check;
ALTER TABLE otp_codes ADD CONSTRAINT otp_codes_purpose_check CHECK (purpose IN ('signup', 'reset', 'contact', 'bank'));

CREATE TABLE bank_account_versions (
  id                  uuid PRIMARY KEY,
  student_person_id   uuid NOT NULL REFERENCES students(person_id),
  version             integer NOT NULL CHECK (version >= 1),
  holder_name_enc     text NOT NULL,
  account_number_enc  text NOT NULL,
  upi_id_enc          text,
  account_last4       text NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  ifsc                text NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  proof_document_id   uuid NOT NULL REFERENCES documents(id),     -- passbook page or cancelled cheque
  -- otp_pending: a change waiting for the student's code; pending_check: waiting for a sponsor; review: the name did
  -- not match, a sponsor looks again; verified: payable (from effective_from); superseded by a newer verified version.
  status              text NOT NULL CHECK (status IN ('otp_pending', 'pending_check', 'review', 'verified', 'rejected', 'cancelled', 'superseded')),
  change_request_id   uuid REFERENCES contact_change_requests(id), -- set for a change (not for the first entry)
  created_at          timestamptz NOT NULL,
  checked_by          uuid REFERENCES persons(id),
  checked_at          timestamptz,
  check_note          text,
  effective_from      timestamptz,                                  -- payments may use it from here (after the 48 hours)
  UNIQUE (student_person_id, version),
  CHECK (checked_by IS NULL OR checked_by <> student_person_id),
  CHECK ((status IN ('verified', 'superseded')) = (effective_from IS NOT NULL)),
  CHECK (status NOT IN ('verified', 'review', 'rejected') OR (checked_by IS NOT NULL AND checked_at IS NOT NULL))
);
-- One version in progress at a time, and one verified.
CREATE UNIQUE INDEX bank_one_open ON bank_account_versions (student_person_id) WHERE status IN ('otp_pending', 'pending_check', 'review');
CREATE UNIQUE INDEX bank_one_verified ON bank_account_versions (student_person_id) WHERE status = 'verified';
CREATE INDEX bank_to_check ON bank_account_versions (created_at) WHERE status IN ('pending_check', 'review');

CREATE FUNCTION bank_versions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'bank account versions are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.holder_name_enc <> OLD.holder_name_enc OR NEW.account_number_enc <> OLD.account_number_enc
     OR NEW.upi_id_enc IS DISTINCT FROM OLD.upi_id_enc OR NEW.account_last4 <> OLD.account_last4 OR NEW.ifsc <> OLD.ifsc
     OR NEW.proof_document_id <> OLD.proof_document_id OR NEW.student_person_id <> OLD.student_person_id OR NEW.version <> OLD.version THEN
    RAISE EXCEPTION 'bank details are never edited; enter a new version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER bank_versions_guard BEFORE UPDATE OR DELETE ON bank_account_versions FOR EACH ROW EXECUTE FUNCTION bank_versions_guard();
CREATE TRIGGER bank_versions_no_truncate BEFORE TRUNCATE ON bank_account_versions FOR EACH STATEMENT EXECUTE FUNCTION bank_versions_guard();
