-- Requirements v1.1 (FR-03, section 7), 2026-12-26: a category may take claims only between two dates (both optional,
-- India dates, inclusive). Outside them no new claim can be started or submitted; claims already made carry on.
-- An Emergency category is always open.
ALTER TABLE category_versions
  ADD COLUMN open_from  date,
  ADD COLUMN open_until date,
  ADD CONSTRAINT category_versions_window CHECK (open_from IS NULL OR open_until IS NULL OR open_from <= open_until),
  ADD CONSTRAINT category_versions_emergency_open CHECK (NOT emergency OR (open_from IS NULL AND open_until IS NULL));
