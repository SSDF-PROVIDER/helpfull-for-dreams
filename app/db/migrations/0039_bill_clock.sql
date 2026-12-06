-- Issue #71: the bill clock of an advance (plan v0 section 7, S6 #25).
-- When an advance's payment is confirmed (PAID, day 0) the student has until the end of day 14 [default], India time,
-- to upload the bill: bill_due_at is the start of the next Indian day. Reminders go on day 7 and day 12 (SMS on 12).
-- From bill_due_at new claims are blocked (not Emergency), checked live, and the claim moves to BILL OVERDUE.
-- If a reminder could not be delivered the clock stands still from bill_clock_paused_at; once a reminder gets through
-- again the deadline moves on by the time it stood still.
ALTER TABLE claims
  ADD COLUMN bill_clock_started_at timestamptz,   -- day 0; a payment made again after a return starts a new clock
  ADD COLUMN bill_due_at          timestamptz,
  ADD COLUMN bill_clock_paused_at timestamptz,
  ADD CONSTRAINT claims_bill_clock_advance CHECK (bill_due_at IS NULL OR claim_type = 'advance'),
  ADD CONSTRAINT claims_bill_clock_started CHECK ((bill_clock_started_at IS NULL) = (bill_due_at IS NULL)),
  ADD CONSTRAINT claims_bill_clock_paused CHECK (bill_clock_paused_at IS NULL OR bill_due_at IS NOT NULL);
CREATE INDEX claims_bill_clock ON claims (bill_due_at) WHERE bill_due_at IS NOT NULL;
