-- Issue #40: claims, their status map, timeline and timers (plan v0 sections 8 and 9).
-- The allowed moves are data (claim_transitions, the same list as src/lib/claim-status.ts; a test compares them),
-- and the database refuses any status change not on the list, whoever makes it.
CREATE TABLE claim_transitions (
  from_status text NOT NULL,
  to_status   text NOT NULL,
  PRIMARY KEY (from_status, to_status)
);
INSERT INTO claim_transitions (from_status, to_status) VALUES
  ('draft', 'submitted'), ('draft', 'cancelled'), ('draft', 'expired'), ('submitted', 'flagged'),
  ('submitted', 'auto_approved'), ('submitted', 'awaiting_approver'), ('submitted', 'cancelled'), ('flagged', 'awaiting_approver'),
  ('flagged', 'cancelled'), ('auto_approved', 'waiting_for_funds'), ('auto_approved', 'ready_to_pay'), ('auto_approved', 'cancelled'),
  ('awaiting_approver', 'info_requested'), ('awaiting_approver', 'rejected'), ('awaiting_approver', 'partly_approved'), ('awaiting_approver', 'approved'),
  ('awaiting_approver', 'awaiting_second_approval'), ('awaiting_approver', 'cancelled'), ('info_requested', 'awaiting_approver'), ('info_requested', 'cancelled'),
  ('info_requested', 'expired'), ('rejected', 'appealed'), ('appealed', 'rejected'), ('appealed', 'partly_approved'),
  ('appealed', 'approved'), ('appealed', 'awaiting_second_approval'), ('appealed', 'cancelled'), ('partly_approved', 'approved'),
  ('partly_approved', 'cancelled'), ('awaiting_second_approval', 'approved'), ('awaiting_second_approval', 'rejected'), ('awaiting_second_approval', 'cancelled'),
  ('approved', 'waiting_for_funds'), ('approved', 'ready_to_pay'), ('approved', 'cancelled'), ('waiting_for_funds', 'ready_to_pay'),
  ('waiting_for_funds', 'cancelled'), ('waiting_for_funds', 'expired'), ('ready_to_pay', 'paid_unconfirmed'), ('ready_to_pay', 'waiting_for_funds'),
  ('ready_to_pay', 'cancelled'), ('paid_unconfirmed', 'paid'), ('paid_unconfirmed', 'payment_returned'), ('paid', 'payment_returned'),
  ('paid', 'settled'), ('paid', 'bill_submitted'), ('paid', 'bill_overdue'), ('paid', 'awaiting_completion_proof'),
  ('payment_returned', 'ready_to_pay'), ('bill_overdue', 'bill_submitted'), ('bill_overdue', 'returned'), ('bill_overdue', 'adjusted'),
  ('bill_overdue', 'written_off'), ('bill_submitted', 'bill_verified'), ('bill_submitted', 'bill_overdue'), ('bill_verified', 'settled'),
  ('bill_verified', 'returned'), ('bill_verified', 'adjusted'), ('bill_verified', 'written_off'), ('awaiting_completion_proof', 'proof_submitted'),
  ('awaiting_completion_proof', 'proof_overdue'), ('proof_submitted', 'ready_to_pay'), ('proof_submitted', 'awaiting_completion_proof'), ('proof_submitted', 'proof_overdue'),
  ('proof_overdue', 'proof_submitted'), ('proof_overdue', 'returned'), ('proof_overdue', 'adjusted'), ('proof_overdue', 'written_off');

