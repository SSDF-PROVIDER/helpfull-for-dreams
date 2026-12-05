-- Issue #65: returned payments (plan v0 section 6, S1 #6). The bank sends a payment back (closed account, wrong IFSC),
-- sometimes days later. The payment becomes RETURNED (the ledger is reversed, the claim's money stays set aside), the
-- claim goes to PAYMENT RETURNED, and once the student's new bank details are verified it is READY TO PAY again.
ALTER TABLE payments
  ADD COLUMN returned_on   date,                              -- the day the money came back, from the bank
  ADD COLUMN returned_at   timestamptz,                       -- when it was recorded here
  ADD COLUMN returned_by   uuid REFERENCES persons(id),       -- null when a bank-statement line recorded it (#64)
  ADD COLUMN return_reason text,
  ADD CONSTRAINT payments_return_recorded CHECK ((status = 'returned') = (returned_at IS NOT NULL AND returned_on IS NOT NULL AND return_reason IS NOT NULL));

-- A returned payment is final: it is never confirmed or changed afterwards (a new payment is recorded instead).
CREATE FUNCTION payments_returned_final() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'returned' THEN
    RAISE EXCEPTION 'a returned payment is final; record a new payment' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payments_returned_final BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION payments_returned_final();

-- The money can come back after the claim moved on: a reimbursement is SETTLED as soon as its payment is confirmed,
-- and a course's first part goes on to its completion proof. The status map is write-once, so its guard is lifted for
-- this one change, inside this migration's transaction.
ALTER TABLE claim_transitions DISABLE TRIGGER claim_transitions_fixed;
INSERT INTO claim_transitions (from_status, to_status) VALUES ('settled', 'payment_returned'), ('awaiting_completion_proof', 'payment_returned');
ALTER TABLE claim_transitions ENABLE TRIGGER claim_transitions_fixed;
