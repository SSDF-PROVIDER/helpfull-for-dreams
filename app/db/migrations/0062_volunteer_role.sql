-- Requirements v1.1, section 2 (2026-12-26): the VOLUNTEER role. A volunteer pays amounts that are already approved
-- and set aside, and records the proof of the transfer. They cannot decide claims, change amounts, confirm payments,
-- or open any claim's documents (so no medical attachment). Owners invite volunteers, like sponsors and admins.
-- Alone in its own migration: a new enum value can be used only after the transaction that adds it has committed.
ALTER TYPE user_role ADD VALUE 'volunteer';
