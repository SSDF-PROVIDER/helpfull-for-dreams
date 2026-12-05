-- Issue #93: fallback sign-up for students who do not match the roll list.
-- The proof image is stored encrypted under the applicant's own key. It is viewable by an
-- admin only while the application is pending review, and deleted 90 days after the decision.
CREATE TABLE fallback_applications (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id          uuid NOT NULL REFERENCES persons(id),
  token_hash         text NOT NULL UNIQUE,
  status             text NOT NULL CHECK (status IN ('otp_pending', 'pending_review', 'approved', 'rejected')),
  attempt_no         integer NOT NULL DEFAULT 1,       -- 1 = first submission; resubmissions go up to 4
  proof_type         text NOT NULL CHECK (proof_type IN ('id_card', 'marksheet', 'fee_receipt', 'bonafide')),
  passing_year       integer NOT NULL,                 -- as typed by the applicant
  password_hash      text NOT NULL,
  mobile_verified    boolean NOT NULL DEFAULT false,
  image_enc          bytea,
  image_mime         text,
  image_sha256       text,
  scan_status        text NOT NULL DEFAULT 'not_scanned',  -- virus scanning arrives with the Phase 2 upload service
  reject_reason      text,
  decided_by         uuid REFERENCES persons(id),
  decided_at         timestamptz,
  image_delete_after timestamptz,
  created_at         timestamptz NOT NULL,
  updated_at         timestamptz NOT NULL
);
CREATE INDEX fallback_applications_status ON fallback_applications (status);
CREATE UNIQUE INDEX fallback_one_open ON fallback_applications (person_id) WHERE status IN ('otp_pending', 'pending_review');
