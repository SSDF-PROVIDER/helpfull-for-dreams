-- Issue #17: personal-data store keyed by person_id, one encryption key per person.
-- Other tables (audit, ledger, claims) hold only person ids, never personal values.
CREATE TABLE persons (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Each person's data key, wrapped (encrypted) with the master key.
-- Erasure = destroy the key: wrapped_key becomes NULL and the data is unreadable.
CREATE TABLE person_keys (
  person_id    uuid PRIMARY KEY REFERENCES persons(id),
  wrapped_key  bytea,
  key_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  destroyed_at timestamptz,
  CHECK ((wrapped_key IS NULL) = (destroyed_at IS NOT NULL))
);

-- One encrypted value per (person, field). lookup_hash is a keyed blind index so
-- a value (for example a student ID) can be found without storing it in clear.
CREATE TABLE personal_data (
  person_id   uuid NOT NULL REFERENCES persons(id),
  field       text NOT NULL,
  ciphertext  text NOT NULL,
  lookup_hash bytea,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person_id, field)
);
CREATE INDEX personal_data_lookup ON personal_data (field, lookup_hash) WHERE lookup_hash IS NOT NULL;
