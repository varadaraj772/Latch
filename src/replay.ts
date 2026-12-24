/** A replay is a new delivery linked to the original. History is never rewritten. */
export const REPLAY_LIMIT = 500;

/** `replay_of` always names the first delivery, however many times it is replayed. */
function insertReplays(
  db: D1Database,
  batchId: string,
  where: string,
  value: string,
  now: number,
) {
  return db
    .prepare(
      `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at,
                               replay_of, replay_batch_id)
       SELECT lower(hex(randomblob(16))), d.event_id, d.destination_id, 'pending', ?2, ?2,
              COALESCE(d.replay_of, d.id), ?1
       FROM deliveries d
       WHERE ${where} AND EXISTS (SELECT 1 FROM replay_batches WHERE id = ?1)
         AND EXISTS (SELECT 1 FROM destinations x WHERE x.id = d.destination_id AND x.removed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM deliveries p WHERE p.replay_of = COALESCE(d.replay_of, d.id)
                         AND p.status IN ('pending', 'in_flight'))
       ORDER BY d.created_at LIMIT ${REPLAY_LIMIT}
       RETURNING destination_id`,
    )
    .bind(batchId, now, value);
}

async function run(
  db: D1Database,
  key: string,
  scope: string,
  where: string,
  value: string,
  now: number,
) {
  const batchId = crypto.randomUUID();
  const [, inserted] = await db.batch<{ destination_id: string }>([
    // A repeated key inserts nothing, so the second statement creates nothing.
    db
      .prepare(
        "INSERT OR IGNORE INTO replay_batches (id, idempotency_key, scope, created_at) VALUES (?, ?, ?, ?)",
      )
      .bind(batchId, key, scope, now),
    insertReplays(db, batchId, where, value, now),
  ]);
  return {
    created: inserted!.results.length,
    destinationIds: [
      ...new Set(inserted!.results.map((row) => row.destination_id)),
    ],
  };
}

/** Every dead, unrecovered delivery in an incident, oldest first. */
export const replayIncident = (
  db: D1Database,
  incidentId: string,
  key: string,
  now = Date.now(),
) =>
  run(
    db,
    key,
    `incident:${incidentId}`,
    "d.incident_id = ?3 AND d.status = 'dead' AND d.recovered_at IS NULL",
    incidentId,
    now,
  );

/** One finished delivery, dead or already succeeded. */
export const replayDelivery = (
  db: D1Database,
  deliveryId: string,
  key: string,
  now = Date.now(),
) =>
  run(
    db,
    key,
    `delivery:${deliveryId}`,
    "d.id = ?3 AND d.status IN ('dead', 'succeeded')",
    deliveryId,
    now,
  );