CREATE TABLE claims (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref                   text NOT NULL UNIQUE,                              -- SSDF-2026-000123
  student_person_id     uuid NOT NULL REFERENCES students(person_id),
  category_version_id   uuid NOT NULL REFERENCES category_versions(id),     -- the version it was made under
  claim_type            text NOT NULL CHECK (claim_type IN ('reimbursement', 'advance', 'staged')),
  amount_requested_paise bigint CHECK (amount_requested_paise > 0),
  amount_approved_paise bigint CHECK (amount_approved_paise > 0),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'flagged', 'auto_approved', 'awaiting_approver', 'info_requested', 'rejected', 'appealed', 'partly_approved', 'awaiting_second_approval', 'approved', 'waiting_for_funds', 'ready_to_pay', 'paid_unconfirmed', 'paid', 'payment_returned', 'bill_overdue', 'bill_submitted', 'bill_verified', 'awaiting_completion_proof', 'proof_submitted', 'proof_overdue', 'settled', 'returned', 'adjusted', 'written_off', 'cancelled', 'expired')),
  rule_version          integer NOT NULL REFERENCES rule_sets(version),     -- re-stamped at submit; judges the claim
  academic_year_end     integer,                                            -- the academic year it was submitted in
  created_at            timestamptz NOT NULL,
  submitted_at          timestamptz,
  status_changed_at     timestamptz NOT NULL,
  -- The running clock, if the status has one: when it passes, the timer job moves the claim to timer_to.
  timer_due_at          timestamptz,
  timer_to              text,
  CHECK ((timer_due_at IS NULL) = (timer_to IS NULL)),
  CHECK (submitted_at IS NULL OR amount_requested_paise IS NOT NULL),   -- a draft may be saved without one
  CHECK ((submitted_at IS NULL) = (academic_year_end IS NULL))
);
CREATE INDEX claims_student ON claims (student_person_id, created_at DESC);
CREATE INDEX claims_status ON claims (status);
CREATE INDEX claims_timer_due ON claims (timer_due_at) WHERE timer_due_at IS NOT NULL;

CREATE FUNCTION claims_status_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'a claim starts as a draft, not %', NEW.status USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF NEW.status <> OLD.status AND NOT EXISTS (SELECT 1 FROM claim_transitions WHERE from_status = OLD.status AND to_status = NEW.status) THEN
    RAISE EXCEPTION 'claim status cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claims_status_guard BEFORE INSERT OR UPDATE ON claims FOR EACH ROW EXECUTE FUNCTION claims_status_guard();
CREATE FUNCTION claims_no_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'claims are never deleted; cancel or expire them' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claims_no_delete BEFORE DELETE ON claims FOR EACH ROW EXECUTE FUNCTION claims_no_delete();
CREATE TRIGGER claims_no_truncate BEFORE TRUNCATE ON claims FOR EACH STATEMENT EXECUTE FUNCTION claims_no_delete();

-- The timeline: every status change (and later, assignments, messages, uploads, payments). Write-once.
CREATE TABLE claim_events (
  id              bigserial PRIMARY KEY,
  claim_id        uuid NOT NULL REFERENCES claims(id),
  kind            text NOT NULL DEFAULT 'status',
  from_status     text,
  to_status       text,
  actor_person_id uuid REFERENCES persons(id),
  actor_role      text NOT NULL CHECK (actor_role IN ('student', 'approver', 'sponsor', 'admin', 'system')),
  reason          text,
  occurred_at     timestamptz NOT NULL,
  CHECK ((actor_role = 'system') = (actor_person_id IS NULL)),
  CHECK (kind <> 'status' OR to_status IS NOT NULL)
);
CREATE INDEX claim_events_claim ON claim_events (claim_id, id);

CREATE FUNCTION claim_events_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'the claim timeline is write-once' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claim_events_write_once BEFORE UPDATE OR DELETE ON claim_events FOR EACH ROW EXECUTE FUNCTION claim_events_write_once();
CREATE TRIGGER claim_events_no_truncate BEFORE TRUNCATE ON claim_events FOR EACH STATEMENT EXECUTE FUNCTION claim_events_write_once();
CREATE TRIGGER claim_transitions_fixed BEFORE INSERT OR UPDATE OR DELETE ON claim_transitions FOR EACH ROW EXECUTE FUNCTION claim_events_write_once();
CREATE TRIGGER claim_transitions_no_truncate BEFORE TRUNCATE ON claim_transitions FOR EACH STATEMENT EXECUTE FUNCTION claim_events_write_once();
