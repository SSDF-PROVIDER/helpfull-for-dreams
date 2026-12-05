-- Issue #31: student lifecycle. Admin decisions on the pre-rollover graduation list, and markers so
-- yearly notices are sent once.
CREATE TABLE graduation_reviews (
  id                bigserial PRIMARY KEY,
  person_id         uuid NOT NULL REFERENCES persons(id),
  academic_year_end integer NOT NULL,            -- the academic year (named by the year it ends) the list was for
  decision          text NOT NULL CHECK (decision IN ('graduate', 'keep_active')),
  reason            text,
  extended_to       integer,                     -- keep_active: the student stays active through this academic year
  decided_by        uuid NOT NULL REFERENCES persons(id),
  decided_at        timestamptz NOT NULL,
  UNIQUE (person_id, academic_year_end),
  CHECK ((decision = 'keep_active' AND extended_to IS NOT NULL AND reason IS NOT NULL) OR (decision = 'graduate' AND extended_to IS NULL))
);

CREATE TABLE lifecycle_markers (
  key     text PRIMARY KEY,                      -- for example grad-warning-2027
  done_at timestamptz NOT NULL
);
