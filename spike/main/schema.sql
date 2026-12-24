CREATE TABLE IF NOT EXISTS results (
  id TEXT PRIMARY KEY, run TEXT NOT NULL, kind TEXT NOT NULL, via TEXT NOT NULL,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  outcome TEXT, http_status INTEGER, detail TEXT
);
CREATE TABLE IF NOT EXISTS slow (run TEXT PRIMARY KEY);
