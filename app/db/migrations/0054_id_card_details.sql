-- Sign-up accepts every card with the college's pattern (decisions register 8g). Typed details that are not on it are noted for the sponsor.
ALTER TABLE fallback_applications DROP CONSTRAINT fallback_applications_card_flags_check;
ALTER TABLE fallback_applications ADD CONSTRAINT fallback_applications_card_flags_check
  CHECK (card_flags <@ ARRAY['typed_id', 'typed_name', 'typed_year', 'printed_roll', 'roll_batch', 'roll_course', 'editor', 'same_picture']);
