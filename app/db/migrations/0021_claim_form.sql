-- Issue #35: what a student fills in on the claim form, and the declaration they accept when they submit.
-- One row per claim. It can change only while the claim is a DRAFT; once submitted it is a record and never changes.
CREATE TABLE claim_details (
  claim_id            uuid PRIMARY KEY REFERENCES claims(id),
  purpose             text NOT NULL DEFAULT '' CHECK (length(purpose) <= 500),
  bill_number         text NOT NULL DEFAULT '' CHECK (length(bill_number) <= 40),
  vendor              text NOT NULL DEFAULT '' CHECK (length(vendor) <= 100),
  bill_date           date,
  items               jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 30),
  declaration_version text,                       -- which wording the student accepted (see src/lib/declaration.ts)
  declaration_at      timestamptz,                -- and when
  updated_at          timestamptz NOT NULL,
  CHECK ((declaration_version IS NULL) = (declaration_at IS NULL))
);

CREATE FUNCTION claim_details_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'claim details are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- Only a draft can still be edited. The claim row is locked by whoever is changing it, so this sees the true status.
  IF (SELECT status FROM claims WHERE id = OLD.claim_id) <> 'draft' THEN
    RAISE EXCEPTION 'a submitted claim''s details are a record and cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.claim_id <> OLD.claim_id THEN
    RAISE EXCEPTION 'claim details cannot move to another claim' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claim_details_guard BEFORE UPDATE OR DELETE ON claim_details FOR EACH ROW EXECUTE FUNCTION claim_details_guard();
CREATE TRIGGER claim_details_no_truncate BEFORE TRUNCATE ON claim_details FOR EACH STATEMENT EXECUTE FUNCTION claim_details_guard();
