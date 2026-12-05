-- Issue #38: fraud checks. When a claim is submitted it is compared with the other claims; a hit flags it for an approver.
-- bill_key is the bill number + seller + amount in a form where capitals, spaces and punctuation do not matter. It is worked
-- out when the claim is submitted (while the details can still change) and never changes after.
ALTER TABLE claim_details ADD COLUMN bill_key text;
CREATE INDEX claim_details_bill_key ON claim_details (bill_key) WHERE bill_key IS NOT NULL;
-- Finding another claim with the same file by its fingerprint.
CREATE INDEX document_versions_sha256 ON document_versions (sha256);

-- Why a claim was flagged, and which other claim it matched. Only approvers and sponsors read this; the student is told
-- only that the claim is being checked (the other claim may belong to someone else). Write-once.
CREATE TABLE claim_flags (
  id               bigserial PRIMARY KEY,
  claim_id         uuid NOT NULL REFERENCES claims(id),
  kind             text NOT NULL CHECK (kind IN ('same_file', 'same_bill', 'student_flagged')),
  matched_claim_id uuid REFERENCES claims(id),
  detail           text NOT NULL,
  created_at       timestamptz NOT NULL,
  CHECK ((kind = 'student_flagged') = (matched_claim_id IS NULL)),
  CHECK (matched_claim_id IS NULL OR matched_claim_id <> claim_id)
);
CREATE INDEX claim_flags_claim ON claim_flags (claim_id);

-- A student flagged after a write-off or a failed post-check: every later claim of theirs is flagged for manual approval.
CREATE TABLE student_flags (
  id         bigserial PRIMARY KEY,
  person_id  uuid NOT NULL REFERENCES students(person_id),
  reason     text NOT NULL CHECK (reason IN ('write_off', 'failed_post_check')),
  claim_id   uuid REFERENCES claims(id),
  created_at timestamptz NOT NULL
);
CREATE INDEX student_flags_person ON student_flags (person_id);

CREATE FUNCTION fraud_records_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'fraud flags are write-once (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claim_flags_write_once BEFORE UPDATE OR DELETE ON claim_flags FOR EACH ROW EXECUTE FUNCTION fraud_records_write_once();
CREATE TRIGGER claim_flags_no_truncate BEFORE TRUNCATE ON claim_flags FOR EACH STATEMENT EXECUTE FUNCTION fraud_records_write_once();
CREATE TRIGGER student_flags_write_once BEFORE UPDATE OR DELETE ON student_flags FOR EACH ROW EXECUTE FUNCTION fraud_records_write_once();
CREATE TRIGGER student_flags_no_truncate BEFORE TRUNCATE ON student_flags FOR EACH STATEMENT EXECUTE FUNCTION fraud_records_write_once();
