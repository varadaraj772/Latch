-- One row, rewritten by every cron run. A long gap before a run means Latch may have been down.
CREATE TABLE heartbeat (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  at INTEGER NOT NULL
);

CREATE TABLE outages (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  -- Null until Stripe has answered for this window: "not checked".
  stripe_checked_at INTEGER,
  stripe_missing INTEGER,
  -- 1 when there were more events than were looked through.
  stripe_more INTEGER NOT NULL DEFAULT 0,
  alert_state TEXT NOT NULL DEFAULT 'pending',
  alert_attempts INTEGER NOT NULL DEFAULT 0,
  alert_next_at INTEGER NOT NULL,
  dismissed_at INTEGER
);
