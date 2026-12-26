-- Requirements v1.1, the rest (2026-12-26): what the course or need costs in all (FR-05), the institute's payment
-- dates and the fund's share of each (FR-07, FR-08), possible later support that is never set aside until a sponsor
-- approves it (FR-09), a private well-being request only owners read (section 7), and inviting volunteers.

-- 1. FR-05: the total cost, money from elsewhere (a scholarship, family, a loan) and what that money is. The amount
--    asked for can be at most the shortfall (checked by the app). For a course with institute dates the total is the
--    sum of the dates. Part of the draft, so it becomes a record when the claim is sent (claim_details_guard).
ALTER TABLE claim_details
  ADD COLUMN total_cost_paise    bigint CHECK (total_cost_paise > 0),
  ADD COLUMN other_funding_paise bigint CHECK (other_funding_paise >= 0),
  ADD COLUMN other_funding_note  text NOT NULL DEFAULT '' CHECK (length(other_funding_note) <= 200),
  -- FR-07: the institute's own schedule, [{ "dueOn": "YYYY-MM-DD", "amountPaise": n }], in date order. Empty: none.
  ADD COLUMN instalments         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(instalments) = 'array' AND jsonb_array_length(instalments) <= 12),
  ADD CONSTRAINT claim_details_funding_fits CHECK (other_funding_paise IS NULL OR total_cost_paise IS NULL OR other_funding_paise < total_cost_paise);

-- The institute moves a date: a sponsor records it with the reason. The schedule itself stays as the student sent it;
-- the newest change for a part is its date now. Write-once.
CREATE TABLE instalment_date_changes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id    uuid NOT NULL REFERENCES claims(id),
  part_no     integer NOT NULL CHECK (part_no BETWEEN 1 AND 12),
  due_on      date NOT NULL,
  reason      text NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  changed_by  uuid NOT NULL REFERENCES persons(id),
  changed_at  timestamptz NOT NULL
);
CREATE INDEX instalment_date_changes_claim ON instalment_date_changes (claim_id, part_no, changed_at);
CREATE FUNCTION instalment_date_changes_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a recorded date change is never changed or removed' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER instalment_date_changes_immutable BEFORE UPDATE OR DELETE ON instalment_date_changes FOR EACH ROW EXECUTE FUNCTION instalment_date_changes_immutable();
CREATE TRIGGER instalment_date_changes_no_truncate BEFORE TRUNCATE ON instalment_date_changes FOR EACH STATEMENT EXECUTE FUNCTION instalment_date_changes_immutable();

-- 2. A course paid on the institute's dates is paid in as many parts as it has dates (up to 12), not 2.
ALTER TABLE payments DROP CONSTRAINT payments_tranche_no_check;
ALTER TABLE payments ADD CONSTRAINT payments_tranche_no_check CHECK (tranche_no BETWEEN 1 AND 12);
ALTER TABLE payment_batch_items DROP CONSTRAINT payment_batch_items_tranche_no_check;
ALTER TABLE payment_batch_items ADD CONSTRAINT payment_batch_items_tranche_no_check CHECK (tranche_no BETWEEN 1 AND 12);
-- Once a part is confirmed the next one (already set aside) is ready to pay; the Pay list holds it until 7 days
-- before its date.
ALTER TABLE claim_transitions DISABLE TRIGGER claim_transitions_fixed;
INSERT INTO claim_transitions (from_status, to_status) VALUES ('paid', 'ready_to_pay');
ALTER TABLE claim_transitions ENABLE TRIGGER claim_transitions_fixed;

