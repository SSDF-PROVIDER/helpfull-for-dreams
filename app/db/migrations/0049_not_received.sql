-- Issue #63: the student's "Not received" button opens a ticket of kind not_received that names the payment it is about
-- (with it the sponsors see the UTR, amount, date and the account it was sent to). Set when the ticket is opened, never changed.
ALTER TABLE tickets ADD COLUMN payment_id uuid REFERENCES payments(id);
ALTER TABLE tickets ADD CONSTRAINT tickets_payment_only_not_received CHECK (payment_id IS NULL OR kind = 'not_received');

CREATE FUNCTION tickets_payment_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id THEN
    RAISE EXCEPTION 'a ticket''s payment cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER tickets_payment_fixed BEFORE UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_payment_fixed();
