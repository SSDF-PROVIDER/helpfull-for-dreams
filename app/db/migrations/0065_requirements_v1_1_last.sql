-- Requirements v1.1, the last part (2026-12-26): quotations (FR-04), review cycles for a category (section 7),
-- exceptional decisions with their rationale (FR-14, section 5), reviewers who advise on the claims given to them
-- (section 2), and confidential incident handling kept apart from decisions (FR-15, section 7).

-- One write-once guard for the new record tables (the name of the table is in the message).
CREATE FUNCTION records_write_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is a record: a row is never changed or removed', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;

-- 1. FR-04: a quotation (the price before buying), for an advance or a course paid before the bill exists.
ALTER TABLE documents DROP CONSTRAINT documents_kind_check;
ALTER TABLE documents ADD CONSTRAINT documents_kind_check CHECK (kind IN ('claim_proof', 'bill', 'completion_proof', 'bank_proof', 'payment_proof', 'quotation'));

-- 2. Per category (a new version, like every category change): advances and courses need a quotation before they are
--    sent; and an optional review cycle. Routine claims of a category with a cycle wait and go to the approvers together
--    on its review day (weekly or fortnightly on a weekday, 1 = Monday; or monthly on a day 1 to 28). An Emergency
--    category never has one: an emergency is never held.
ALTER TABLE category_versions
  ADD COLUMN quotation_required boolean NOT NULL DEFAULT false,
  ADD COLUMN review_cycle text CHECK (review_cycle IN ('weekly', 'fortnightly', 'monthly')),
  ADD COLUMN review_day smallint,
  ADD CONSTRAINT category_versions_review_day CHECK (
    (review_cycle IS NULL AND review_day IS NULL)
    OR (review_cycle IN ('weekly', 'fortnightly') AND review_day BETWEEN 1 AND 7)
    OR (review_cycle = 'monthly' AND review_day BETWEEN 1 AND 28)),
  ADD CONSTRAINT category_versions_emergency_not_held CHECK (NOT (emergency AND review_cycle IS NOT NULL));

-- 3. FR-14: a decision outside the usual rules (the claim was flagged, more than the allowance left, the whole cost),
--    or one the decider marks so, keeps the reasons and the decider's rationale. Write-once.
CREATE TABLE exceptional_decisions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id    uuid NOT NULL REFERENCES claims(id),
  to_status   text NOT NULL,
  amount_paise bigint,
  reasons     text[] NOT NULL CHECK (cardinality(reasons) >= 1 AND reasons <@ ARRAY['flagged', 'over_allowance', 'full_cost', 'marked']::text[]),
  rationale   text NOT NULL CHECK (length(btrim(rationale)) BETWEEN 10 AND 1000),
  decided_by  uuid NOT NULL REFERENCES persons(id),
  decided_as  text NOT NULL CHECK (decided_as IN ('approver', 'sponsor')),
  decided_at  timestamptz NOT NULL
);
CREATE INDEX exceptional_decisions_claim ON exceptional_decisions (claim_id, decided_at);
CREATE INDEX exceptional_decisions_time ON exceptional_decisions (decided_at);
CREATE TRIGGER exceptional_decisions_write_once BEFORE UPDATE OR DELETE ON exceptional_decisions FOR EACH ROW EXECUTE FUNCTION records_write_once();
CREATE TRIGGER exceptional_decisions_no_truncate BEFORE TRUNCATE ON exceptional_decisions FOR EACH STATEMENT EXECUTE FUNCTION records_no_truncate();

-- 4. Section 2: a sponsor asks a reviewer to advise on one claim. The reviewer answers once; the sponsor may withdraw an
--    unanswered ask. Nothing else ever changes, and a row is never removed.
CREATE TABLE claim_reviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id            uuid NOT NULL REFERENCES claims(id),
  reviewer_person_id  uuid NOT NULL REFERENCES persons(id),
  asked_by            uuid NOT NULL REFERENCES persons(id),
  question            text NOT NULL CHECK (length(btrim(question)) BETWEEN 3 AND 500),
  asked_at            timestamptz NOT NULL,
  advice              text CHECK (advice IN ('approve', 'decline', 'unsure')),
  advice_note         text CHECK (length(btrim(advice_note)) BETWEEN 3 AND 1000),
  advised_at          timestamptz,
  withdrawn_by        uuid REFERENCES persons(id),
  withdrawn_at        timestamptz,
  CHECK ((advice IS NULL) = (advised_at IS NULL) AND (advice IS NULL) = (advice_note IS NULL)),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL)),
  CHECK (NOT (advised_at IS NOT NULL AND withdrawn_at IS NOT NULL)),
  CHECK (reviewer_person_id <> asked_by)
);
-- One open ask per reviewer and claim.
CREATE UNIQUE INDEX claim_reviews_one_open ON claim_reviews (claim_id, reviewer_person_id) WHERE advised_at IS NULL AND withdrawn_at IS NULL;
CREATE INDEX claim_reviews_reviewer ON claim_reviews (reviewer_person_id, asked_at);
CREATE FUNCTION claim_reviews_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'a review request is never removed' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF NEW.id <> OLD.id OR NEW.claim_id <> OLD.claim_id OR NEW.reviewer_person_id <> OLD.reviewer_person_id OR NEW.asked_by <> OLD.asked_by
     OR NEW.question <> OLD.question OR NEW.asked_at <> OLD.asked_at OR OLD.advised_at IS NOT NULL OR OLD.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'a review request is answered or withdrawn once, and then never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_reviews_guard BEFORE UPDATE OR DELETE ON claim_reviews FOR EACH ROW EXECUTE FUNCTION claim_reviews_guard();
