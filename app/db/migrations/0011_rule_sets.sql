-- Issue #26: versioned settings. Every change creates a new immutable rule-set version.
-- A claim stores the version that decided it, so later changes never touch claims already in flight.
CREATE TABLE rule_sets (
  version      integer PRIMARY KEY CHECK (version >= 1),
  values       jsonb NOT NULL,
  created_by   uuid REFERENCES persons(id),          -- who proposed it (NULL for the first version)
  approved_by  uuid REFERENCES persons(id),          -- the second person (NULL for the first version)
  action_id    uuid REFERENCES two_person_actions(id),
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);

CREATE FUNCTION rule_sets_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'rule_sets are immutable (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER rule_sets_immutable BEFORE UPDATE OR DELETE ON rule_sets
  FOR EACH ROW EXECUTE FUNCTION rule_sets_immutable();
