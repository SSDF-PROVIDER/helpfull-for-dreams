-- Issues #21 and #20: roll list, students, student credentials, sign-up and OTP.
-- Personal values (student ID, name, second secret, mobile, email) live in personal_data
-- under each person's key. These tables hold only ids, years, flags and hashes.

CREATE TABLE roll_list_batches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uploaded_by   uuid REFERENCES persons(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  file_sha256   text NOT NULL,
  file_enc      text,                         -- staged CSV, encrypted; removed after confirm
  status        text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'confirmed', 'discarded')),
  summary       jsonb NOT NULL,               -- counts only, never student details
  confirmed_by  uuid REFERENCES persons(id),
  confirmed_at  timestamptz
);

CREATE TABLE roll_list_entries (
  person_id         uuid PRIMARY KEY REFERENCES persons(id),
  passing_year      integer NOT NULL,
  has_second_secret boolean NOT NULL,
  has_mobile        boolean NOT NULL,
  first_batch       uuid NOT NULL REFERENCES roll_list_batches(id),
  last_batch        uuid NOT NULL REFERENCES roll_list_batches(id),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE students (
  person_id    uuid PRIMARY KEY REFERENCES persons(id),
  passing_year integer NOT NULL,
  status       text NOT NULL DEFAULT 'active'
               CHECK (status IN ('active', 'suspended', 'graduated', 'expired', 'dropped_out')),
  source       text NOT NULL CHECK (source IN ('roll_list', 'fallback')),
  activated_at timestamptz NOT NULL
);

CREATE TABLE student_credentials (
  person_id       uuid PRIMARY KEY REFERENCES persons(id),
  password_hash   text NOT NULL,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  last_login_at   timestamptz
);

-- A started sign-up, waiting for the one-time code.
CREATE TABLE student_signups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash    text NOT NULL UNIQUE,
  person_id     uuid NOT NULL REFERENCES persons(id),
  password_hash text NOT NULL,
  status        text NOT NULL DEFAULT 'otp_pending' CHECK (status IN ('otp_pending', 'done')),
  created_at    timestamptz NOT NULL,
  expires_at    timestamptz NOT NULL
);

CREATE TABLE otp_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose    text NOT NULL CHECK (purpose IN ('signup', 'reset')),
  person_id  uuid NOT NULL REFERENCES persons(id),
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts   integer NOT NULL DEFAULT 0,
  used_at    timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX otp_codes_person ON otp_codes (person_id, purpose, created_at);

-- Generic sliding-window rate limits (OTP sends, sign-up attempts, student sign-ins).
CREATE TABLE rate_events (
  id  bigserial PRIMARY KEY,
  key text NOT NULL,
  at  timestamptz NOT NULL
);
CREATE INDEX rate_events_key_at ON rate_events (key, at);

-- Development and staging only (SMS_PROVIDER=fake): messages "sent" are recorded here instead.
CREATE TABLE fake_outbox (
  id         bigserial PRIMARY KEY,
  channel    text NOT NULL,
  recipient  text NOT NULL,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
