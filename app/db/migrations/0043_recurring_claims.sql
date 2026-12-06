-- Issue #75: recurring monthly claims (plan v0 section 3; hostel, mess, bus pass, internet).
-- After a first month's reimbursement is approved, the student turns on "repeat monthly", up to the end of the semester.
-- Each month the student confirms with that month's receipt: a new claim, linked here. The same amount is approved
-- automatically; a different amount goes through normal approval. It stops on any change of the student's status,
-- when the category is retired, at the end of the semester, or when the student turns it off.
CREATE TABLE recurring_claims (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_person_id    uuid NOT NULL REFERENCES persons(id),
  category_id          uuid NOT NULL REFERENCES categories(id),
  first_claim_id       uuid NOT NULL UNIQUE REFERENCES claims(id),
  amount_paise         bigint NOT NULL CHECK (amount_paise > 0),   -- what the first month was approved for
  until                timestamptz NOT NULL,                       -- the end of the semester it was turned on in
  last_confirmed_month text NOT NULL CHECK (last_confirmed_month ~ '^[0-9]{4}-[0-9]{2}$'), -- India time, YYYY-MM
  last_claim_id        uuid NOT NULL REFERENCES claims(id),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stopped')),
  stop_reason          text,
  started_at           timestamptz NOT NULL,
  stopped_at           timestamptz,
  CHECK ((status = 'stopped') = (stopped_at IS NOT NULL) AND (status = 'stopped') = (stop_reason IS NOT NULL))
);
CREATE UNIQUE INDEX recurring_claims_one_active ON recurring_claims (student_person_id, category_id) WHERE status = 'active';
CREATE INDEX recurring_claims_active ON recurring_claims (status) WHERE status = 'active';

-- A stopped repeat stays stopped; only the month confirmed and its claim move on while it is active.
CREATE FUNCTION recurring_claims_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.status = 'stopped'
     OR (NEW.id, NEW.student_person_id, NEW.category_id, NEW.first_claim_id, NEW.amount_paise, NEW.until, NEW.started_at)
        IS DISTINCT FROM (OLD.id, OLD.student_person_id, OLD.category_id, OLD.first_claim_id, OLD.amount_paise, OLD.until, OLD.started_at) THEN
    RAISE EXCEPTION 'a recurring claim only moves on month by month, and once stopped stays stopped' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER recurring_claims_guard BEFORE UPDATE OR DELETE ON recurring_claims FOR EACH ROW EXECUTE FUNCTION recurring_claims_guard();
CREATE TRIGGER recurring_claims_no_truncate BEFORE TRUNCATE ON recurring_claims FOR EACH STATEMENT EXECUTE FUNCTION recurring_claims_guard();

-- Each month's claim: which repeat and which month. One live claim per repeat and month.
ALTER TABLE claims
  ADD COLUMN recurring_claim_id uuid REFERENCES recurring_claims(id),
  ADD COLUMN recurring_month    text,
  ADD CONSTRAINT claims_recurring_month CHECK ((recurring_claim_id IS NULL) = (recurring_month IS NULL));
CREATE UNIQUE INDEX claims_one_per_recurring_month ON claims (recurring_claim_id, recurring_month)
  WHERE recurring_claim_id IS NOT NULL AND status NOT IN ('cancelled', 'expired');
