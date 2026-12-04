-- Issue #19: staff authentication (invite-only, password + TOTP), sessions, lockout, rate limits.
CREATE TABLE staff_credentials (
  person_id        uuid PRIMARY KEY REFERENCES persons(id),
  password_hash    text NOT NULL,                -- the TOTP secret is stored in personal_data (encrypted)
  totp_enabled_at  timestamptz,            -- NULL until the first code is confirmed
  totp_last_step   bigint,                 -- stops a code being used twice
  failed_attempts  integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_login_at    timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id    uuid NOT NULL REFERENCES persons(id),
  token_hash   text NOT NULL UNIQUE,       -- sha256 of the one-time token
  roles        user_role[] NOT NULL,
  invited_by   uuid REFERENCES persons(id),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT ('student' = ANY(roles)))     -- students never get staff invites
);

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id    uuid NOT NULL REFERENCES persons(id),
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  step_up_at   timestamptz,
  ip           text,
  device       text,
  revoked_at   timestamptz
);
CREATE INDEX sessions_person ON sessions (person_id);

-- Failed and successful sign-in attempts, for per-address rate limits.
CREATE TABLE auth_attempts (
  id  bigserial PRIMARY KEY,
  ip  text NOT NULL,
  at  timestamptz NOT NULL,
  ok  boolean NOT NULL
);
CREATE INDEX auth_attempts_ip_at ON auth_attempts (ip, at);
