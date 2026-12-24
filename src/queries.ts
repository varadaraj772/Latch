/** Read models for the screens. Counts are of records; nothing here claims a number of people. */
import type {
  Outage,
  Attempt,
  Counts,
  Delivery,
  Destination,
  EventDetail,
  EventLine,
  EventList,
  Home,
  Incident,
  Problem,
  Rejection,
  Source,
  Subject,
} from "./api-types";
import { alerts } from "./alerts";
import { PROFILES } from "./retry";

const PAGE = 10;

interface ProblemRow extends Counts {
  id: string;
  destination_id: string;
  opened_at: number;
  alert_state: "pending" | "sent" | "failed";
  alerted_at: number | null;
  name: string;
  failing_since: number | null;
  retry_profile: "standard" | "fast";
  oldest_held: number | null;
  last_failure: string | null;
}

type BySourceRow = Problem["by_source"][number];
type TopRow = Problem["top"][number];

const WHY: Record<string, string> = {
  app_removed:
    "The app was removed while these were waiting, so they were never delivered.",
  held_too_long:
    "Held while the destination was failing, for longer than its holding period, and never delivered. " +
    "Fix the destination, then replay them.",
  attempts_exhausted:
    "Every retry failed while other deliveries were getting through, so the problem is likely in " +
    "these events. Fix the cause, then replay them.",
};

const COUNTS = `
  COUNT(*) AS affected,
  SUM(d.status = 'succeeded' OR d.recovered_at IS NOT NULL) AS recovered,
  SUM(d.status IN ('pending', 'in_flight')) AS waiting,
  SUM(d.status = 'dead' AND d.recovered_at IS NULL) AS needs_action`;

