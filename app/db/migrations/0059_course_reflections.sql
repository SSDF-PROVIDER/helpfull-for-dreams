-- Requirements v1.1, section 6 (decided 2026-12-26: "both"): for a course's second part the student may send a
-- completion certificate, a written learning reflection, or both. The reflection's answers are personal: they are
-- stored encrypted with the student's own key, so erasing the student's data makes them unreadable too.
CREATE TABLE course_reflections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id      uuid NOT NULL REFERENCES claims(id),
  student_person_id uuid NOT NULL REFERENCES persons(id),
  answers_enc   text NOT NULL,              -- JSON of the answers, encrypted (src/lib/course-proof.ts)
  submitted_at  timestamptz NOT NULL
);
CREATE INDEX course_reflections_claim ON course_reflections (claim_id, submitted_at DESC);

CREATE FUNCTION course_reflections_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'a learning reflection is a record and is never changed or deleted (% blocked)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER course_reflections_immutable BEFORE UPDATE OR DELETE ON course_reflections FOR EACH ROW EXECUTE FUNCTION course_reflections_immutable();
CREATE TRIGGER course_reflections_no_truncate BEFORE TRUNCATE ON course_reflections FOR EACH STATEMENT EXECUTE FUNCTION course_reflections_immutable();
