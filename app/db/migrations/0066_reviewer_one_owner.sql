-- One owner invites or removes a reviewer alone (decided 2026-12-27): a reviewer only advises on the claims a sponsor
-- gives them and never decides or pays. 'staff.create_reviewer' is no longer a two-person kind; every other staff
-- role still needs a second owner. Same lists as KINDS in src/lib/two-person.ts (a test compares them).
CREATE OR REPLACE FUNCTION two_person_approver_roles(kind text) RETURNS user_role[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN kind IN ('staff.create_sponsor', 'staff.create_admin', 'staff.create_volunteer', 'staff.deactivate', 'settings.global') THEN ARRAY['owner']::user_role[]
    WHEN kind = 'student.edit_name' THEN ARRAY['admin', 'sponsor']::user_role[]
    WHEN kind IN ('approver.create', 'approver.raise_limit', 'approver.deactivate', 'category.change', 'rules.change',
                  'limit.raise_daily_payment', 'writeoff', 'refund', 'reconciliation.signoff', 'payments.resume') THEN ARRAY['sponsor']::user_role[]
    ELSE ARRAY[]::user_role[]
  END
$$;

-- A reviewer invite still waiting for a second owner is not needed any more: the owner invites them again, alone.
UPDATE two_person_actions SET status = 'cancelled', cancelled_at = now() WHERE kind = 'staff.create_reviewer' AND status = 'pending';
