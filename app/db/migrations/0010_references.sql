-- Issue #25: reference numbers (SSDF-2026-000123, PAY-2026-0981, ...). One counter per kind and year.
-- Counters only ever go up, so a number is never handed out twice.
CREATE TABLE reference_counters (
  kind       text NOT NULL CHECK (kind IN ('claim', 'payment', 'donation', 'return', 'writeoff')),
  year       integer NOT NULL,
  last_value integer NOT NULL CHECK (last_value >= 0),
  PRIMARY KEY (kind, year)
);

CREATE FUNCTION reference_counters_only_up() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reference counters cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.last_value <= OLD.last_value THEN
    RAISE EXCEPTION 'reference counters can only increase (% -> %)', OLD.last_value, NEW.last_value USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER reference_counters_only_up BEFORE UPDATE OR DELETE ON reference_counters
  FOR EACH ROW EXECUTE FUNCTION reference_counters_only_up();