export async function incident(
  db: D1Database,
  id: string,
): Promise<Incident | null> {
  const [found, counts, reasons, subjects] = await db.batch([
    db
      .prepare(
        `SELECT i.*, x.name AS destination_name, x.failing_since, x.paused FROM incidents i
       JOIN destinations x ON x.id = i.destination_id WHERE i.id = ?`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT ${COUNTS} FROM deliveries d WHERE d.incident_id = ? AND d.replay_of IS NULL`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT dead_reason AS reason, COUNT(*) AS count FROM deliveries
       WHERE incident_id = ? AND status = 'dead' AND recovered_at IS NULL GROUP BY dead_reason`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT s.name AS source, e.subject_kind AS kind, COALESCE(e.subject_id, e.subject_email) AS subject,
              MAX(e.subject_email) AS email, ${COUNTS}
       FROM deliveries d JOIN events e ON e.id = d.event_id JOIN sources s ON s.id = e.source_id
       WHERE d.incident_id = ? AND d.replay_of IS NULL
       GROUP BY s.id, e.subject_kind, COALESCE(e.subject_id, e.subject_email)
       ORDER BY needs_action DESC, waiting DESC, affected DESC`,
      )
      .bind(id),
  ]);
  if (!found!.results[0]) return null;
  const rows = subjects!.results as Subject[];
  return {
    incident: found!.results[0] as Record<string, unknown>,
    counts: counts!.results[0] as Counts,
    reasons: (reasons!.results as { reason: string; count: number }[]).map(
      (r) => ({ ...r, explanation: WHY[r.reason] ?? r.reason }),
    ),
    customers: rows.filter((r) => r.kind === "customer"),
    repositories: rows.filter((r) => r.kind === "repository"),
    unidentified: rows.filter((r) => r.kind === null),
  };
}

/** Everything the home screen shows: what needs her first, then what is merely worth knowing. */
export async function home(
  db: D1Database,
  now = Date.now(),
): Promise<Omit<Home, "alert_channel">> {
  const [open, destinations, rejections, sources, outages] = await db.batch([
    db.prepare(
      `SELECT i.id, i.destination_id, i.opened_at, i.alert_state, i.alerted_at, x.name, x.failing_since,
         x.retry_profile, ${COUNTS},
         MIN(CASE WHEN d.status IN ('pending', 'in_flight') THEN d.created_at END) AS oldest_held,
         (SELECT a.outcome || ':' || COALESCE(a.http_status, '') || ':' || COALESCE(a.response_snippet, '')
          FROM attempts a JOIN deliveries f ON f.id = a.delivery_id
          WHERE f.incident_id = i.id AND a.outcome IN ('http_error', 'timeout', 'network_error')
          ORDER BY a.finished_at DESC LIMIT 1) AS last_failure
       FROM incidents i JOIN destinations x ON x.id = i.destination_id
       LEFT JOIN deliveries d ON d.incident_id = i.id AND d.replay_of IS NULL
       WHERE i.resolved_at IS NULL GROUP BY i.id ORDER BY i.opened_at`,
    ),
    db.prepare(
      `SELECT x.id, x.name, x.kind, x.paused, x.failing_since,
         (SELECT COUNT(*) FROM deliveries WHERE destination_id = x.id AND status = 'pending'
          AND (x.paused = 1 OR x.failing_since IS NOT NULL)) AS waiting,
         (SELECT completed_at FROM deliveries WHERE destination_id = x.id AND status = 'succeeded'
          ORDER BY created_at DESC LIMIT 1) AS last_delivered_at
       FROM destinations x WHERE x.removed_at IS NULL ORDER BY x.name`,
    ),
    db
      .prepare(
        `SELECT s.name AS source, r.reason, SUM(r.count) AS count, MAX(r.minute) AS latest
       FROM ingest_rejections r JOIN sources s ON s.id = r.source_id
       WHERE r.minute >= ? AND s.removed_at IS NULL GROUP BY s.id, r.reason`,
      )
      .bind(now - 24 * 3_600_000),
    db.prepare(
      `SELECT name, provider, (SELECT MAX(received_at) FROM events WHERE source_id = sources.id) AS last_event_at
       FROM sources WHERE removed_at IS NULL ORDER BY name`,
    ),
    db.prepare(
      `SELECT id, started_at, ended_at, stripe_checked_at, stripe_missing, stripe_more, alert_state
       FROM outages WHERE dismissed_at IS NULL ORDER BY ended_at DESC`,
    ),
  ]);

  const apps = destinations!.results as Destination[];
  const problems = await Promise.all(
    (open!.results as ProblemRow[]).map(async (row) => {
      const [bySource, top] = await db.batch([
        db
          .prepare(
            `SELECT s.name AS source,
             COUNT(DISTINCT CASE WHEN e.subject_kind = 'customer' THEN COALESCE(e.subject_id, e.subject_email) END) AS records,
             COUNT(DISTINCT CASE WHEN e.subject_kind IS NULL THEN e.id END) AS unidentified,
             COUNT(DISTINCT CASE WHEN e.subject_kind = 'repository' THEN e.subject_id END) AS repositories
           FROM deliveries d JOIN events e ON e.id = d.event_id JOIN sources s ON s.id = e.source_id
           WHERE d.incident_id = ? AND d.replay_of IS NULL AND d.status <> 'succeeded' AND d.recovered_at IS NULL
           GROUP BY s.id ORDER BY s.name`,
          )
          .bind(row.id),
        db
          .prepare(
            `SELECT s.name AS source, e.subject_kind AS kind, COALESCE(e.subject_email, e.subject_id) AS who,
             COUNT(*) AS count, MIN(e.received_at) AS first
           FROM deliveries d JOIN events e ON e.id = d.event_id JOIN sources s ON s.id = e.source_id
           WHERE d.incident_id = ? AND d.replay_of IS NULL AND e.subject_kind = 'customer'
             AND d.status <> 'succeeded' AND d.recovered_at IS NULL
           GROUP BY s.id, COALESCE(e.subject_id, e.subject_email) ORDER BY first LIMIT 3`,
          )
          .bind(row.id),
      ]);
      const { last_failure, retry_profile, oldest_held, ...rest } = row;
      const [outcome, status, ...body] = (last_failure ?? "").split(":");
      return {
        ...rest,
        failure: outcome
          ? {
              outcome,
              status: status ? Number(status) : null,
              body: body.join(":").slice(0, 160),
            }
          : null,
        held_until: oldest_held
          ? oldest_held + PROFILES[retry_profile].holdMs
          : null,
        by_source: bySource!.results as BySourceRow[],
        top: top!.results as TopRow[],
      };
    }),
  );

  const announced = new Set(problems.map((p) => p.destination_id));
  const dayAgo = now - 24 * 3_600_000;
  return {
    now,
    outages: outages!.results as Outage[],
    problems,
    alerts: await alerts(db),
    // Failing, but not for long enough to be a problem yet.
    settling: apps.filter(
      (d) => d.failing_since && !d.paused && !announced.has(d.id),
    ),
    paused: apps.filter((d) => d.paused),
    destinations: apps,
    rejections: rejections!.results as Rejection[],
    sources: sources!.results as Source[],
    events_last_day: problems.length
      ? null
      : (await db
          .prepare("SELECT COUNT(*) AS n FROM events WHERE received_at > ?")
          .bind(dayAgo)
          .first<{ n: number }>())!.n,
  };
}

export interface EventFilter {
  customer?: string;
  status?: "sent" | "waiting" | "not_sent";
  destination?: string;
  before?: string;
}

/** Said of a delivery `d`: its app has no successful one for this event. */
const MISSING = `NOT EXISTS (SELECT 1 FROM deliveries ok WHERE ok.event_id = d.event_id
  AND ok.destination_id = d.destination_id AND ok.status = 'succeeded')`;
/** And another try for the same app is still to come. */
const COMING = `EXISTS (SELECT 1 FROM deliveries p WHERE p.event_id = d.event_id
  AND p.destination_id = d.destination_id AND p.status IN ('pending', 'in_flight'))`;

export async function events(
  db: D1Database,
  filter: EventFilter,
): Promise<EventList> {
  const args: unknown[] = [];
  const param = (value: unknown) => `?${args.push(value)}`;
  const where: string[] = [];
  if (filter.customer) {
    const term = filter.customer.trim();
    where.push(
      term.includes("@")
        ? `e.subject_email = ${param(term.toLowerCase())}`
        : `e.subject_id = ${param(term)}`,
    );
  }
  // With an app chosen, every state below is about that app alone.
  const mine = `d.event_id = e.id${filter.destination ? ` AND d.destination_id = ${param(filter.destination)}` : ""}`;
  const some = (and = "1") =>
    `EXISTS (SELECT 1 FROM deliveries d WHERE ${mine} AND ${and})`;
  if (filter.status === "sent") where.push(some(), `NOT ${some(MISSING)}`);
  else if (filter.status === "waiting")
    where.push(some(`d.status IN ('pending', 'in_flight') AND ${MISSING}`));
  else if (filter.status === "not_sent")
    where.push(some(`d.status = 'dead' AND ${MISSING} AND NOT ${COMING}`));
  else if (filter.destination) where.push(some());
  const matching = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const matchingArgs = [...args];
  // How many of them come before this page: the cursor's event and all newer.
  let earlier = "0";
  const countArgs = [...matchingArgs];
  if (filter.before) {
    const [at, id] = filter.before.split("_");
    const cursor = [Number(at), id ?? ""];
    where.push(
      `(e.received_at, e.id) < (${param(cursor[0])}, ${param(cursor[1])})`,
    );
    earlier = `(e.received_at, e.id) >= (?${countArgs.push(cursor[0])}, ?${countArgs.push(cursor[1])})`;
  }

  const [found, counted, apps] = await db.batch([
    db
      .prepare(
        `SELECT e.id, e.type, e.received_at, e.subject_kind, e.subject_id, e.subject_email, s.name AS source,
           (SELECT COUNT(*) FROM deliveries d WHERE ${mine} AND d.replay_of IS NULL) AS deliveries,
           (SELECT COUNT(*) FROM deliveries d WHERE ${mine} AND d.status = 'dead' AND d.recovered_at IS NULL) AS dead,
           (SELECT COUNT(*) FROM deliveries d WHERE ${mine} AND d.status IN ('pending', 'in_flight')) AS waiting,
           (SELECT group_concat(DISTINCT x.name) FROM deliveries d JOIN destinations x ON x.id = d.destination_id
            WHERE ${mine} AND ${MISSING}) AS not_received_by
         FROM events e JOIN sources s ON s.id = e.source_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY e.received_at DESC, e.id DESC LIMIT ${PAGE}`,
      )
      .bind(...args),
    db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(${earlier}), 0) AS newer FROM events e ${matching}`,
      )
      .bind(...countArgs),
    db.prepare(
      "SELECT id, name, removed_at IS NOT NULL AS removed FROM destinations ORDER BY removed, name",
    ),
  ]);
  const results = found!.results as EventLine[];
  const last = results.at(-1);
  const { total, newer } = counted!.results[0] as {
    total: number;
    newer: number;
  };
  return {
    events: results,
    // Only when there is something older: a last page of exactly ten offers nothing further.
    next:
      last && newer + results.length < total
        ? `${last.received_at}_${last.id}`
        : null,
    total,
    newer,
    apps: apps!.results as EventList["apps"],
  };
}

export async function event(
  db: D1Database,
  id: string,
): Promise<EventDetail | null> {
  const [found, deliveries, attempts] = await db.batch([
    db
      .prepare(
        "SELECT e.*, s.name AS source FROM events e JOIN sources s ON s.id = e.source_id WHERE e.id = ?",
      )
      .bind(id),
    db
      .prepare(
        `SELECT d.id, d.destination_id, x.name AS destination_name, x.failing_since, x.paused, x.removed_at IS NOT NULL AS app_removed, d.status, d.attempt_count, d.next_attempt_at,
              d.dead_reason, d.replay_of, d.recovered_at, d.incident_id, d.created_at, d.completed_at
       FROM deliveries d JOIN destinations x ON x.id = d.destination_id WHERE d.event_id = ? ORDER BY d.created_at`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT a.* FROM attempts a JOIN deliveries d ON d.id = a.delivery_id WHERE d.event_id = ?
       ORDER BY a.started_at`,
      )
      .bind(id),
  ]);
  if (!found!.results[0]) return null;
  return {
    event: found!.results[0] as EventDetail["event"],
    deliveries: deliveries!.results as Delivery[],
    attempts: attempts!.results as Attempt[],
  };
}
