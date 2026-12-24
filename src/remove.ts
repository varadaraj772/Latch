/**
 * Removing an app or a source. Nothing that happened is deleted: the row is marked,
 * its routes go, and its secret is wiped. Seeded practice apps and sources stay.
 */

/** Only what was added in the app can be removed. */
const APP = "id = ?1 AND kind = 'http' AND removed_at IS NULL";
const SOURCE = "id = ?1 AND provider = 'generic' AND removed_at IS NULL";

/**
 * Stops sending to an app. What was waiting is marked not sent, with the reason, and
 * an open problem is closed without an all-clear. False if it cannot be removed.
 */
export async function removeApp(db: D1Database, id: string, now = Date.now()) {
  const gone = `EXISTS (SELECT 1 FROM destinations WHERE id = ?1 AND removed_at = ?2)`;
  const [removed] = await db.batch([
    db
      .prepare(
        `UPDATE destinations SET removed_at = ?2, signing_secret = '' WHERE ${APP} RETURNING id`,
      )
      .bind(id, now),
    db
      .prepare(`DELETE FROM routes WHERE destination_id = ?1 AND ${gone}`)
      .bind(id, now),
    db
      .prepare(
        `UPDATE attempts SET finished_at = ?2, outcome = 'unknown',
           error = 'The app was removed while this was being sent. It may have received it.'
         WHERE finished_at IS NULL AND ${gone}
           AND delivery_id IN (SELECT id FROM deliveries WHERE destination_id = ?1 AND status = 'in_flight')`,
      )
      .bind(id, now),
    db
      .prepare(
        `UPDATE deliveries SET status = 'dead', dead_reason = 'app_removed', completed_at = ?2,
           lease_token = NULL, lease_expires_at = NULL
         WHERE destination_id = ?1 AND status IN ('pending', 'in_flight') AND ${gone}`,
      )
      .bind(id, now),
    db
      .prepare(
        `UPDATE incidents SET resolved_at = ?2 WHERE destination_id = ?1 AND resolved_at IS NULL AND ${gone}`,
      )
      .bind(id, now),
  ]);
  return removed!.results.length > 0;
}

/**
 * Stops accepting from a source. Events already saved are still delivered: they were
 * accepted. False if it cannot be removed.
 */
export async function removeSource(
  db: D1Database,
  id: string,
  now = Date.now(),
) {
  const [removed] = await db.batch([
    db
      .prepare(
        `UPDATE sources SET removed_at = ?2, secret = NULL WHERE ${SOURCE} RETURNING id`,
      )
      .bind(id, now),
    db
      .prepare(
        `DELETE FROM routes WHERE source_id = ?1
           AND EXISTS (SELECT 1 FROM sources WHERE id = ?1 AND removed_at = ?2)`,
      )
      .bind(id, now),
  ]);
  return removed!.results.length > 0;
}
