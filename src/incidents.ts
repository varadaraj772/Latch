/**
 * One open incident per destination. Its messages are in notify.ts.
 * Everything here can be run again safely.
 */
import type { Env } from "./env";
import { sendNotices } from "./notify";
import { PROFILES } from "./retry";

interface State {
  id: string;
  name: string;
  retry_profile: "standard" | "fast";
  failing_since: number | null;
  open_id: string | null;
  new_dead: number;
}

/** A replay of a dead delivery is already represented by that dead delivery. */
const COUNTS_ON_ITS_OWN = `(replay_of IS NULL OR NOT EXISTS
  (SELECT 1 FROM deliveries r WHERE r.id = deliveries.replay_of AND r.status = 'dead'))`;

export async function reconcile(
  env: Env,
  destinationId: string | null,
  now = Date.now(),
) {
  const { results } = await env.DB.prepare(
    `SELECT x.id, x.name, x.retry_profile, x.failing_since,
       (SELECT id FROM incidents WHERE destination_id = x.id AND resolved_at IS NULL) AS open_id,
       EXISTS (SELECT 1 FROM deliveries WHERE destination_id = x.id AND incident_id IS NULL
               AND status = 'dead' AND status <> 'succeeded' AND recovered_at IS NULL AND ${COUNTS_ON_ITS_OWN}) AS new_dead
     FROM destinations x WHERE x.removed_at IS NULL AND (?1 IS NULL OR x.id = ?1)`,
  )
    .bind(destinationId)
    .all<State>();

  for (const destination of results) await reconcileOne(env, destination, now);
  await sendNotices(env, now);
}

async function reconcileOne(env: Env, destination: State, now: number) {
  const { incidentAfterMs } = PROFILES[destination.retry_profile];
  const failing = destination.failing_since !== null;
  const persistent =
    failing && destination.failing_since! <= now - incidentAfterMs;
  let incidentId = destination.open_id;

  if (!incidentId) {
    if (!persistent && !destination.new_dead) return;
    // The unique index makes a second, simultaneous open a no-op.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO incidents (id, destination_id, opened_at, alert_next_at) VALUES (?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), destination.id, now, now)
      .run();
    const open = await env.DB.prepare(
      "SELECT id FROM incidents WHERE destination_id = ? AND resolved_at IS NULL",
    )
      .bind(destination.id)
      .first<{ id: string }>();
    incidentId = open!.id;
  }

  // While the destination is failing everything undelivered is affected; otherwise only the dead.
  await env.DB.prepare(
    `UPDATE deliveries SET incident_id = ?1
     WHERE destination_id = ?2 AND incident_id IS NULL AND status <> 'succeeded'
       AND (status = 'dead' OR ?3) AND ${COUNTS_ON_ITS_OWN}`,
  )
    .bind(incidentId, destination.id, failing ? 1 : 0)
    .run();

  if (failing) return;
  await env.DB.prepare(
    `UPDATE incidents SET resolved_at = ?1, resolve_next_at = ?1,
       resolve_state = CASE WHEN alert_state = 'sent' THEN 'pending' ELSE 'none' END
     WHERE id = ?2 AND resolved_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM deliveries WHERE incident_id = ?2
       AND (status IN ('pending', 'in_flight') OR (status = 'dead' AND recovered_at IS NULL)))`,
  )
    .bind(now, incidentId)
    .run();
}
