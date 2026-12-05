-- Rule-set versions cannot be changed or deleted (migration 0011), but TRUNCATE skips row-level triggers and could still wipe
-- them. Every claim stores the version that decided it, so the history must survive. Refused here, like the audit log.
CREATE TRIGGER rule_sets_no_truncate BEFORE TRUNCATE ON rule_sets
  FOR EACH STATEMENT EXECUTE FUNCTION rule_sets_immutable();
