/**
 * Messages to the alert channel: one when an incident opens, one when it ends.
 * Sent at least once. The channel's address is a secret, so only an error's type is
 * ever kept or logged: fetch's own messages can quote the address.
 */
import type { Env } from "./env";
import { PROFILES } from "./retry";

export const TRIES = 5;
const TIMEOUT_MS = 5_000;

/** The two kinds of message, and the incident columns that track each. */
const KINDS = {
  opened: {
    state: "alert_state",
    text: "alert_text",
    tries: "alert_attempts",
    next: "alert_next_at",
    error: "alert_error",
  },
  resolved: {
    state: "resolve_state",
    text: "resolve_text",
    tries: "resolve_attempts",
    next: "resolve_next_at",
    error: "resolve_error",
  },
} as const;
type Kind = keyof typeof KINDS;

interface Due {
  id: string;
  destination_id: string;
  name: string;
  retry_profile: "standard" | "fast";
  failing_since: number | null;
  opened_at: number;
  tries: number;
}

export async function sendNotices(env: Env, now: number) {
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const column = KINDS[kind];
    const { results } = await env.DB.prepare(
      `SELECT i.id, i.destination_id, i.opened_at, i.${column.tries} AS tries,
              x.name, x.retry_profile, x.failing_since
       FROM incidents i JOIN destinations x ON x.id = i.destination_id
       WHERE i.${column.state} = 'pending' AND i.${column.next} <= ?
       ${kind === "opened" ? "AND i.resolved_at IS NULL" : ""}`,
    )
      .bind(now)
      .all<Due>();

    for (const due of results) {
      // Claim before sending, so two workers cannot both send.
      const claimed = await env.DB.prepare(
        `UPDATE incidents SET ${column.tries} = ${column.tries} + 1, ${column.next} = ?1
         WHERE id = ?2 AND ${column.state} = 'pending' AND ${column.next} <= ?3 RETURNING id`,
      )
        .bind(now + 30_000, due.id, now)
        .first();
      if (!claimed) continue;
      const text = `${await compose(env, kind, due)}\n${env.PUBLIC_URL}/incidents/${due.id}`;
      await send(env, kind, due, text, now);
    }
  }
}

export function clock(env: Env, at: number, withDay = false) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: env.DISPLAY_TIME_ZONE || "UTC",
    weekday: withDay ? "short" : undefined,
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}

export const events = (n: number) => `${n} ${n === 1 ? "event" : "events"}`;

/** Short enough to read on a lock screen. The link goes under it. */
async function compose(env: Env, kind: Kind, due: Due): Promise<string> {
  const facts = (await env.DB.prepare(
    `SELECT COUNT(*) AS affected,
            SUM(status IN ('pending', 'in_flight')) AS held,
            SUM(status = 'dead' AND recovered_at IS NULL) AS failed,
            MIN(CASE WHEN status IN ('pending', 'in_flight') THEN created_at END) AS oldest,
            (SELECT a.outcome || ':' || COALESCE(a.http_status, '') FROM attempts a
             JOIN deliveries d ON d.id = a.delivery_id
             WHERE d.incident_id = ?1 AND a.outcome IN ('http_error', 'timeout', 'network_error')
             ORDER BY a.finished_at DESC LIMIT 1) AS last
     FROM deliveries WHERE incident_id = ?1 AND replay_of IS NULL`,
  )
    .bind(due.id)
    .first<{
      affected: number;
      held: number | null;
      failed: number | null;
      oldest: number | null;
      last: string | null;
    }>())!;
  const { affected, oldest, last } = facts;
  const held = facts.held ?? 0;
  const failed = facts.failed ?? 0;

  if (kind === "resolved")
    return message(
      `${due.name} is working again`,
      affected > 0 && `${events(affected)} delivered`,
      "Nothing to do.",
    );

  const [outcome, status] = (last ?? "").split(":");
  const gaveUp = failed > 0 && `${events(failed)} failed: Latch gave up`;
  if (due.failing_since === null)
    return message(
      `${due.name} rejected ${events(affected)}`,
      status ? `Error ${status}` : false,
      gaveUp,
      `Check the app, then send ${affected === 1 ? "it" : "them"} again.`,
    );
  const how =
    outcome === "http_error"
      ? `Error ${status}`
      : outcome === "timeout"
        ? "No answer"
        : "Cannot be reached";
  const waiting =
    held > 0 &&
    oldest !== null &&
    `${events(held)} waiting, kept until ${clock(env, oldest + PROFILES[due.retry_profile].holdMs, true)}`;
  const next = waiting
    ? `Fix the app and ${held === 1 ? "it" : "they"} will be delivered.`
    : failed > 0
      ? `Fix the app, then send ${failed === 1 ? "it" : "them"} again.`
      : "Fix the app.";
  return message(
    `${due.name} is failing`,
    `${how} since ${clock(env, due.failing_since)}`,
    waiting,
    gaveUp,
    next,
  );
}

/** A headline, then a bullet for each fact. A fact that does not apply is left out. */
export const message = (headline: string, ...facts: (string | false)[]) =>
  [headline, ...facts.filter(Boolean).map((fact) => `• ${fact}`)].join("\n");

/** One try at the alert channel, and how long to leave it if it failed. */
export async function post(env: Env, text: string, tries: number) {
  let error: string | null = null;
  let retryAfterMs = 30_000 * 2 ** tries;
  try {
    const response = await fetch(
      env.ALERT_WEBHOOK_URL || `${env.SINK_URL}/receive?mode=ok`,
      {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      },
    );
    await response.body?.cancel();
    if (!response.ok) {
      error = `http_${response.status}`;
      retryAfterMs =
        Number(response.headers.get("retry-after")) * 1000 || retryAfterMs;
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.name : "UnknownError";
  }
  return { error, retryAfterMs };
}

async function send(env: Env, kind: Kind, due: Due, text: string, now: number) {
  const { error, retryAfterMs } = await post(env, text, due.tries);

  const column = KINDS[kind];
  const state = !error ? "sent" : due.tries + 1 >= TRIES ? "failed" : "pending";
  await env.DB.prepare(
    `UPDATE incidents SET ${column.state} = ?1, ${column.text} = ?2, ${column.error} = ?3, ${column.next} = ?4,
       alerted_at = CASE WHEN ?5 THEN ?6 ELSE alerted_at END,
       resolve_sent_at = CASE WHEN ?8 THEN ?6 ELSE resolve_sent_at END
     WHERE id = ?7`,
  )
    .bind(
      state,
      text,
      error,
      now + retryAfterMs,
      kind === "opened" && !error ? 1 : 0,
      now,
      due.id,
      kind === "resolved" && !error ? 1 : 0,
    )
    .run();
}
