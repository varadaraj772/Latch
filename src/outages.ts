/**
 * Noticing that Latch may have been down. Every cron run records a heartbeat; a gap
 * of more than five minutes before one is saved as a window, checked against Stripe
 * if a key is set, and alerted once. It only ever says events "may be" missing.
 * It cannot see receiving fail while the cron keeps running.
 */
import type { Env } from "./env";
import { TRIES, clock, events, message, post } from "./notify";
import { badWindow, preview, stripeKey } from "./stripe";

export const GAP_MS = 5 * 60_000;
/** A hundred events each. */
const MOST_PAGES = 5;
/** Holds the alert back while Stripe is being asked, so it can say what was found. */
const CHECK_MS = 2 * 60_000;

interface Window {
  id: string;
  started_at: number;
  ended_at: number;
}

/** Records this run, and the window before it if the last one was too long ago. */
async function beat(db: D1Database, now: number) {
  // One transaction, so two runs cannot both save the same window. With no
  // earlier heartbeat there is nothing to measure from, so nothing is saved.
  const [saved] = await db.batch<Window>([
    db
      .prepare(
        `INSERT INTO outages (id, started_at, ended_at, alert_next_at)
         SELECT ?1, at, ?2, ?3 FROM heartbeat WHERE ?2 - at > ?4
         RETURNING id, started_at, ended_at`,
      )
      .bind(crypto.randomUUID(), now, now + CHECK_MS, GAP_MS),
    db
      .prepare(
        `INSERT INTO heartbeat (id, at) VALUES (1, ?1)
         ON CONFLICT (id) DO UPDATE SET at = MAX(at, excluded.at)`,
      )
      .bind(now),
  ]);
  return saved!.results[0] ?? null;
}

/** Counts what Stripe lists and Latch does not have. Imports nothing, and never practises. */
async function checkStripe(env: Env, window: Window, now: number) {
  const asked = {
    practice: false,
    from: window.started_at,
    to: window.ended_at,
  };
  if (!stripeKey(env) || badWindow(asked, now)) return;
  try {
    let missing = 0;
    let after: string | null = null;
    let pages = 0;
    do {
      const page = await preview(env, {
        ...asked,
        ...(after && { after }),
      });
      missing += page.missing.length;
      after = page.next;
    } while (after && ++pages < MOST_PAGES);
    await env.DB.prepare(
      "UPDATE outages SET stripe_checked_at = ?, stripe_missing = ?, stripe_more = ? WHERE id = ?",
    )
      .bind(now, missing, after ? 1 : 0, window.id)
      .run();
  } catch (cause) {
    // Left as "not checked". Only the kind of error: a message could quote the key.
    console.warn(
      `Stripe check after an outage failed: ${cause instanceof Error ? cause.name : "UnknownError"}`,
    );
  }
}

interface Due extends Window {
  stripe_missing: number | null;
  stripe_more: number;
  tries: number;
}

function compose(env: Env, due: Due) {
  const missing = due.stripe_missing;
  const stripe =
    missing === null
      ? "Stripe has not been checked."
      : missing === 0
        ? "Stripe listed nothing from then that Latch does not have."
        : `Stripe: ${due.stripe_more ? "at least " : ""}${events(missing)} may be missing`;
  const said = message(
    "Latch may have been down",
    `From ${clock(env, due.started_at, true)} to ${clock(env, due.ended_at, true)}`,
    "Events sent to it then may be missing.",
    stripe,
    !!missing && "Nothing has been imported.",
  );
  return `${said}\n${env.PUBLIC_URL}/`;
}

async function sendAlerts(env: Env, now: number) {
  const { results } = await env.DB.prepare(
    `SELECT id, started_at, ended_at, stripe_missing, stripe_more, alert_attempts AS tries
     FROM outages WHERE alert_state = 'pending' AND alert_next_at <= ?`,
  )
    .bind(now)
    .all<Due>();
  for (const due of results) {
    // Claim before sending, so two runs cannot both send.
    const claimed = await env.DB.prepare(
      `UPDATE outages SET alert_attempts = alert_attempts + 1, alert_next_at = ?1
       WHERE id = ?2 AND alert_state = 'pending' AND alert_next_at <= ?3 RETURNING id`,
    )
      .bind(now + 30_000, due.id, now)
      .first();
    if (!claimed) continue;
    const { error, retryAfterMs } = await post(
      env,
      compose(env, due),
      due.tries,
    );
    const state = !error
      ? "sent"
      : due.tries + 1 >= TRIES
        ? "failed"
        : "pending";
    await env.DB.prepare(
      "UPDATE outages SET alert_state = ?, alert_next_at = ? WHERE id = ?",
    )
      .bind(state, now + retryAfterMs, due.id)
      .run();
  }
}

export async function watch(env: Env, now = Date.now()) {
  const window = await beat(env.DB, now);
  if (window) {
    await checkStripe(env, window, now);
    await env.DB.prepare("UPDATE outages SET alert_next_at = ? WHERE id = ?")
      .bind(now, window.id)
      .run();
  }
  await sendAlerts(env, now);
}
