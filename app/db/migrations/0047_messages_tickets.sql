-- Issue #53: in-app messages and help tickets (plan v0 sections 11 and 14).
-- Approvers never see a student's mobile or email: they write to the student in the claim's message thread. A Help
-- button on every claim opens a ticket linked to it; sponsors handle tickets, with a 30-day response target (the
-- grievance officer's). "Not received" tickets (#63) use the same table. Messages are kept as written.

CREATE TABLE claim_messages (
  id                bigserial PRIMARY KEY,
  claim_id          uuid NOT NULL REFERENCES claims(id),
  author_person_id  uuid NOT NULL REFERENCES persons(id),
  author_role       text NOT NULL CHECK (author_role IN ('student', 'approver', 'sponsor')),
  body              text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at        timestamptz NOT NULL
);
CREATE INDEX claim_messages_claim ON claim_messages (claim_id, id);

CREATE SEQUENCE ticket_ref_seq;
CREATE TABLE tickets (
  id                 uuid PRIMARY KEY,
  ref                text NOT NULL UNIQUE,                      -- TK-000123, what people quote
  student_person_id  uuid NOT NULL REFERENCES persons(id),
  claim_id           uuid REFERENCES claims(id),               -- the claim it is about (Help on a claim), or none
  kind               text NOT NULL CHECK (kind IN ('help', 'not_received')),
  subject            text NOT NULL CHECK (length(btrim(subject)) BETWEEN 3 AND 200),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  created_at         timestamptz NOT NULL,
  respond_by         timestamptz NOT NULL,                     -- the 30-day grievance response target
  overdue_alerted_at timestamptz,
  closed_at          timestamptz,
  closed_by          uuid REFERENCES persons(id),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX tickets_student ON tickets (student_person_id, created_at DESC);
CREATE INDEX tickets_open ON tickets (respond_by) WHERE status <> 'closed';
CREATE INDEX tickets_claim ON tickets (claim_id) WHERE claim_id IS NOT NULL;

-- A ticket is never removed; who it is for, what it is about and when it was opened never change; a closed one stays closed.
CREATE FUNCTION tickets_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.status = 'closed'
     OR (NEW.id, NEW.ref, NEW.student_person_id, NEW.claim_id, NEW.kind, NEW.subject, NEW.created_at, NEW.respond_by)
        IS DISTINCT FROM (OLD.id, OLD.ref, OLD.student_person_id, OLD.claim_id, OLD.kind, OLD.subject, OLD.created_at, OLD.respond_by) THEN
    RAISE EXCEPTION 'a ticket is kept as opened; only its status moves, and a closed ticket stays closed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER tickets_guard BEFORE UPDATE OR DELETE ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_guard();

CREATE TABLE ticket_messages (
  id                bigserial PRIMARY KEY,
  ticket_id         uuid NOT NULL REFERENCES tickets(id),
  author_person_id  uuid NOT NULL REFERENCES persons(id),
  author_role       text NOT NULL CHECK (author_role IN ('student', 'sponsor', 'system')),
  body              text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at        timestamptz NOT NULL
);
CREATE INDEX ticket_messages_ticket ON ticket_messages (ticket_id, id);

-- Messages are written once: never edited or removed.
CREATE FUNCTION messages_write_once() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'a message is kept as written' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER claim_messages_write_once BEFORE UPDATE OR DELETE ON claim_messages FOR EACH ROW EXECUTE FUNCTION messages_write_once();
CREATE TRIGGER ticket_messages_write_once BEFORE UPDATE OR DELETE ON ticket_messages FOR EACH ROW EXECUTE FUNCTION messages_write_once();
CREATE TRIGGER claim_messages_no_truncate BEFORE TRUNCATE ON claim_messages FOR EACH STATEMENT EXECUTE FUNCTION messages_write_once();
CREATE TRIGGER ticket_messages_no_truncate BEFORE TRUNCATE ON ticket_messages FOR EACH STATEMENT EXECUTE FUNCTION messages_write_once();
CREATE TRIGGER tickets_no_truncate BEFORE TRUNCATE ON tickets FOR EACH STATEMENT EXECUTE FUNCTION messages_write_once();
