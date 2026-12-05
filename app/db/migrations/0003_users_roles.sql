-- Issue #18: roles. A person holds one or more roles. A student person can never
-- hold a staff role and a staff person can never be a student (plan section 1).
-- Staff roles may be combined (for example owner + sponsor during the pilot).
CREATE TYPE user_role AS ENUM ('student', 'approver', 'sponsor', 'admin', 'owner');

CREATE TABLE users (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id  uuid NOT NULL REFERENCES persons(id),
  role       user_role NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deactivated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (person_id, role)
);

CREATE FUNCTION users_student_staff_exclusive() RETURNS trigger AS $$
BEGIN
  IF NEW.role = 'student' AND EXISTS (
       SELECT 1 FROM users WHERE person_id = NEW.person_id AND role <> 'student') THEN
    RAISE EXCEPTION 'person % already holds a staff role and cannot be a student', NEW.person_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.role <> 'student' AND EXISTS (
       SELECT 1 FROM users WHERE person_id = NEW.person_id AND role = 'student') THEN
    RAISE EXCEPTION 'person % is a student and cannot hold a staff role', NEW.person_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_student_staff_exclusive
  BEFORE INSERT OR UPDATE OF role, person_id ON users
  FOR EACH ROW EXECUTE FUNCTION users_student_staff_exclusive();
