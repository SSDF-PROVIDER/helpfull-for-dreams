-- Signs that an ID card picture was edited or copied (decisions register 8f). They warn the sponsor at the bank check; they never block a sign-up.
ALTER TABLE fallback_applications ADD COLUMN card_flags text[] NOT NULL DEFAULT '{}'
  CHECK (card_flags <@ ARRAY['printed_roll', 'roll_batch', 'roll_course', 'editor', 'same_picture']);
-- The picture shrunk to 16 x 16 grey dots, to find nearly the same picture on another account. No face or text can be made out in it.
ALTER TABLE fallback_applications ADD COLUMN card_look bytea CHECK (octet_length(card_look) = 256);
