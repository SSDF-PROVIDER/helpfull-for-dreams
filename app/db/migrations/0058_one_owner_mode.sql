-- One-owner mode (requirements v1.1, 2026-12-26: the fund starts with one founder).
-- The two-person rule stays, with one exception: a person may give the second step themselves when NO OTHER person
-- holds a role that may give it. Roles are granted only once an invite is fully set up (staff-auth.ts), so the
-- exception ends by itself the moment a second sponsor (or owner) finishes setting up, and comes back only if every
-- other holder is suspended or deactivated. The app records each such step as done alone (audit "...alone").
-- The database keeps the check: every former "a different person" CHECK below becomes a trigger that allows the
-- same person only when sole_holder() says so.

CREATE FUNCTION sole_holder(p uuid, roles user_role[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM users WHERE person_id = p AND status = 'active' AND role = ANY (roles))
     AND NOT EXISTS (SELECT 1 FROM users WHERE person_id <> p AND status = 'active' AND role = ANY (roles))
$$;

-- Who may approve each two-person kind: the same lists as KINDS in src/lib/two-person.ts (a test compares them).
CREATE FUNCTION two_person_approver_roles(kind text) RETURNS user_role[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN kind IN ('staff.create_sponsor', 'staff.create_admin', 'staff.deactivate', 'settings.global') THEN ARRAY['owner']::user_role[]
    WHEN kind = 'student.edit_name' THEN ARRAY['admin', 'sponsor']::user_role[]
    WHEN kind IN ('approver.create', 'approver.raise_limit', 'approver.deactivate', 'category.change', 'rules.change',
                  'limit.raise_daily_payment', 'writeoff', 'refund', 'reconciliation.signoff', 'payments.resume') THEN ARRAY['sponsor']::user_role[]
    ELSE ARRAY[]::user_role[]
  END
$$;

-- Raises unless `second` is a different person from `first`, or is the only active holder of `roles`. Checked only
-- when the second step is being written (`changed`), so a step once rightly taken alone never blocks later updates.
CREATE FUNCTION assert_second_person(changed boolean, first uuid, second uuid, roles user_role[], what text) RETURNS void LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF changed AND second IS NOT NULL AND first IS NOT NULL AND second = first AND NOT sole_holder(second, roles) THEN
    RAISE EXCEPTION '% needs a second, different person', what USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- two_person_actions: only an approval may be by the asker, and only when nobody else may approve that kind.
ALTER TABLE two_person_actions DROP CONSTRAINT two_person_actions_check;
CREATE FUNCTION two_person_actions_second_person() RETURNS trigger AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.decided_by IS DISTINCT FROM OLD.decided_by)
     AND NEW.decided_by IS NOT NULL AND NEW.decided_by = NEW.initiated_by
     AND (NEW.status <> 'executed' OR NOT sole_holder(NEW.decided_by, two_person_approver_roles(NEW.kind))) THEN
    RAISE EXCEPTION 'a request needs a second, different person to decide it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER two_person_actions_second_person BEFORE INSERT OR UPDATE ON two_person_actions
  FOR EACH ROW EXECUTE FUNCTION two_person_actions_second_person();

-- The money and rules tables: all of these second steps are a sponsor's.
ALTER TABLE rule_sets DROP CONSTRAINT rule_sets_check;
ALTER TABLE category_versions DROP CONSTRAINT category_versions_check2;
ALTER TABLE donations DROP CONSTRAINT donations_check;
ALTER TABLE payments DROP CONSTRAINT payments_check;
ALTER TABLE payment_pauses DROP CONSTRAINT payment_pauses_check2;
ALTER TABLE student_returns DROP CONSTRAINT student_returns_check;
ALTER TABLE refunds DROP CONSTRAINT refunds_check;
ALTER TABLE write_offs DROP CONSTRAINT write_offs_check;
ALTER TABLE approvers DROP CONSTRAINT approvers_check;
-- donations_reversed also held "the reversal approver is not the reverser": keep the rest of it.
ALTER TABLE donations DROP CONSTRAINT donations_reversed;
ALTER TABLE donations ADD CONSTRAINT donations_reversed CHECK ((status = 'reversed') = (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reverse_reason IS NOT NULL)
  AND (status <> 'reversed' OR statement_line_id IS NULL));

CREATE FUNCTION second_person_sponsor() RETURNS trigger AS $$
DECLARE
  sponsor CONSTANT user_role[] := ARRAY['sponsor']::user_role[];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'rule_sets', 'category_versions', 'approvers' THEN PERFORM assert_second_person(TG_OP = 'INSERT' OR NEW.approved_by IS DISTINCT FROM OLD.approved_by, NEW.created_by, NEW.approved_by, sponsor, TG_TABLE_NAME);
    WHEN 'donations' THEN
      PERFORM assert_second_person(TG_OP = 'INSERT' OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by, NEW.recorded_by, NEW.confirmed_by, sponsor, 'confirming a donation');
      PERFORM assert_second_person(TG_OP = 'INSERT' OR NEW.reverse_approved_by IS DISTINCT FROM OLD.reverse_approved_by, NEW.reversed_by, NEW.reverse_approved_by, sponsor, 'reversing a donation');
    WHEN 'payments' THEN PERFORM assert_second_person(TG_OP = 'INSERT' OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by, NEW.paid_by, NEW.confirmed_by, sponsor, 'confirming a payment');
    WHEN 'payment_pauses' THEN PERFORM assert_second_person(TG_OP = 'INSERT' OR NEW.resume_approved_by IS DISTINCT FROM OLD.resume_approved_by, NEW.resumed_by, NEW.resume_approved_by, sponsor, 'resuming payments');
    WHEN 'student_returns' THEN PERFORM assert_second_person(TG_OP = 'INSERT' OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by, NEW.recorded_by, NEW.confirmed_by, sponsor, 'confirming a return');
    WHEN 'refunds', 'write_offs' THEN PERFORM assert_second_person(TG_OP = 'INSERT' OR NEW.approved_by IS DISTINCT FROM OLD.approved_by, NEW.requested_by, NEW.approved_by, sponsor, TG_TABLE_NAME);
  END CASE;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER rule_sets_second_person BEFORE INSERT OR UPDATE ON rule_sets FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER category_versions_second_person BEFORE INSERT ON category_versions FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER approvers_second_person BEFORE INSERT OR UPDATE ON approvers FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER donations_second_person BEFORE INSERT OR UPDATE ON donations FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER payments_second_person BEFORE INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER payment_pauses_second_person BEFORE INSERT OR UPDATE ON payment_pauses FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER student_returns_second_person BEFORE INSERT OR UPDATE ON student_returns FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER refunds_second_person BEFORE INSERT OR UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
CREATE TRIGGER write_offs_second_person BEFORE INSERT ON write_offs FOR EACH ROW EXECUTE FUNCTION second_person_sponsor();
