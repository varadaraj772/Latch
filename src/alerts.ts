/** What became of each incident's messages, in words for the screen. */
import type { AlertRecord, Message } from "./api-types";
import { TRIES } from "./notify";

interface Row {
  id: string;
  app: string;
  app_removed: number;
  opened_at: number;
  resolved_at: number | null;
  alert_state: "pending" | "sent" | "failed";
  alert_text: string | null;
  alert_attempts: number;
  alert_next_at: number;
  alerted_at: number | null;
  alert_error: string | null;
  resolve_state: "none" | "pending" | "sent" | "failed";
  resolve_text: string | null;
  resolve_attempts: number;
  resolve_next_at: number | null;
  resolve_sent_at: number | null;
  resolve_error: string | null;
}

/** Only the error's type is stored, never the channel's address. */
function reason(error: string | null) {
  if (!error) return null;
  const status = error.match(/^http_(\d+)$/)?.[1];
  if (status)
    return `the alert channel answered with an error (code ${status})`;
  if (error === "TimeoutError")
    return "the alert channel did not answer in time";
  return "the alert channel could not be reached, or its address is not valid";
}

function message(
  state: "pending" | "sent" | "failed",
  text: string | null,
  tries: number,
  next: number | null,
  sentAt: number | null,
  error: string | null,
  over: boolean,
): Message {
  const known = {
    text,
    tries,
    max_tries: TRIES,
    sent_at: sentAt,
    reason: reason(error),
    next_try_at: null,
  };
  if (state !== "pending") return { ...known, state };
  // An alert nobody has had yet is dropped once its problem is over.
  return over
    ? { ...known, state: "skipped" }
    : { ...known, state: "waiting", next_try_at: tries ? next : null };
}

/** Open problems first, then the most recent finished ones. */
export async function alerts(
  db: D1Database,
  limit = 10,
): Promise<AlertRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT i.*, x.name AS app, x.removed_at IS NOT NULL AS app_removed FROM incidents i JOIN destinations x ON x.id = i.destination_id
       ORDER BY i.resolved_at IS NOT NULL, i.opened_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<Row>();
  return results.map((r) => ({
    incident_id: r.id,
    app: r.app,
    app_removed: r.app_removed,
    opened_at: r.opened_at,
    resolved_at: r.resolved_at,
    alert: message(
      r.alert_state,
      r.alert_text,
      r.alert_attempts,
      r.alert_next_at,
      r.alerted_at,
      r.alert_error,
      r.resolved_at !== null,
    ),
    all_clear:
      r.resolve_state === "none"
        ? null
        : message(
            r.resolve_state,
            r.resolve_text,
            r.resolve_attempts,
            r.resolve_next_at,
            r.resolve_sent_at,
            r.resolve_error,
            false,
          ),
  }));
}
