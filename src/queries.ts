/** Read models for the screens. Counts are of records; nothing here claims a number of people. */
const PAGE = 50;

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
  const [found, counts, reasons, subjects] = await db.batch<Record<string, unknown>>([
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
  return {
    incident: found!.results[0],
    counts: counts!.results[0],
    reasons: reasons!.results.map((r) => ({ ...r, explanation: WHY[String(r.reason)] ?? String(r.reason) })),
    customers: subjects!.results.filter((r) => r.kind === "customer"),
    repositories: subjects!.results.filter((r) => r.kind === "repository"),
    unidentified: subjects!.results.filter((r) => r.kind === null),
  };
}

export async function attention(db: D1Database, now = Date.now()) {
  const [incidents, paused, rejections, sources] = await db.batch([
    db.prepare(
      `SELECT i.id, i.opened_at, i.alert_state, x.name AS destination_name, x.failing_since, ${COUNTS}
       FROM incidents i JOIN destinations x ON x.id = i.destination_id
       LEFT JOIN deliveries d ON d.incident_id = i.id AND d.replay_of IS NULL
       WHERE i.resolved_at IS NULL GROUP BY i.id ORDER BY i.opened_at`,
    ),
    db.prepare(
      `SELECT x.id, x.name, COUNT(d.id) AS waiting FROM destinations x
       LEFT JOIN deliveries d ON d.destination_id = x.id AND d.status = 'pending'
       WHERE x.paused = 1 GROUP BY x.id`,
    ),
    db.prepare(
      `SELECT s.name AS source, r.reason, SUM(r.count) AS count, MAX(r.minute) AS latest
       FROM ingest_rejections r JOIN sources s ON s.id = r.source_id
       WHERE r.minute >= ? GROUP BY s.id, r.reason`,
    ).bind(now - 24 * 3_600_000),
    db.prepare(
      `SELECT name, (SELECT MAX(received_at) FROM events WHERE source_id = sources.id) AS last_event_at
       FROM sources ORDER BY name`,
    ),
  ]);
  return { incidents: incidents!.results, paused: paused!.results, rejections: rejections!.results, sources: sources!.results };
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
    if (filter.status) match.push("d.status = ?"), args.push(filter.status);
    if (filter.destination) match.push("d.destination_id = ?"), args.push(filter.destination);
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
         (SELECT COUNT(*) FROM deliveries WHERE event_id = e.id AND status IN ('pending', 'in_flight')) AS waiting
       FROM events e JOIN sources s ON s.id = e.source_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY e.received_at DESC, e.id DESC LIMIT ${PAGE}`,
    )
    .bind(...args)
    .all<{ id: string; received_at: number }>();
  const last = results.at(-1);
  return { events: results, next: results.length === PAGE && last ? `${last.received_at}_${last.id}` : null };
}

export async function event(db: D1Database, id: string) {
  const [found, deliveries, attempts] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT e.*, s.name AS source FROM events e JOIN sources s ON s.id = e.source_id WHERE e.id = ?").bind(id),
    db.prepare(
      `SELECT d.id, d.destination_id, x.name AS destination_name, d.status, d.attempt_count, d.next_attempt_at,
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
