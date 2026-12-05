-- Issue #59: donations. A sponsor records a donation the trust bank account received; it counts in the pool
-- only after a DIFFERENT person, or a matching bank-statement line, confirms it. Donor details (name, PAN,
-- email, address) live in the personal-data store under the donor's own person id, never here.
CREATE TABLE donations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref               text NOT NULL UNIQUE,                      -- TOP-2026-0042, also the receipt number
  donor_person_id   uuid NOT NULL REFERENCES persons(id),
  amount_paise      bigint NOT NULL CHECK (amount_paise > 0),
  -- All donations, large or small, are paid into the trust bank account; there is no cash mode.
  mode              text NOT NULL CHECK (mode IN ('neft', 'rtgs', 'imps', 'upi', 'cheque')),
  bank_reference    text NOT NULL CHECK (bank_reference = upper(btrim(bank_reference)) AND bank_reference <> ''),
  received_on       date NOT NULL,
  status            text NOT NULL DEFAULT 'unconfirmed' CHECK (status IN ('unconfirmed', 'confirmed', 'cancelled')),
  recorded_by       uuid NOT NULL REFERENCES persons(id),
  recorded_at       timestamptz NOT NULL,
  confirmed_via     text CHECK (confirmed_via IN ('person', 'statement')),
  confirmed_by      uuid REFERENCES persons(id),
  confirmed_at      timestamptz,
  statement_line_id text,                                      -- set when the bank statement confirmed it (#64)
  cancelled_by      uuid REFERENCES persons(id),
  cancelled_at      timestamptz,
  cancel_reason     text,
  -- The person who confirms is never the person who recorded it.
  CHECK (confirmed_by IS NULL OR confirmed_by <> recorded_by),
  CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL)),
  CHECK (status <> 'confirmed' OR (confirmed_via = 'person' AND confirmed_by IS NOT NULL) OR (confirmed_via = 'statement' AND statement_line_id IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))
);
-- The same bank reference cannot be recorded twice (a cancelled typo frees it).
CREATE UNIQUE INDEX donations_bank_reference ON donations (bank_reference) WHERE status <> 'cancelled';
CREATE INDEX donations_status ON donations (status, recorded_at);

-- Donations are never deleted (a mistake is cancelled, which reverses its ledger entry). What was received, from whom
-- and how never changes after recording; only its confirmation or cancellation is written later.
CREATE FUNCTION donations_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'donations are never deleted (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.ref <> OLD.ref OR NEW.donor_person_id <> OLD.donor_person_id OR NEW.amount_paise <> OLD.amount_paise OR NEW.mode <> OLD.mode
     OR NEW.bank_reference <> OLD.bank_reference OR NEW.received_on <> OLD.received_on OR NEW.recorded_by <> OLD.recorded_by OR NEW.recorded_at <> OLD.recorded_at THEN
    RAISE EXCEPTION 'a recorded donation cannot be changed; cancel it and record it again' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER donations_guard BEFORE UPDATE OR DELETE ON donations FOR EACH ROW EXECUTE FUNCTION donations_guard();
CREATE TRIGGER donations_no_truncate BEFORE TRUNCATE ON donations FOR EACH STATEMENT EXECUTE FUNCTION donations_guard();
