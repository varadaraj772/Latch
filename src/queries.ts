/** Read models for the screens. Counts are of records; nothing here claims a number of people. */
import { PROFILES } from "./retry";

const PAGE = 50;

/** Delivery counts for an incident, or for one customer or repository within it. */
interface Counts {
  affected: number;
  recovered: number;
  waiting: number;
  needs_action: number;
}

interface SubjectRow extends Counts {
  source: string;
  kind: "customer" | "repository" | null;
  subject: string | null;
  email: string | null;
}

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

interface AppRow {
  id: string;
  name: string;
  kind: "http" | "simulator";
  paused: number;
  failing_since: number | null;
  waiting: number;
  last_delivered_at: number | null;
}

interface RejectionRow { source: string; reason: string; count: number; latest: number }
interface SourceRow { name: string; provider: string; last_event_at: number | null }
interface BySourceRow { source: string; records: number; unidentified: number; repositories: number }
interface TopRow { source: string; kind: "customer"; who: string; count: number; first: number }

export interface EventLine {
  id: string;
  type: string;
  received_at: number;
  subject_kind: "customer" | "repository" | null;
  subject_id: string | null;
  subject_email: string | null;
  source: string;
  deliveries: number;
  dead: number;
  waiting: number;
  not_received_by: string | null;
}

