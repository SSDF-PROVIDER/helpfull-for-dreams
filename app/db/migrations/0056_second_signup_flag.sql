-- A second sign-up tried for a student ID that already has an account (the ID read from the card's barcode): possible fraud,
-- so the account holder is flagged and every later claim of theirs is checked by a person.
ALTER TABLE student_flags DROP CONSTRAINT student_flags_reason_check;
ALTER TABLE student_flags ADD CONSTRAINT student_flags_reason_check CHECK (reason IN ('write_off', 'failed_post_check', 'second_signup'));
