-- Issue #22: contact changes and lost-phone recovery, both with a 48 hour cooling-off.
ALTER TABLE otp_codes DROP CONSTRAINT otp_codes_purpose_check;
ALTER TABLE otp_codes ADD CONSTRAINT otp_codes_purpose_check CHECK (purpose IN ('signup', 'reset', 'contact'));

-- After a reported change the student must reset their password before signing in again.
ALTER TABLE student_credentials ADD COLUMN must_reset boolean NOT NULL DEFAULT false;

CREATE TABLE contact_change_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id         uuid NOT NULL REFERENCES persons(id),
  field             text NOT NULL CHECK (field IN ('mobile', 'email')),  -- bank details join this in Phase 4
  status            text NOT NULL CHECK (status IN ('otp_pending', 'cooling_off', 'applied', 'cancelled')),
  report_token_hash text NOT NULL UNIQUE,
  created_at        timestamptz NOT NULL,
  verified_at       timestamptz,
  apply_after       timestamptz,
  applied_at        timestamptz,
  cancelled_at      timestamptz,
  cancel_reason     text
);
CREATE UNIQUE INDEX contact_one_open ON contact_change_requests (person_id, field) WHERE status IN ('otp_pending', 'cooling_off');

-- Lost phone: the student cannot receive codes, so an admin checks identity in person first.
-- The new number is supplied by the student; the admin never sees or types contact details.
CREATE TABLE account_recoveries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id         uuid NOT NULL REFERENCES persons(id),
  status            text NOT NULL CHECK (status IN ('pending_admin', 'cooling_off', 'applied', 'rejected', 'cancelled')),
  report_token_hash text UNIQUE,
  created_at        timestamptz NOT NULL,
  reviewed_by       uuid REFERENCES persons(id),
  reviewed_at       timestamptz,
  reject_reason     text,
  apply_after       timestamptz,
  applied_at        timestamptz,
  cancelled_at      timestamptz
);
CREATE UNIQUE INDEX recovery_one_open ON account_recoveries (person_id) WHERE status IN ('pending_admin', 'cooling_off');

-- Nobody, including a buggy or malicious admin screen, can change or remove a person's verified
-- mobile or email directly. Only the cooling-off code (and erasure) sets app.allow_contact_write.
CREATE FUNCTION protect_contact_fields() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_contact_write', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'contact details can only be changed through the 48 hour cooling-off process'
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER personal_data_protect_contact
  BEFORE UPDATE OR DELETE ON personal_data
  FOR EACH ROW WHEN (OLD.field IN ('mobile', 'email'))
  EXECUTE FUNCTION protect_contact_fields();
