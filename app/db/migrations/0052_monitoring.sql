-- Issue #80: monitoring. Server errors are counted here so a rise can be alerted on. Only what is needed to find the fault:
-- where (a route or job name, never a query string), the error's type and a fingerprint of its message. The message itself is
-- not kept: it may carry personal data. Rows older than 30 days are removed by housekeeping.
CREATE TABLE error_events (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  source      text NOT NULL CHECK (source IN ('request', 'render', 'action', 'job')),
  location    text NOT NULL CHECK (length(location) <= 200),
  error_type  text NOT NULL CHECK (length(error_type) <= 100),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{16}$')
);
CREATE INDEX error_events_at ON error_events (occurred_at);
