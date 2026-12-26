-- The client's Emergency Relief category also covers urgent travel and a sudden family crisis (decided 2026-12-25).
ALTER TABLE claim_details DROP CONSTRAINT claim_details_emergency_kind_check;
ALTER TABLE claim_details ADD CONSTRAINT claim_details_emergency_kind_check
  CHECK (emergency_kind IN ('medical', 'accident', 'death_in_family', 'disaster', 'urgent_travel', 'family_crisis'));