const WHY: Record<string, string> = {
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

export async function incident(db: D1Database, id: string) {
  const [found, counts, reasons, subjects] = await db.batch([
    db.prepare(
      `SELECT i.*, x.name AS destination_name, x.failing_since, x.paused FROM incidents i
       JOIN destinations x ON x.id = i.destination_id WHERE i.id = ?`,
    ).bind(id),
    db.prepare(`SELECT ${COUNTS} FROM deliveries d WHERE d.incident_id = ? AND d.replay_of IS NULL`).bind(id),
    db.prepare(
      `SELECT dead_reason AS reason, COUNT(*) AS count FROM deliveries
       WHERE incident_id = ? AND status = 'dead' AND recovered_at IS NULL GROUP BY dead_reason`,
    ).bind(id),
    db.prepare(
      `SELECT s.name AS source, e.subject_kind AS kind, COALESCE(e.subject_id, e.subject_email) AS subject,
              MAX(e.subject_email) AS email, ${COUNTS}
       FROM deliveries d JOIN events e ON e.id = d.event_id JOIN sources s ON s.id = e.source_id
       WHERE d.incident_id = ? AND d.replay_of IS NULL
       GROUP BY s.id, e.subject_kind, COALESCE(e.subject_id, e.subject_email)
       ORDER BY needs_action DESC, waiting DESC, affected DESC`,
    ).bind(id),
  ]);
  if (!found!.results[0]) return null;
  const rows = subjects!.results as SubjectRow[];
  return {
    incident: found!.results[0] as Record<string, unknown>,
    counts: counts!.results[0] as Counts,
    reasons: (reasons!.results as { reason: string; count: number }[]).map((r) => ({ ...r, explanation: WHY[r.reason] ?? r.reason })),
    customers: rows.filter((r) => r.kind === "customer"),
    repositories: rows.filter((r) => r.kind === "repository"),
    unidentified: rows.filter((r) => r.kind === null),
  };
}

/** Everything the home screen shows: what needs her first, then what is merely worth knowing. */
export async function home(db: D1Database, now = Date.now()) {
  const [open, destinations, rejections, sources] = await db.batch([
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
       FROM destinations x ORDER BY x.name`,
    ),
    db.prepare(
      `SELECT s.name AS source, r.reason, SUM(r.count) AS count, MAX(r.minute) AS latest
       FROM ingest_rejections r JOIN sources s ON s.id = r.source_id
       WHERE r.minute >= ? GROUP BY s.id, r.reason`,
    ).bind(now - 24 * 3_600_000),
    db.prepare(
      `SELECT name, provider, (SELECT MAX(received_at) FROM events WHERE source_id = sources.id) AS last_event_at
       FROM sources ORDER BY name`,
    ),
  ]);

  const apps = destinations!.results as AppRow[];
  const problems = await Promise.all(
    (open!.results as ProblemRow[]).map(async (row) => {
      const [bySource, top] = await db.batch([
        db.prepare(
          `SELECT s.name AS source,
             COUNT(DISTINCT CASE WHEN e.subject_kind = 'customer' THEN COALESCE(e.subject_id, e.subject_email) END) AS records,
             COUNT(DISTINCT CASE WHEN e.subject_kind IS NULL THEN e.id END) AS unidentified,
             COUNT(DISTINCT CASE WHEN e.subject_kind = 'repository' THEN e.subject_id END) AS repositories
           FROM deliveries d JOIN events e ON e.id = d.event_id JOIN sources s ON s.id = e.source_id
           WHERE d.incident_id = ? AND d.replay_of IS NULL AND d.status <> 'succeeded' AND d.recovered_at IS NULL
           GROUP BY s.id ORDER BY s.name`,
        ).bind(row.id),
        db.prepare(
          `SELECT s.name AS source, e.subject_kind AS kind, COALESCE(e.subject_email, e.subject_id) AS who,
             COUNT(*) AS count, MIN(e.received_at) AS first
           FROM deliveries d JOIN events e ON e.id = d.event_id JOIN sources s ON s.id = e.source_id
           WHERE d.incident_id = ? AND d.replay_of IS NULL AND e.subject_kind = 'customer'
             AND d.status <> 'succeeded' AND d.recovered_at IS NULL
           GROUP BY s.id, COALESCE(e.subject_id, e.subject_email) ORDER BY first LIMIT 2`,
        ).bind(row.id),
      ]);
      const { last_failure, retry_profile, oldest_held, ...rest } = row;
      const [outcome, status, ...body] = (last_failure ?? "").split(":");
      return {
        ...rest,
        failure: outcome ? { outcome, status: status ? Number(status) : null, body: body.join(":").slice(0, 160) } : null,
        held_until: oldest_held ? oldest_held + PROFILES[retry_profile].holdMs : null,
        by_source: bySource!.results as BySourceRow[],
        top: top!.results as TopRow[],
      };
    }),
  );

  const announced = new Set(problems.map((p) => p.destination_id));
  const dayAgo = now - 24 * 3_600_000;
  return {
    now,
    problems,
    // Failing, but not for long enough to be a problem yet.
    settling: apps.filter((d) => d.failing_since && !d.paused && !announced.has(d.id)),
    paused: apps.filter((d) => d.paused),
    destinations: apps,
    rejections: rejections!.results as RejectionRow[],
    sources: sources!.results as SourceRow[],
    events_last_day: problems.length
      ? null
      : (await db.prepare("SELECT COUNT(*) AS n FROM events WHERE received_at > ?").bind(dayAgo).first<{ n: number }>())!.n,
  };
}

export interface EventFilter {
  customer?: string;
  status?: string;
  destination?: string;
  before?: string;
}

export async function events(db: D1Database, filter: EventFilter) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.customer) {
    const term = filter.customer.trim();
    const byEmail = term.includes("@");
    where.push(byEmail ? "e.subject_email = ?" : "e.subject_id = ?");
    args.push(byEmail ? term.toLowerCase() : term);
  }
  if (filter.status || filter.destination) {
    const match = ["d.event_id = e.id"];
    if (filter.status) {
      match.push("d.status = ?");
      args.push(filter.status);
    }
    if (filter.destination) {
      match.push("d.destination_id = ?");
      args.push(filter.destination);
    }
    where.push(`EXISTS (SELECT 1 FROM deliveries d WHERE ${match.join(" AND ")})`);
  }
  if (filter.before) {
    const [at, id] = filter.before.split("_");
    where.push("(e.received_at, e.id) < (?, ?)");
    args.push(Number(at), id);
  }
  const { results } = await db
    .prepare(
      `SELECT e.id, e.type, e.received_at, e.subject_kind, e.subject_id, e.subject_email, s.name AS source,
         (SELECT COUNT(*) FROM deliveries WHERE event_id = e.id AND replay_of IS NULL) AS deliveries,
         (SELECT COUNT(*) FROM deliveries WHERE event_id = e.id AND status = 'dead' AND recovered_at IS NULL) AS dead,
         (SELECT COUNT(*) FROM deliveries WHERE event_id = e.id AND status IN ('pending', 'in_flight')) AS waiting,
         (SELECT group_concat(DISTINCT x.name) FROM deliveries d JOIN destinations x ON x.id = d.destination_id
          WHERE d.event_id = e.id AND NOT EXISTS (SELECT 1 FROM deliveries ok WHERE ok.event_id = d.event_id
            AND ok.destination_id = d.destination_id AND ok.status = 'succeeded')) AS not_received_by
       FROM events e JOIN sources s ON s.id = e.source_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY e.received_at DESC, e.id DESC LIMIT ${PAGE}`,
    )
    .bind(...args)
    .all<EventLine>();
  const last = results.at(-1);
  return { events: results, next: results.length === PAGE && last ? `${last.received_at}_${last.id}` : null };
}

export async function event(db: D1Database, id: string) {
  const [found, deliveries, attempts] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT e.*, s.name AS source FROM events e JOIN sources s ON s.id = e.source_id WHERE e.id = ?").bind(id),
    db.prepare(
      `SELECT d.id, d.destination_id, x.name AS destination_name, x.failing_since, x.paused, d.status, d.attempt_count, d.next_attempt_at,
              d.dead_reason, d.replay_of, d.recovered_at, d.incident_id, d.created_at, d.completed_at
       FROM deliveries d JOIN destinations x ON x.id = d.destination_id WHERE d.event_id = ? ORDER BY d.created_at`,
    ).bind(id),
    db.prepare(
      `SELECT a.* FROM attempts a JOIN deliveries d ON d.id = a.delivery_id WHERE d.event_id = ?
       ORDER BY a.started_at`,
    ).bind(id),
  ]);
  if (!found!.results[0]) return null;
  return { event: found!.results[0], deliveries: deliveries!.results, attempts: attempts!.results };
}
