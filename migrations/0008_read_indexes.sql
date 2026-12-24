-- "Has this app had this event?" names the event, the app and the status. With only
-- the event indexed, SQLite went by app and status instead, and read every delivery
-- the app had ever succeeded at. The new index also serves lookups by event alone.
CREATE INDEX deliveries_event_app ON deliveries (event_id, destination_id, status);
DROP INDEX deliveries_event;
-- A source's latest event, without reading all of its events.
CREATE INDEX events_source ON events (source_id, received_at);
