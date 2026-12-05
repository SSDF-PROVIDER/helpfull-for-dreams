-- Issue #34: categories and category versions.
-- A category is an identity; every add, edit, retire or restore (each approved by a second sponsor) writes a NEW
-- immutable version. A claim stores the version id it was made under, so later changes never touch it.
CREATE TABLE categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE category_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id    uuid NOT NULL REFERENCES categories(id),
  version        integer NOT NULL CHECK (version >= 1),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  group_name     text NOT NULL CHECK (length(btrim(group_name)) BETWEEN 2 AND 60),
  description    text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  support_period text NOT NULL CHECK (support_period IN ('monthly', 'per_semester', 'per_year', 'one_time', 'per_incident')),
  min_paise      bigint NOT NULL CHECK (min_paise >= 100),
  typical_paise  bigint NOT NULL,
  max_paise      bigint NOT NULL CHECK (max_paise <= 100000000),
  claim_types    text[] NOT NULL,
  health         boolean NOT NULL DEFAULT false,   -- documents visible only to health-cleared approvers
  emergency      boolean NOT NULL DEFAULT false,   -- never auto-approved, proof within 7 days, never blocked by overdue bills
  retired        boolean NOT NULL DEFAULT false,   -- a retired category takes no new claims
  created_by     uuid REFERENCES persons(id),      -- who proposed it
  approved_by    uuid REFERENCES persons(id),      -- the second person
  action_id      uuid REFERENCES two_person_actions(id),
  reason         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_id, version),
  CHECK (min_paise <= typical_paise AND typical_paise <= max_paise),
  CHECK (claim_types <@ ARRAY['reimbursement', 'advance', 'staged']::text[]),
  CHECK ('reimbursement' = ANY (claim_types)),                       -- reimbursement is available in every category
  CHECK (NOT (emergency AND 'staged' = ANY (claim_types))),          -- an emergency is never paid in stages
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);
CREATE INDEX category_versions_latest ON category_versions (category_id, version DESC);

CREATE FUNCTION category_versions_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'category_versions are immutable (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER category_versions_immutable BEFORE UPDATE OR DELETE ON category_versions
  FOR EACH ROW EXECUTE FUNCTION category_versions_immutable();
-- TRUNCATE skips row triggers, so it needs its own: the history claims depend on cannot be wiped in one statement either.
CREATE TRIGGER category_versions_no_truncate BEFORE TRUNCATE ON category_versions
  FOR EACH STATEMENT EXECUTE FUNCTION category_versions_immutable();
CREATE TRIGGER categories_no_truncate BEFORE TRUNCATE ON categories
  FOR EACH STATEMENT EXECUTE FUNCTION category_versions_immutable();

-- A name belongs to one category at a time: capitals and spaces at the ends are ignored, and a retired category keeps its
-- name. A trigger keeps this table in step with every new version, so no code path can get round it. Renaming a category
-- gives its old name back.
CREATE TABLE category_names (
  category_id uuid PRIMARY KEY REFERENCES categories(id),
  name_key    text NOT NULL UNIQUE
);

CREATE FUNCTION category_names_sync() RETURNS trigger AS $$
BEGIN
  INSERT INTO category_names (category_id, name_key) VALUES (NEW.category_id, lower(btrim(NEW.name)))
  ON CONFLICT (category_id) DO UPDATE SET name_key = EXCLUDED.name_key;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER category_names_sync AFTER INSERT ON category_versions
  FOR EACH ROW EXECUTE FUNCTION category_names_sync();

-- The reservation list is maintained only by the trigger above: nobody deletes from it or empties it.
CREATE FUNCTION category_names_protected() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'category_names is maintained automatically (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER category_names_no_delete BEFORE DELETE ON category_names FOR EACH ROW EXECUTE FUNCTION category_names_protected();
CREATE TRIGGER category_names_no_truncate BEFORE TRUNCATE ON category_names FOR EACH STATEMENT EXECUTE FUNCTION category_names_protected();
