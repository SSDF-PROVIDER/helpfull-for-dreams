-- Issue #53: the message thread on a claim between the student and the approver, and help tickets that sponsors answer.
-- Messages are written once and never edited or deleted. Their words are encrypted under the STUDENT's key (whoever wrote them), so
-- erasing a student's key erases what was said about their claim too.

CREATE TABLE tickets (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id          uuid NOT NULL REFERENCES claims(id),
  student_person_id uuid NOT NULL REFERENCES persons(id),
  kind              text NOT NULL CHECK (kind IN ('help', 'not_received')),
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  created_at        timestamptz NOT NULL,
  due_at            timestamptz NOT NULL,           -- when an answer is due (the response target in the rules at the time)
  first_answered_at timestamptz,
  closed_at         timestamptz,
  closed_by         uuid REFERENCES persons(id),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  CHECK ((closed_at IS NULL) = (closed_by IS NULL))
);
-- One open ticket of each kind on a claim: a student adds to it instead of opening another.
CREATE UNIQUE INDEX tickets_one_open_of_a_kind ON tickets (claim_id, kind) WHERE status <> 'closed';
CREATE INDEX tickets_waiting ON tickets (due_at) WHERE status <> 'closed';
CREATE INDEX tickets_student ON tickets (student_person_id, created_at DESC);
ALTER TABLE tickets ADD CONSTRAINT tickets_id_claim UNIQUE (id, claim_id); -- lets a message point at a ticket AND its claim together

CREATE TABLE messages (
  id             bigserial PRIMARY KEY,
  claim_id       uuid NOT NULL REFERENCES claims(id),
  ticket_id      uuid REFERENCES tickets(id),          -- null: the claim's own thread (student and approver)
  from_person_id uuid NOT NULL REFERENCES persons(id),
  from_role      text NOT NULL CHECK (from_role IN ('student', 'approver', 'sponsor')),
  body_enc       text NOT NULL,
  sent_at        timestamptz NOT NULL,
  FOREIGN KEY (ticket_id, claim_id) REFERENCES tickets (id, claim_id) -- a message in a ticket is on that ticket's claim (not checked when ticket_id is empty)
);
CREATE INDEX messages_thread ON messages (claim_id, ticket_id, id);

CREATE FUNCTION messages_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'messages are never edited or deleted' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER messages_write_once BEFORE UPDATE OR DELETE ON messages FOR EACH ROW EXECUTE FUNCTION messages_write_once();
CREATE TRIGGER messages_no_truncate BEFORE TRUNCATE ON messages FOR EACH STATEMENT EXECUTE FUNCTION messages_write_once();

-- A ticket's claim, student, kind and dates never change; it can only move open <-> answered and then be closed for good.
CREATE FUNCTION tickets_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'tickets are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.claim_id <> OLD.claim_id OR NEW.student_person_id <> OLD.student_person_id OR NEW.kind <> OLD.kind
     OR NEW.created_at <> OLD.created_at OR NEW.due_at <> OLD.due_at THEN
    RAISE EXCEPTION 'a ticket''s claim, student, kind and dates cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'a closed ticket cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.first_answered_at IS NOT NULL AND NEW.first_answered_at IS DISTINCT FROM OLD.first_answered_at THEN
    RAISE EXCEPTION 'the time of the first answer cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER tickets_guard BEFORE UPDATE OR DELETE ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_guard();
CREATE TRIGGER tickets_no_truncate BEFORE TRUNCATE ON tickets FOR EACH STATEMENT EXECUTE FUNCTION tickets_guard();
