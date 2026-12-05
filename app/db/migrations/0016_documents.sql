-- Issue #33: documents and document versions, with virus scanning and quarantine.
-- A document is one thing a person uploaded for a purpose (a bill, a proof, a bank photo). Every upload is a NEW
-- version: versions are never overwritten or deleted. The bytes are stored encrypted under the owner's key, so
-- erasing the person (destroying the key) makes them unreadable. A version is "pending" (quarantine) until a scan passes.
CREATE TABLE documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_person_id uuid NOT NULL REFERENCES persons(id),     -- whose key encrypts the bytes (the student)
  kind            text NOT NULL CHECK (kind IN ('claim_proof', 'bill', 'completion_proof', 'bank_proof')),
  subject_type    text NOT NULL,                            -- what it belongs to, for example 'claim'
  subject_id      text NOT NULL,
  created_by      uuid NOT NULL REFERENCES persons(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_subject ON documents (subject_type, subject_id);
CREATE INDEX documents_owner ON documents (owner_person_id);

CREATE TABLE document_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES documents(id),
  version      integer NOT NULL CHECK (version >= 1),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'application/pdf')),
  size_bytes   integer NOT NULL CHECK (size_bytes > 0),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_enc  bytea,                                       -- emptied only if a later scan finds a virus
  scan_status  text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'infected')),
  scanned_at   timestamptz,
  uploaded_by  uuid NOT NULL REFERENCES persons(id),
  uploaded_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version),
  CHECK ((scan_status = 'pending') = (scanned_at IS NULL)),
  CHECK (content_enc IS NOT NULL OR scan_status = 'infected'),
  CHECK (scan_status <> 'infected' OR content_enc IS NULL)           -- an infected file keeps no bytes
);
CREATE INDEX document_versions_pending ON document_versions (uploaded_at) WHERE scan_status = 'pending';

-- What a document is, whose it is and what it belongs to never change (the bytes are encrypted for the owner, so changing
-- the owner would make every version unreadable), and a document is never deleted.
CREATE FUNCTION documents_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'documents are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.owner_person_id, NEW.kind, NEW.subject_type, NEW.subject_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.owner_person_id, OLD.kind, OLD.subject_type, OLD.subject_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a document''s owner, kind and subject are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER documents_guard BEFORE UPDATE OR DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION documents_guard();

-- Never overwritten, never deleted. The only change allowed is the scan result on a version still in quarantine
-- (and wiping the bytes when that result is "infected").
CREATE FUNCTION document_versions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'document_versions are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.scan_status <> 'pending' THEN
    RAISE EXCEPTION 'a scanned document version is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.document_id, NEW.version, NEW.content_type, NEW.size_bytes, NEW.sha256, NEW.uploaded_by, NEW.uploaded_at)
     IS DISTINCT FROM (OLD.id, OLD.document_id, OLD.version, OLD.content_type, OLD.size_bytes, OLD.sha256, OLD.uploaded_by, OLD.uploaded_at) THEN
    RAISE EXCEPTION 'document version content is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.content_enc IS DISTINCT FROM OLD.content_enc AND NEW.scan_status <> 'infected' THEN
    RAISE EXCEPTION 'document bytes may only be removed when the scan finds a virus' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER document_versions_guard BEFORE UPDATE OR DELETE ON document_versions
  FOR EACH ROW EXECUTE FUNCTION document_versions_guard();

-- TRUNCATE skips row triggers, so it is refused separately: the record cannot be wiped in one statement either.
CREATE FUNCTION documents_no_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'documents and their versions cannot be truncated' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER document_versions_no_truncate BEFORE TRUNCATE ON document_versions FOR EACH STATEMENT EXECUTE FUNCTION documents_no_truncate();
CREATE TRIGGER documents_no_truncate BEFORE TRUNCATE ON documents FOR EACH STATEMENT EXECUTE FUNCTION documents_no_truncate();

-- The sign-up proof pictures (#93) use the same scan states.
UPDATE fallback_applications SET scan_status = 'pending' WHERE scan_status = 'not_scanned';
ALTER TABLE fallback_applications ALTER COLUMN scan_status SET DEFAULT 'pending';
ALTER TABLE fallback_applications ADD CONSTRAINT fallback_scan_status_check CHECK (scan_status IN ('pending', 'clean', 'infected'));
