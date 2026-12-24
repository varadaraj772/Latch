/** Delivery state transitions. D1 is the only copy of this state. */
import {
  HUNG_BUDGET_MS,
  PROBE_AFTER,
  backoffMs,
  utcDay,
  type Health,
  type RetryProfile,
} from "./retry";
import type { Sent } from "./send";

export interface DestinationRow extends Health {
  id: string;
  url: string;
  kind: "http" | "simulator";
  sim_mode: string;
  signing_secret: string;
  paused: number;
  retry_profile: "standard" | "fast";
  failing_since: number | null;
}

export interface Claim {
  deliveryId: string;
  /** What the app is told to remember: the same for every try and every "Send again". */
  messageId: string;
  eventId: string;
  token: string;
  attempt: number;
  /** Sent while the destination was failing, to find out whether it is back. */
  probe: boolean;
  /** Attempts that count towards the retry limit: all except probes. */
  counted: number;
  type: string;
  body: string;
  contentType: string;
}

export const getDestination = (db: D1Database, id: string) =>
  db
    .prepare("SELECT * FROM destinations WHERE id = ?")
    .bind(id)
    .first<DestinationRow>();

/** A lease that ran out means a worker died before recording: the outcome is unknown. */
export async function reclaimExpired(
  db: D1Database,
  destinationId: string,
  profile: RetryProfile,
  now: number,
) {
  const expired = `destination_id = ?1 AND status = 'in_flight' AND lease_expires_at <= ?2`;
  await db.batch([
    db
      .prepare(
        `UPDATE attempts SET finished_at = ?2, outcome = 'unknown',
         error = 'Latch stopped before recording the result. The destination may have received it.'
       WHERE finished_at IS NULL AND delivery_id IN (SELECT id FROM deliveries WHERE ${expired})`,
      )
      .bind(destinationId, now),
    db
      .prepare(
        `UPDATE deliveries SET
         status = CASE WHEN attempt_count - probe_count >= ?3 THEN 'dead' ELSE 'pending' END,
         dead_reason = CASE WHEN attempt_count - probe_count >= ?3 THEN 'attempts_exhausted' END,
         completed_at = CASE WHEN attempt_count - probe_count >= ?3 THEN ?2 END,
         next_attempt_at = ?2, lease_token = NULL, lease_expires_at = NULL
       WHERE ${expired}`,
      )
      .bind(destinationId, now, profile.maxAttempts),
  ]);
}

/** A failing destination's deliveries are kept for `holdMs`, then given up. */
export async function expireHeld(
  db: D1Database,
  destination: DestinationRow,
  profile: RetryProfile,
  now: number,
) {
  if (destination.failing_since === null) return;
  await db
    .prepare(
      `UPDATE deliveries SET status = 'dead', dead_reason = 'held_too_long', completed_at = ?1
       WHERE destination_id = ?2 AND status = 'pending' AND created_at <= ?3`,
    )
    .bind(now, destination.id, now - profile.holdMs)
    .run();
}

/** Longest-waiting first. A failed probe rejoins at the back, so probes rotate through events. */
export async function dueDeliveries(
  db: D1Database,
  destinationId: string,
  limit: number,
  now: number,
) {
  const { results } = await db
    .prepare(
      `SELECT id FROM deliveries WHERE destination_id = ? AND status = 'pending' AND next_attempt_at <= ?
       ORDER BY next_attempt_at LIMIT ?`,
    )
    .bind(destinationId, now, limit)
    .all<{ id: string }>();
  return results.map((row) => row.id);
}

/**
 * Takes a lease and records the attempt before any request is made. Returns null if
 * someone else has the delivery or the destination is already at its limit.
 */
export async function claim(
  db: D1Database,
  destinationId: string,
  deliveryId: string,
  limit: number,
  leaseMs: number,
  now: number,
  probe: boolean,
): Promise<Claim | null> {
  const token = crypto.randomUUID();
  const [, , claimed] = await db.batch<{
    message_id: string;
    event_id: string;
    attempt_count: number;
    probe_count: number;
    type: string;
    body: string;
    headers_json: string;
  }>([
    db
      .prepare(
        `UPDATE deliveries SET status = 'in_flight', lease_token = ?1, lease_expires_at = ?2,
         attempt_count = attempt_count + 1, probe_count = probe_count + ?7
       WHERE id = ?3 AND status = 'pending' AND next_attempt_at <= ?4
         AND (SELECT COUNT(*) FROM deliveries WHERE destination_id = ?5 AND status = 'in_flight'
              AND lease_expires_at > ?4) < ?6`,
      )
      .bind(
        token,
        now + leaseMs,
        deliveryId,
        now,
        destinationId,
        limit,
        probe ? 1 : 0,
      ),
    db
      .prepare(
        `INSERT INTO attempts (delivery_id, number, started_at)
       SELECT id, attempt_count, ?1 FROM deliveries WHERE id = ?2 AND lease_token = ?3`,
      )
      .bind(now, deliveryId, token),
    db
      .prepare(
        `SELECT COALESCE(d.replay_of, d.id) AS message_id, d.event_id, d.attempt_count, d.probe_count, e.type, e.body, e.headers_json
       FROM deliveries d JOIN events e ON e.id = d.event_id WHERE d.id = ? AND d.lease_token = ?`,
      )
      .bind(deliveryId, token),
  ]);
  const row = claimed?.results[0];
  if (!row) return null;
  const headers = JSON.parse(row.headers_json) as Record<string, string>;
  return {
    deliveryId,
    messageId: row.message_id,
    eventId: row.event_id,
    token,
    attempt: row.attempt_count,
    probe,
    counted: row.attempt_count - row.probe_count,
    type: row.type,
    body: row.body,
    contentType: headers["content-type"] ?? "application/json",
  };
}

