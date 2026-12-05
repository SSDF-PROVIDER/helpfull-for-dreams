-- Issue #43: a course claim (paid in two parts). The student gives the course end date; on submit the claim stores the share paid
-- first (60% by default, 40% as an option, from the rules in force) and the day the proof of completion is due.
ALTER TABLE claim_details ADD COLUMN course_end_date date;

ALTER TABLE claims
  ADD COLUMN first_part_pct integer CHECK (first_part_pct BETWEEN 1 AND 99),
  ADD COLUMN proof_due_at   timestamptz,
  ADD CONSTRAINT claims_course_fields CHECK (
    (first_part_pct IS NULL) = (proof_due_at IS NULL) AND (claim_type = 'staged' OR first_part_pct IS NULL)
  );
