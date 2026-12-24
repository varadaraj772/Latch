-- Attempts made while probing a failing destination do not use up a delivery's retry limit.
ALTER TABLE deliveries ADD COLUMN probe_count INTEGER NOT NULL DEFAULT 0;
-- Set on a dead delivery once a replay of it succeeds.
ALTER TABLE deliveries ADD COLUMN recovered_at INTEGER;

-- These keep the per-wake queries from reading every waiting row.
CREATE INDEX deliveries_age ON deliveries (destination_id, status, created_at);
CREATE INDEX deliveries_unfiled ON deliveries (destination_id) WHERE incident_id IS NULL AND status <> 'succeeded';
CREATE INDEX deliveries_incident ON deliveries (incident_id, status);
CREATE INDEX deliveries_replay_of ON deliveries (replay_of) WHERE replay_of IS NOT NULL;

CREATE TABLE incidents (
  id TEXT PRIMARY KEY,
  destination_id TEXT NOT NULL REFERENCES destinations(id),
  opened_at INTEGER NOT NULL,
  resolved_at INTEGER,
  alert_state TEXT NOT NULL DEFAULT 'pending' CHECK (alert_state IN ('pending', 'sent', 'failed')),
  alert_text TEXT,
  alert_attempts INTEGER NOT NULL DEFAULT 0,
  alert_next_at INTEGER NOT NULL,
  alerted_at INTEGER,
  alert_error TEXT
);
CREATE UNIQUE INDEX incidents_one_open ON incidents (destination_id) WHERE resolved_at IS NULL;

CREATE TABLE replay_batches (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
