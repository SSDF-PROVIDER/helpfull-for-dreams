-- Requirements v1.1, section 2 (2026-12-26): the REVIEWER role ("contributor / reviewer: restricted access to assigned
-- cases only"). A sponsor gives a reviewer a particular claim; the reviewer reads only that claim and writes advice
-- (approve, decline or not sure, with a note). They never decide, pay or see any other claim. Owners invite reviewers.
-- Alone in its own migration: a new enum value can be used only after the transaction that adds it has committed.
ALTER TYPE user_role ADD VALUE 'reviewer';