/** Writes a result, but only if this worker still holds the lease. */
export async function record(
  db: D1Database,
  destinationId: string,
  claimed: Claim,
  sent: Sent,
  profile: RetryProfile,
  startedAt: number,
  now: number,
) {
  const { deliveryId, token, attempt, counted, probe } = claimed;
  const succeeded = sent.outcome === "succeeded";
  const exhausted = !succeeded && !probe && counted >= profile.maxAttempts;
  // A failed probe is due again at once; `probe_at` on the destination decides when.
  const retryAt = probe ? now : now + backoffMs(profile, counted);
  const holdsLease =
    "EXISTS (SELECT 1 FROM deliveries WHERE id = ?1 AND lease_token = ?2)";

  const attemptRow = db
    .prepare(
      `UPDATE attempts SET finished_at = ?3, outcome = ?4, http_status = ?5, error = ?6, response_snippet = ?7
       WHERE delivery_id = ?1 AND number = ?8 AND ${holdsLease}`,
    )
    .bind(
      deliveryId,
      token,
      now,
      sent.outcome,
      sent.status,
      sent.error,
      sent.snippet,
      attempt,
    );
  const deliveryRow = db
    .prepare(
      `UPDATE deliveries SET status = ?3, next_attempt_at = ?4, completed_at = ?5, dead_reason = ?6,
         lease_token = NULL, lease_expires_at = NULL
       WHERE id = ?1 AND lease_token = ?2`,
    )
    .bind(
      deliveryId,
      token,
      succeeded ? "succeeded" : exhausted ? "dead" : "pending",
      succeeded || exhausted ? now : retryAt,
      succeeded || exhausted ? now : null,
      exhausted ? "attempts_exhausted" : null,
    );

  if (succeeded) {
    await db.batch([
      attemptRow,
      deliveryRow,
      // Recovery: everything waiting on a failing destination is due now.
      db
        .prepare(
          `UPDATE deliveries SET next_attempt_at = ?1 WHERE destination_id = ?2 AND status = 'pending'
         AND next_attempt_at > ?1
         AND EXISTS (SELECT 1 FROM destinations WHERE id = ?2 AND consecutive_failures > 0)`,
        )
        .bind(now, destinationId),
      // A replay that got through closes the dead delivery it was replaying.
      db
        .prepare(
          `UPDATE deliveries SET recovered_at = ?1 WHERE status = 'dead' AND recovered_at IS NULL AND (
           id = (SELECT replay_of FROM deliveries WHERE id = ?2) OR
           replay_of = (SELECT replay_of FROM deliveries WHERE id = ?2))`,
        )
        .bind(now, deliveryId),
      db
        .prepare(
          "UPDATE destinations SET consecutive_failures = 0, failing_since = NULL, probe_at = NULL WHERE id = ?",
        )
        .bind(destinationId),
    ]);
    return;
  }

  const timedOutMs = sent.outcome === "timeout" ? now - startedAt : 0;
  await db.batch([
    attemptRow,
    deliveryRow,
    // All right-hand sides read the row as it was before this update.
    db
      .prepare(
        `UPDATE destinations SET
         consecutive_failures = consecutive_failures + 1,
         failing_since = COALESCE(failing_since, ?1),
         hung_day = ?2,
         hung_ms = (CASE WHEN hung_day = ?2 THEN hung_ms ELSE 0 END) + ?3,
         probe_at = CASE
           WHEN ?3 > 0 AND (CASE WHEN hung_day = ?2 THEN hung_ms ELSE 0 END) + ?3 >= ?4 THEN ?1 + ?5
           WHEN consecutive_failures + 1 >= ?6
             THEN ?1 + MIN(?5, ?7 * (1 << MIN(consecutive_failures + 1 - ?6, 16)))
           ELSE probe_at END
       WHERE id = ?8`,
      )
      .bind(
        now,
        utcDay(now),
        timedOutMs,
        HUNG_BUDGET_MS,
        profile.probeCapMs,
        PROBE_AFTER,
        profile.probeBaseMs,
        destinationId,
      ),
  ]);
}

/** When the destination next has something to do, or null if nothing is waiting. */
export async function nextWakeAt(
  db: D1Database,
  destinationId: string,
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT MIN(lease_expires_at) FROM deliveries WHERE destination_id = ?1 AND status = 'in_flight') AS lease,
         (SELECT MIN(next_attempt_at) FROM deliveries WHERE destination_id = ?1 AND status = 'pending') AS due,
         (SELECT probe_at FROM destinations WHERE id = ?1) AS probe`,
    )
    .bind(destinationId)
    .first<{
      lease: number | null;
      due: number | null;
      probe: number | null;
    }>();
  const due = row?.due == null ? null : Math.max(row.due, row.probe ?? 0);
  const times = [row?.lease, due].filter((t): t is number => t != null);
  return times.length ? Math.min(...times) : null;
}
