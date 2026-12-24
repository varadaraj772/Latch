-- All times are Unix milliseconds.
CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'shopify', 'github', 'generic')),
  ingest_token TEXT NOT NULL UNIQUE,
  secret_name TEXT,           -- name of a Worker secret, or
  secret TEXT,                -- the secret itself (sources added in the UI)
  config_json TEXT            -- generic sources: which headers to read
);

CREATE TABLE destinations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('http', 'simulator')),
  sim_mode TEXT NOT NULL DEFAULT 'ok' CHECK (sim_mode IN ('ok', 'fail', 'slow', 'hang')),
  signing_secret TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  retry_profile TEXT NOT NULL DEFAULT 'standard' CHECK (retry_profile IN ('standard', 'fast')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  failing_since INTEGER,
  probe_at INTEGER,           -- no request is sent before this time
  hung_day TEXT,              -- UTC date that hung_ms belongs to
  hung_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE routes (
  source_id TEXT NOT NULL REFERENCES sources(id),
  destination_id TEXT NOT NULL REFERENCES destinations(id),
  PRIMARY KEY (source_id, destination_id)
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  provider_event_id TEXT,
  type TEXT NOT NULL,
  headers_json TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  subject_kind TEXT CHECK (subject_kind IN ('customer', 'repository')),
  subject_id TEXT,
  subject_email TEXT,
  UNIQUE (source_id, provider_event_id)
);
CREATE INDEX events_received ON events (received_at);
CREATE INDEX events_subject_id ON events (subject_id);
CREATE INDEX events_subject_email ON events (subject_email);

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  destination_id TEXT NOT NULL REFERENCES destinations(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'succeeded', 'dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_expires_at INTEGER,
  dead_reason TEXT,
  replay_of TEXT,
  replay_batch_id TEXT,
  incident_id TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX deliveries_event ON deliveries (event_id);
CREATE INDEX deliveries_due ON deliveries (destination_id, status, next_attempt_at);
CREATE INDEX deliveries_status ON deliveries (status, next_attempt_at);

CREATE TABLE attempts (
  delivery_id TEXT NOT NULL REFERENCES deliveries(id),
  number INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  outcome TEXT,               -- succeeded | http_error | timeout | network_error | unknown
  http_status INTEGER,
  error TEXT,
  response_snippet TEXT,
  PRIMARY KEY (delivery_id, number)
);

CREATE TABLE ingest_rejections (
  source_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  minute INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (source_id, reason, minute)
);
