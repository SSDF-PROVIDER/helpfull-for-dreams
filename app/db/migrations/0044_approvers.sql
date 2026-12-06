-- Issue #46: approvers, managed by sponsors (plan v0 sections 1, 5, 13.3).
-- An approver decides claims up to their LIMIT, and no more than their DAILY CAP in a day [default Rs 50,000]. Creating one,
-- and anything that widens what they may do (a higher limit or cap, health clearance, a new term), needs two sponsors;
-- narrowing it, pausing and resuming take one. The term is one year, renewable. Health-cleared approvers (1-2 people)
-- are the only ones who see health claims. A conflict keeps an approver away from one student's claims.
CREATE TABLE approvers (
  person_id        uuid PRIMARY KEY REFERENCES persons(id),
  limit_paise      bigint NOT NULL CHECK (limit_paise > 0),
  daily_cap_paise  bigint NOT NULL CHECK (daily_cap_paise > 0),
  health_cleared   boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'deactivated')),
  pause_reason     text,
  term_until       timestamptz NOT NULL,
  last_active_at   timestamptz NOT NULL,   -- a decision or anything else done as an approver (logins count too)
  created_by       uuid NOT NULL REFERENCES persons(id),
  approved_by      uuid NOT NULL REFERENCES persons(id),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  CHECK (created_by <> approved_by),
  CHECK ((status = 'paused') = (pause_reason IS NOT NULL))
);

-- A deactivated approver stays deactivated.
CREATE FUNCTION approvers_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.status = 'deactivated'
     OR (NEW.person_id, NEW.created_by, NEW.approved_by, NEW.created_at) IS DISTINCT FROM (OLD.person_id, OLD.created_by, OLD.approved_by, OLD.created_at) THEN
    RAISE EXCEPTION 'an approver is changed, paused or deactivated, never removed; a deactivated approver stays so' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER approvers_guard BEFORE UPDATE OR DELETE ON approvers FOR EACH ROW EXECUTE FUNCTION approvers_guard();
CREATE TRIGGER approvers_no_truncate BEFORE TRUNCATE ON approvers FOR EACH STATEMENT EXECUTE FUNCTION approvers_guard();

CREATE TABLE approver_conflicts (
  id                 bigserial PRIMARY KEY,
  approver_person_id uuid NOT NULL REFERENCES persons(id),
  student_person_id  uuid NOT NULL REFERENCES persons(id),
  reason             text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  added_by           uuid NOT NULL REFERENCES persons(id),
  added_at           timestamptz NOT NULL,
  removed_by         uuid REFERENCES persons(id),
  removed_at         timestamptz,
  CHECK ((removed_by IS NULL) = (removed_at IS NULL))
);
CREATE UNIQUE INDEX approver_conflicts_one_live ON approver_conflicts (approver_person_id, student_person_id) WHERE removed_at IS NULL;

CREATE FUNCTION approver_conflicts_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
     OR (NEW.id, NEW.approver_person_id, NEW.student_person_id, NEW.reason, NEW.added_by, NEW.added_at)
        IS DISTINCT FROM (OLD.id, OLD.approver_person_id, OLD.student_person_id, OLD.reason, OLD.added_by, OLD.added_at) THEN
    RAISE EXCEPTION 'a conflict is kept as made; it is only removed, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER approver_conflicts_guard BEFORE UPDATE OR DELETE ON approver_conflicts FOR EACH ROW EXECUTE FUNCTION approver_conflicts_guard();
CREATE TRIGGER approver_conflicts_no_truncate BEFORE TRUNCATE ON approver_conflicts FOR EACH STATEMENT EXECUTE FUNCTION approver_conflicts_guard();

-- Who a claim waiting for a decision is assigned to (the assignment engine, #48, fills it). Pausing or deactivating an
-- approver clears it on their open claims, which go back to round-robin.
ALTER TABLE claims
  ADD COLUMN assigned_approver_id uuid REFERENCES persons(id),
  ADD COLUMN assigned_at          timestamptz,
  ADD CONSTRAINT claims_assigned CHECK ((assigned_approver_id IS NULL) = (assigned_at IS NULL));
CREATE INDEX claims_assigned_approver ON claims (assigned_approver_id) WHERE assigned_approver_id IS NOT NULL;
