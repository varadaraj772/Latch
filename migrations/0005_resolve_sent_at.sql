-- When the all-clear message got through; the first message's time is already kept.
ALTER TABLE incidents ADD COLUMN resolve_sent_at INTEGER;
