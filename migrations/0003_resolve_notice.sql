-- A short second message when an incident ends, sent only if the first one got through.
ALTER TABLE incidents ADD COLUMN resolve_state TEXT NOT NULL DEFAULT 'none'
  CHECK (resolve_state IN ('none', 'pending', 'sent', 'failed'));
ALTER TABLE incidents ADD COLUMN resolve_text TEXT;
ALTER TABLE incidents ADD COLUMN resolve_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE incidents ADD COLUMN resolve_next_at INTEGER;
ALTER TABLE incidents ADD COLUMN resolve_error TEXT;
