-- Issue #68: bulk payment batch export (plan v0 section 6, "optional bulk pay").
-- A sponsor selects several READY TO PAY claims; the app checks each one (pause, same-account hold, today's limit)
-- and exports a file in the bank's bulk-upload format. The sponsor uploads it in corporate net banking, where the
-- batch is approved (maker-checker). The money leaving shows up on the bank statement: each debit carries the item's
-- reference, and the statement import (#64) records the payment with the bank's UTR and confirms it at once.
-- While a claim is in an exported batch nobody can pay it by hand and the student cannot cancel it.
ALTER TABLE reference_counters DROP CONSTRAINT reference_counters_kind_check;
ALTER TABLE reference_counters ADD CONSTRAINT reference_counters_kind_check CHECK (kind IN ('claim', 'payment', 'donation', 'return', 'writeoff', 'refund', 'batch'));

CREATE TABLE payment_batches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref          text NOT NULL UNIQUE,                                 -- BAT-2026-0003
  format       text NOT NULL,                                        -- the bank file layout (payment-batches.ts)
  mode         text NOT NULL CHECK (mode IN ('neft', 'rtgs', 'imps')),
  from_account text NOT NULL CHECK (length(btrim(from_account)) BETWEEN 2 AND 60),
  created_by   uuid NOT NULL REFERENCES persons(id),
  created_at   timestamptz NOT NULL,
  file_sha256  text NOT NULL                                         -- what was handed out, for the record
);

CREATE TABLE payment_batch_items (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id                uuid NOT NULL REFERENCES payment_batches(id),
  claim_id                uuid NOT NULL REFERENCES claims(id),
  tranche_no              integer NOT NULL CHECK (tranche_no IN (1, 2)),
  amount_paise            bigint NOT NULL CHECK (amount_paise > 0),
  bank_account_version_id uuid NOT NULL REFERENCES bank_account_versions(id), -- the payee snapshot in the file
  payee_index             text NOT NULL,
  reference               text NOT NULL CHECK (reference ~ '^[A-Z0-9]{6,30}$'), -- in the file; comes back on the statement
  status                  text NOT NULL DEFAULT 'exported' CHECK (status IN ('exported', 'paid', 'cancelled')),
  payment_id              uuid REFERENCES payments(id),
  cancelled_by            uuid REFERENCES persons(id),
  cancelled_at            timestamptz,
  cancel_reason           text,
  CHECK ((status = 'paid') = (payment_id IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))
);
-- A claim part is in one open batch at a time; a reference is used once.
CREATE UNIQUE INDEX payment_batch_items_open ON payment_batch_items (claim_id, tranche_no) WHERE status = 'exported';
CREATE UNIQUE INDEX payment_batch_items_reference ON payment_batch_items (reference);
CREATE INDEX payment_batch_items_batch ON payment_batch_items (batch_id);

ALTER TABLE payments ADD COLUMN batch_id uuid REFERENCES payment_batches(id);

-- Never deleted; an item is paid or cancelled once, and what was in the file never changes.
CREATE FUNCTION payment_batches_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'payment batches are never changed or deleted (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payment_batches_guard BEFORE UPDATE OR DELETE ON payment_batches FOR EACH ROW EXECUTE FUNCTION payment_batches_guard();
CREATE TRIGGER payment_batches_no_truncate BEFORE TRUNCATE ON payment_batches FOR EACH STATEMENT EXECUTE FUNCTION payment_batches_guard();

CREATE FUNCTION payment_batch_items_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.status <> 'exported' OR NEW.batch_id <> OLD.batch_id OR NEW.claim_id <> OLD.claim_id OR NEW.tranche_no <> OLD.tranche_no
     OR NEW.amount_paise <> OLD.amount_paise OR NEW.bank_account_version_id <> OLD.bank_account_version_id OR NEW.payee_index <> OLD.payee_index
     OR NEW.reference <> OLD.reference THEN
    RAISE EXCEPTION 'a batch item is what was in the file; it is paid or cancelled once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payment_batch_items_guard BEFORE UPDATE OR DELETE ON payment_batch_items FOR EACH ROW EXECUTE FUNCTION payment_batch_items_guard();
CREATE TRIGGER payment_batch_items_no_truncate BEFORE TRUNCATE ON payment_batch_items FOR EACH STATEMENT EXECUTE FUNCTION payment_batch_items_guard();