CREATE TRIGGER claim_reviews_no_truncate BEFORE TRUNCATE ON claim_reviews FOR EACH STATEMENT EXECUTE FUNCTION records_no_truncate();

-- 5. FR-15: an incident (a threat, harassment, a safety or privacy problem), reported by a student or a staff member and
--    handled by the owners only. Apart from claims: no claim is linked, and no decision reads it. The report and every
--    note are encrypted under the reporter's own key (erasing the reporter makes them unreadable).
CREATE TABLE incidents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_person_id  uuid NOT NULL REFERENCES persons(id),
  reporter_role       text NOT NULL CHECK (reporter_role IN ('student', 'staff')),
  kind                text NOT NULL CHECK (kind IN ('threat', 'harassment', 'safety', 'privacy', 'other')),
  report_enc          text NOT NULL,
  created_at          timestamptz NOT NULL,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'closed')),
  status_changed_at   timestamptz,
  CHECK ((status = 'open') = (status_changed_at IS NULL))
);
CREATE INDEX incidents_open ON incidents (created_at) WHERE status <> 'closed';
CREATE INDEX incidents_reporter ON incidents (reporter_person_id, created_at);
CREATE FUNCTION incidents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'an incident is never removed' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF NEW.id <> OLD.id OR NEW.reporter_person_id <> OLD.reporter_person_id OR NEW.reporter_role <> OLD.reporter_role OR NEW.kind <> OLD.kind
     OR NEW.report_enc <> OLD.report_enc OR NEW.created_at <> OLD.created_at OR OLD.status = 'closed' OR NEW.status = 'open' THEN
    RAISE EXCEPTION 'an incident only moves on (open, in progress, closed)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER incidents_guard BEFORE UPDATE OR DELETE ON incidents FOR EACH ROW EXECUTE FUNCTION incidents_guard();
CREATE TRIGGER incidents_no_truncate BEFORE TRUNCATE ON incidents FOR EACH STATEMENT EXECUTE FUNCTION records_no_truncate();

-- What an owner did about it, in order. Write-once.
CREATE TABLE incident_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id  uuid NOT NULL REFERENCES incidents(id),
  written_by   uuid NOT NULL REFERENCES persons(id),
  note_enc     text NOT NULL,
  status_to    text CHECK (status_to IN ('in_progress', 'closed')),
  written_at   timestamptz NOT NULL
);
CREATE INDEX incident_notes_incident ON incident_notes (incident_id, written_at);
CREATE TRIGGER incident_notes_write_once BEFORE UPDATE OR DELETE ON incident_notes FOR EACH ROW EXECUTE FUNCTION records_write_once();
CREATE TRIGGER incident_notes_no_truncate BEFORE TRUNCATE ON incident_notes FOR EACH STATEMENT EXECUTE FUNCTION records_no_truncate();

-- 6. Owners invite reviewers (and a second owner approves, unless there is only one owner: 0058).
CREATE OR REPLACE FUNCTION two_person_approver_roles(kind text) RETURNS user_role[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN kind IN ('staff.create_sponsor', 'staff.create_admin', 'staff.create_volunteer', 'staff.create_reviewer', 'staff.deactivate', 'settings.global') THEN ARRAY['owner']::user_role[]
    WHEN kind = 'student.edit_name' THEN ARRAY['admin', 'sponsor']::user_role[]
    WHEN kind IN ('approver.create', 'approver.raise_limit', 'approver.deactivate', 'category.change', 'rules.change',
                  'limit.raise_daily_payment', 'writeoff', 'refund', 'reconciliation.signoff', 'payments.resume') THEN ARRAY['sponsor']::user_role[]
    ELSE ARRAY[]::user_role[]
  END
$$;