-- 3. FR-09: possible later support, for example "after the learning review, up to Rs 20,000 more". It is NOT money
--    set aside and NOT a promise until a sponsor approves it; even then the student sends a claim for it, which is
--    decided and set aside like any other. Never for a health category (no learning review for medical help).
CREATE TABLE later_support (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id        uuid NOT NULL REFERENCES claims(id),          -- the claim it was proposed on
  student_person_id uuid NOT NULL REFERENCES persons(id),
  category_id     uuid NOT NULL REFERENCES categories(id),       -- the student claims it in this category
  amount_paise    bigint NOT NULL CHECK (amount_paise > 0),
  condition       text NOT NULL CHECK (length(condition) BETWEEN 3 AND 500),
  proposed_by     uuid NOT NULL REFERENCES persons(id),
  proposed_at     timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'declined', 'withdrawn')),
  decided_by      uuid REFERENCES persons(id),
  decided_at      timestamptz,
  decision_note   text CHECK (length(decision_note) <= 500),
  CHECK ((status = 'proposed') = (decided_at IS NULL)),
  CHECK ((status = 'proposed') = (decided_by IS NULL))
);
CREATE INDEX later_support_student ON later_support (student_person_id);
CREATE INDEX later_support_claim ON later_support (claim_id);
-- Decided once: a proposed row may be decided, and nothing else ever changes.
CREATE FUNCTION later_support_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'later support is never deleted' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF OLD.status <> 'proposed' OR (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note']) <> (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note']) THEN
    RAISE EXCEPTION 'later support is decided once and then never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER later_support_guard BEFORE UPDATE OR DELETE ON later_support FOR EACH ROW EXECUTE FUNCTION later_support_guard();
CREATE FUNCTION records_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is a record and is never emptied', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER later_support_no_truncate BEFORE TRUNCATE ON later_support FOR EACH STATEMENT EXECUTE FUNCTION records_no_truncate();
-- The claim a student sends for approved later support (one live claim each; checked by the app under a row lock).
ALTER TABLE claims ADD COLUMN later_support_id uuid REFERENCES later_support(id);

-- 4. Section 7: a student asks privately for someone to talk to. Only the words they chose, encrypted under their own
--    key (erasing the student makes them unreadable). Owners read it; it never touches a claim or its decision.
CREATE TABLE wellbeing_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id       uuid NOT NULL REFERENCES persons(id),
  message_enc     text NOT NULL,
  contact_by      text NOT NULL CHECK (contact_by IN ('phone', 'email', 'either')),
  created_at      timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'contacted', 'closed')),
  handled_by      uuid REFERENCES persons(id),
  handled_at      timestamptz,
  CHECK ((status = 'open') = (handled_at IS NULL))
);
CREATE INDEX wellbeing_requests_open ON wellbeing_requests (created_at) WHERE status <> 'closed';
CREATE FUNCTION wellbeing_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'well-being requests are never deleted' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF NEW.id <> OLD.id OR NEW.person_id <> OLD.person_id OR NEW.message_enc <> OLD.message_enc OR NEW.contact_by <> OLD.contact_by OR NEW.created_at <> OLD.created_at
     OR OLD.status = 'closed' THEN
    RAISE EXCEPTION 'a well-being request only moves on (open, contacted, closed)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wellbeing_requests_guard BEFORE UPDATE OR DELETE ON wellbeing_requests FOR EACH ROW EXECUTE FUNCTION wellbeing_requests_guard();
CREATE TRIGGER wellbeing_requests_no_truncate BEFORE TRUNCATE ON wellbeing_requests FOR EACH STATEMENT EXECUTE FUNCTION records_no_truncate();

-- 5. Owners invite volunteers (and a second owner approves, unless there is only one owner: 0058).
CREATE OR REPLACE FUNCTION two_person_approver_roles(kind text) RETURNS user_role[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN kind IN ('staff.create_sponsor', 'staff.create_admin', 'staff.create_volunteer', 'staff.deactivate', 'settings.global') THEN ARRAY['owner']::user_role[]
    WHEN kind = 'student.edit_name' THEN ARRAY['admin', 'sponsor']::user_role[]
    WHEN kind IN ('approver.create', 'approver.raise_limit', 'approver.deactivate', 'category.change', 'rules.change',
                  'limit.raise_daily_payment', 'writeoff', 'refund', 'reconciliation.signoff', 'payments.resume') THEN ARRAY['sponsor']::user_role[]
    ELSE ARRAY[]::user_role[]
  END
$$;

-- A volunteer's payment is recorded on the claim's history as theirs.
ALTER TABLE claim_events DROP CONSTRAINT claim_events_actor_role_check;
ALTER TABLE claim_events ADD CONSTRAINT claim_events_actor_role_check CHECK (actor_role IN ('student', 'approver', 'sponsor', 'admin', 'volunteer', 'system'));
