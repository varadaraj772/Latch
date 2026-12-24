-- Removed apps and sources keep their rows, so the history that names them stays.
ALTER TABLE destinations ADD COLUMN removed_at INTEGER;
ALTER TABLE sources ADD COLUMN removed_at INTEGER;
