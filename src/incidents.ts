/**
 * One open incident per destination, and one alert per incident (sent at least once).
 * Everything here can be run again safely.
 */
import type { Env } from "./env";
import { PROFILES } from "./retry";

const ALERT_TRIES = 5;
const ALERT_TIMEOUT_MS = 5_000;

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

export async function reconcile(env: Env, destinationId: string | null, now = Date.now()) {
  const { results } = await env.DB.prepare(
    `SELECT x.id, x.name, x.retry_profile, x.failing_since,
       (SELECT id FROM incidents WHERE destination_id = x.id AND resolved_at IS NULL) AS open_id,
       EXISTS (SELECT 1 FROM deliveries WHERE destination_id = x.id AND incident_id IS NULL
               AND status = 'dead' AND status <> 'succeeded' AND recovered_at IS NULL AND ${COUNTS_ON_ITS_OWN}) AS new_dead
     FROM destinations x WHERE ?1 IS NULL OR x.id = ?1`,
  )
    .bind(destinationId)
    .all<State>();

  for (const destination of results) await reconcileOne(env, destination, now);
  await sendAlerts(env, now);
}

async function reconcileOne(env: Env, destination: State, now: number) {
  const { incidentAfterMs } = PROFILES[destination.retry_profile];
  const failing = destination.failing_since !== null;
  const persistent = failing && destination.failing_since! <= now - incidentAfterMs;
  let incidentId = destination.open_id;

  if (!incidentId) {
    if (!persistent && !destination.new_dead) return;
    // The unique index makes a second, simultaneous open a no-op.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO incidents (id, destination_id, opened_at, alert_next_at) VALUES (?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), destination.id, now, now)
      .run();
    const open = await env.DB.prepare("SELECT id FROM incidents WHERE destination_id = ? AND resolved_at IS NULL")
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
    `UPDATE incidents SET resolved_at = ?1 WHERE id = ?2 AND resolved_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM deliveries WHERE incident_id = ?2
       AND (status IN ('pending', 'in_flight') OR (status = 'dead' AND recovered_at IS NULL)))`,
  )
    .bind(now, incidentId)
    .run();
}

interface Alert {
  id: string;
  name: string;
  opened_at: number;
  alert_attempts: number;
  affected: number;
}

async function sendAlerts(env: Env, now: number) {
  const { results } = await env.DB.prepare(
    `SELECT i.id, x.name, i.opened_at, i.alert_attempts,
       (SELECT COUNT(*) FROM deliveries WHERE incident_id = i.id AND replay_of IS NULL) AS affected
     FROM incidents i JOIN destinations x ON x.id = i.destination_id
     WHERE i.alert_state = 'pending' AND i.alert_next_at <= ?`,
  )
    .bind(now)
    .all<Alert>();

  for (const alert of results) {
    // Claim before sending, so two workers cannot both send.
    const claimed = await env.DB.prepare(
      `UPDATE incidents SET alert_attempts = alert_attempts + 1, alert_next_at = ?1
       WHERE id = ?2 AND alert_state = 'pending' AND alert_next_at <= ?3 RETURNING id`,
    )
      .bind(now + 30_000, alert.id, now)
      .first();
    if (claimed) await deliverAlert(env, alert, now);
  }
}

async function deliverAlert(env: Env, alert: Alert, now: number) {
  const since = new Date(alert.opened_at).toISOString().slice(0, 16).replace("T", " ");
  const text =
    `Latch: ${alert.name} needs you. ${alert.affected} ` +
    `${alert.affected === 1 ? "delivery is" : "deliveries are"} affected (opened ${since} UTC). ` +
    `${env.PUBLIC_URL}/incidents/${alert.id}`;

  let error: string | null = null;
  let retryAfterMs = 30_000 * 2 ** alert.alert_attempts;
  try {
    const response = await fetch(env.ALERT_WEBHOOK_URL || `${env.SINK_URL}/receive?mode=ok`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    await response.body?.cancel();
    if (!response.ok) {
      error = `The alert webhook answered ${response.status}`;
      retryAfterMs = Number(response.headers.get("retry-after")) * 1000 || retryAfterMs;
    }
  } catch (cause) {
    error = String(cause).slice(0, 300);
  }

  const state = !error ? "sent" : alert.alert_attempts + 1 >= ALERT_TRIES ? "failed" : "pending";
  await env.DB.prepare(
    `UPDATE incidents SET alert_state = ?, alert_text = ?, alert_error = ?, alerted_at = ?, alert_next_at = ?
     WHERE id = ?`,
  )
    .bind(state, text, error, error ? null : now, now + retryAfterMs, alert.id)
    .run();
}
