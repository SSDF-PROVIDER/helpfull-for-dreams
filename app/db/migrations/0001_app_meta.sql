-- Records which environment this database belongs to, so a staging config can
-- never start against a production database (plan section 15).
CREATE TABLE app_meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);
