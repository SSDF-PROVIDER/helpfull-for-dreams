-- Issue #39: how each submitted claim was routed, and why. One row per decision; write-once. Readers use the LATEST row of a claim
-- (a later issue may route a claim again, for example after an appeal, and then adds a row). Every decision names the rule version it was made under, so it can always be explained.
CREATE TABLE claim_routing (
  id               bigserial PRIMARY KEY,
  claim_id         uuid NOT NULL REFERENCES claims(id),
  route            text NOT NULL CHECK (route IN ('auto', 'approver', 'sponsor')),
  reasons          text[] NOT NULL CHECK (cardinality(reasons) > 0),   -- codes, see src/lib/routing.ts
  second_approval  boolean NOT NULL,                                    -- the amount asked for is above the second-approval limit (the approved amount is checked again when it is decided)
  rule_version     integer NOT NULL REFERENCES rule_sets(version),
  autos_before     integer NOT NULL CHECK (autos_before >= 0),          -- automatic approvals this student already had this month
  decided_at       timestamptz NOT NULL,
  CHECK (route <> 'auto' OR NOT second_approval)                        -- an automatic approval is never above the second-approval limit
);
CREATE INDEX claim_routing_claim ON claim_routing (claim_id, id DESC);
CREATE INDEX claim_routing_autos ON claim_routing (decided_at) WHERE route = 'auto';

CREATE FUNCTION claim_routing_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'routing decisions are write-once (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claim_routing_write_once BEFORE UPDATE OR DELETE ON claim_routing FOR EACH ROW EXECUTE FUNCTION claim_routing_write_once();
CREATE TRIGGER claim_routing_no_truncate BEFORE TRUNCATE ON claim_routing FOR EACH STATEMENT EXECUTE FUNCTION claim_routing_write_once();
