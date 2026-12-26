-- Requirements v1.1 (FR-06, FR-14), 2026-12-26.
-- 1. DEFERRED: an approver or sponsor may decide a claim later ("not now, look again on <date>"), with a reason the
--    student sees. On that date the claim goes back to WAITING FOR AN APPROVER by itself (the claim timer); the
--    student may cancel it meanwhile. A deferred claim holds no money. claim-status.ts carries the same moves.
-- 2. The money free in the pool is saved with every decision on a claim, so it shows what the decider saw.
ALTER TABLE claims DROP CONSTRAINT claims_status_check;
ALTER TABLE claims ADD CONSTRAINT claims_status_check CHECK (status IN ('draft', 'submitted', 'flagged', 'auto_approved', 'awaiting_approver', 'info_requested', 'rejected', 'appealed', 'partly_approved', 'awaiting_second_approval', 'approved', 'deferred', 'waiting_for_funds', 'ready_to_pay', 'paid_unconfirmed', 'paid', 'payment_returned', 'bill_overdue', 'bill_submitted', 'bill_verified', 'awaiting_completion_proof', 'proof_submitted', 'proof_overdue', 'settled', 'returned', 'adjusted', 'written_off', 'cancelled', 'expired'));

-- The status map is write-once: its guard is lifted for this one change, inside this migration's transaction (as in 0046).
ALTER TABLE claim_transitions DISABLE TRIGGER claim_transitions_fixed;
INSERT INTO claim_transitions (from_status, to_status) VALUES
  ('awaiting_approver', 'deferred'), ('deferred', 'awaiting_approver'), ('deferred', 'cancelled');
ALTER TABLE claim_transitions ENABLE TRIGGER claim_transitions_fixed;

-- Set on decisions only (approved, part approved, first of two approvals, rejected, deferred), never changed (write-once table).
ALTER TABLE claim_events ADD COLUMN pool_free_paise bigint;
