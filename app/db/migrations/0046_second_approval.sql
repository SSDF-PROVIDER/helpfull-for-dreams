-- Issue #50: second approval and the sponsor fall-back (plan v0 section 5).
-- The second-approval threshold is checked on the APPROVED amount. A part approval over it is confirmed by a second
-- person first, and only then goes to the student to accept: AWAITING 2ND APPROVAL -> PARTLY APPROVED. claim-status.ts
-- carries the same move. The status map is write-once, so its guard is lifted for this one change, inside this
-- migration's transaction (as in 0035).
ALTER TABLE claim_transitions DISABLE TRIGGER claim_transitions_fixed;
INSERT INTO claim_transitions (from_status, to_status) VALUES ('awaiting_second_approval', 'partly_approved');
ALTER TABLE claim_transitions ENABLE TRIGGER claim_transitions_fixed;
