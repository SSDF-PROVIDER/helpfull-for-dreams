-- Issue #58: double-entry ledger and pool balance (plan section 6, S2 #9).
--
-- Each account is a "bucket" the fund's money sits in. Money moves between buckets; a movement is one
-- transaction whose entries sum to zero. Amounts are whole paise, signed: positive = debit, negative = credit.
--
--   sponsor_funds          credit  everything given to the fund (the source of all money)
--   donations_unconfirmed  debit   recorded donations not yet seen in the bank
--   trust_bank             debit   confirmed money in the trust bank account that is FREE: this is the pool
--   reserved               debit   confirmed money in the bank, set aside for approved claims
--   payments_unconfirmed   debit   paid by a sponsor, not yet confirmed by a second person or the statement
--   paid_to_students       debit   paid and confirmed
--   student_receivable     debit   money students owe back (unbilled advances, returns due)
--   bank_charges           debit   bank fees (fund expense)
--   write_off_expense      debit   money written off (fund expense)
--
-- The money really in the bank is trust_bank + reserved. Every debit bucket can never go below zero and
-- sponsor_funds never above zero: the database refuses it, so two approvals at once cannot overdraw the pool.
CREATE TABLE ledger_accounts (
  code   text PRIMARY KEY CHECK (code IN ('sponsor_funds', 'donations_unconfirmed', 'trust_bank', 'reserved', 'payments_unconfirmed',
                                         'paid_to_students', 'student_receivable', 'bank_charges', 'write_off_expense')),
  normal text NOT NULL CHECK (normal IN ('debit', 'credit')),
  -- Kept only by the entry trigger below; never typed in. ledger.ts can recompute it from the entries.
  balance_paise bigint NOT NULL DEFAULT 0,
  CONSTRAINT ledger_balance_sign CHECK ((normal = 'debit' AND balance_paise >= 0) OR (normal = 'credit' AND balance_paise <= 0))
);
INSERT INTO ledger_accounts (code, normal) VALUES
  ('sponsor_funds', 'credit'), ('donations_unconfirmed', 'debit'), ('trust_bank', 'debit'), ('reserved', 'debit'),
  ('payments_unconfirmed', 'debit'), ('paid_to_students', 'debit'), ('student_receivable', 'debit'),
  ('bank_charges', 'debit'), ('write_off_expense', 'debit');

CREATE TABLE ledger_transactions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,                 -- e.g. donation.record, donation.confirm, claim.reserve
  ref         text,                          -- the reference people see (TOP-2026-0042, PAY-...), when there is one
  source_type text,                          -- what it belongs to (donation, claim, payment...)
  source_id   text,
  memo        text,
  reverses    uuid REFERENCES ledger_transactions(id), -- a correction points at what it undoes; nothing is edited
  created_by  uuid REFERENCES persons(id),   -- null only for the system (statement matching, expiry jobs)
  created_at  timestamptz NOT NULL
);
CREATE INDEX ledger_transactions_source ON ledger_transactions (source_type, source_id);
CREATE UNIQUE INDEX ledger_transactions_reversed_once ON ledger_transactions (reverses) WHERE reverses IS NOT NULL;

CREATE TABLE ledger_entries (
  id             bigserial PRIMARY KEY,
  transaction_id uuid NOT NULL REFERENCES ledger_transactions(id),
  account        text NOT NULL REFERENCES ledger_accounts(code),
  amount_paise   bigint NOT NULL CHECK (amount_paise <> 0)
);
CREATE INDEX ledger_entries_tx ON ledger_entries (transaction_id);
CREATE INDEX ledger_entries_account ON ledger_entries (account);

-- Each entry updates its account's balance in the same statement. The row lock on the account serialises
-- concurrent movements, and the CHECK above refuses any that would take a bucket below zero.
CREATE FUNCTION ledger_apply_entry() RETURNS trigger AS $$
BEGIN
  UPDATE ledger_accounts SET balance_paise = balance_paise + NEW.amount_paise WHERE code = NEW.account;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER ledger_apply_entry AFTER INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION ledger_apply_entry();

-- Balances change only through entries (the trigger above runs one level deep).
CREATE FUNCTION ledger_accounts_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR pg_trigger_depth() < 2 OR NEW.code <> OLD.code OR NEW.normal <> OLD.normal THEN
    RAISE EXCEPTION 'ledger balances change only by posting entries' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER ledger_accounts_guard BEFORE UPDATE OR DELETE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION ledger_accounts_guard();
CREATE TRIGGER ledger_accounts_no_truncate BEFORE TRUNCATE ON ledger_accounts FOR EACH STATEMENT EXECUTE FUNCTION ledger_accounts_guard();

-- Write-once: a mistake is corrected by a new, reversing transaction.
CREATE FUNCTION ledger_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'the ledger is write-once; post a reversal instead' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER ledger_entries_write_once BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION ledger_write_once();
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries FOR EACH STATEMENT EXECUTE FUNCTION ledger_write_once();
CREATE TRIGGER ledger_transactions_write_once BEFORE UPDATE OR DELETE ON ledger_transactions FOR EACH ROW EXECUTE FUNCTION ledger_write_once();
CREATE TRIGGER ledger_transactions_no_truncate BEFORE TRUNCATE ON ledger_transactions FOR EACH STATEMENT EXECUTE FUNCTION ledger_write_once();

-- Every transaction sums to zero and has at least two entries, checked when the database transaction commits.
CREATE FUNCTION ledger_transaction_balanced() RETURNS trigger AS $$
DECLARE total bigint; n integer;
BEGIN
  SELECT COALESCE(sum(amount_paise), 0), count(*) INTO total, n FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF total <> 0 OR n < 2 THEN
    RAISE EXCEPTION 'ledger transaction % does not balance (sum %, % entries)', NEW.transaction_id, total, n USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER ledger_transaction_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_transaction_balanced();
