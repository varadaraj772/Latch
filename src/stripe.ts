/**
 * Finding what Stripe made that Latch never got, with Stripe's List Events API
 * (docs.stripe.com/api/events/list; it goes back 30 days). Practice mode makes up
 * the list, and everything after the list is the same.
 */
import type { StripeImport, StripePreview } from "./api-types";
import type { Env } from "./env";
import { save, type Source } from "./ingest";
import { dailyCap, takeSample, usedUp } from "./playground";
import { describe } from "./providers";

const DAY = 24 * 3_600_000;
export const KEPT_DAYS = 30;
const PREVIEW_PAGE = 100;
/** Small, so one request stays within the free plan's database queries. */
const IMPORT_PAGE = 10;
const TIMEOUT_MS = 10_000;

export interface Window {
  practice: boolean;
  from: number;
  to: number;
  /** The last event ID of the page before. */
  after?: string;
}

interface StripeEvent {
  id: string;
  type: string;
  created: number;
}
interface Page {
  data: StripeEvent[];
  has_more: boolean;
}

export class StripeError extends Error {}

/** A restricted test key, or a sandbox key from the Stripe CLI. */
const TEST_KEY = /^(rk|rkcs)_test_/;

/** Only a test key is ever used, whatever has been stored. */
export const stripeKey = (env: Env) =>
  env.STRIPE_API_KEY && TEST_KEY.test(env.STRIPE_API_KEY)
    ? env.STRIPE_API_KEY
    : null;

/** Stripe's messages can quote the key, so only the status is turned into words. */
function refusal(status: number) {
  if (status === 401) return "Stripe did not accept the key stored in Latch.";
  if (status === 403)
    return "The key stored in Latch is not allowed to read events.";
  if (status === 429)
    return "Stripe asked Latch to slow down. Wait a minute and try again.";
  return `Stripe could not list the events (code ${status}). Try again shortly.`;
}

async function fromStripe(env: Env, window: Window, limit: number) {
  const key = stripeKey(env);
  if (!key) throw new StripeError("No Stripe test key is set up in Latch.");
  const query = new URLSearchParams({
    limit: String(limit),
    "created[gte]": String(Math.floor(window.from / 1000)),
    "created[lte]": String(Math.ceil(window.to / 1000)),
    ...(window.after && { starting_after: window.after }),
  });
  let response: Response;
  try {
    response = await fetch(
      `https://api.stripe.com/v1/events?${query.toString()}`,
      {
        headers: { authorization: `Basic ${btoa(`${key}:`)}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
  } catch {
    throw new StripeError("Stripe could not be reached. Try again shortly.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    console.warn(`Stripe list events answered ${response.status}`);
    throw new StripeError(refusal(response.status));
  }
  return response.json<Page>();
}

const EVERY = 20 * 60_000;
const PEOPLE = [
  "priya.nair",
  "arjun.mehta",
  "sam.dsouza",
  "lee.wong",
  "meera.krishnan",
];
const TYPES = ["payment_intent.succeeded", "invoice.paid", "charge.refunded"];

/** One made-up event every 20 minutes, the same ones each time it is asked, newest first. */
function madeUp(window: Window, limit: number): Page {
  const before = window.after
    ? Number(window.after.split("_").at(-1))
    : Infinity;
  const data: (StripeEvent & Record<string, unknown>)[] = [];
  let slot = Math.floor(window.to / EVERY);
  if (before !== Infinity) slot = Math.min(slot, before - 1);
  for (; slot * EVERY >= window.from; slot--) {
    if (data.length === limit) return { data, has_more: true };
    const person = PEOPLE[slot % PEOPLE.length]!;
    data.push({
      id: `evt_practice_${slot}`,
      object: "event",
      type: TYPES[slot % TYPES.length]!,
      created: (slot * EVERY) / 1000,
      livemode: false,
      data: {
        object: {
          object: "payment_intent",
          customer: `cus_${person.replace(".", "_")}`,
          customer_email: `${person}@example.com`,
          amount: 100 * (199 + (slot % 40) * 50),
          currency: "inr",
        },
      },
    });
  }
  return { data, has_more: false };
}

async function page(env: Env, window: Window, limit: number) {
  const found = window.practice
    ? madeUp(window, limit)
    : await fromStripe(env, window, limit);
  return {
    events: found.data,
    next: found.has_more ? (found.data.at(-1)?.id ?? null) : null,
  };
}

const stripeSource = (db: D1Database) =>
  db
    .prepare(
      "SELECT id, provider, secret_name, secret, config_json FROM sources WHERE provider = 'stripe' AND removed_at IS NULL ORDER BY id LIMIT 1",
    )
    .first<Source>();

async function alreadyHave(db: D1Database, sourceId: string, ids: string[]) {
  const { results } = await db
    .prepare(
      `SELECT provider_event_id AS id FROM events WHERE source_id = ?1
       AND provider_event_id IN (SELECT value FROM json_each(?2))`,
    )
    .bind(sourceId, JSON.stringify(ids))
    .all<{ id: string }>();
  return new Set(results.map((row) => row.id));
}

export async function preview(
  env: Env,
  window: Window,
): Promise<StripePreview> {
  const source = await stripeSource(env.DB);
  if (!source) throw new StripeError("There is no Stripe source in Latch.");
  const { events, next } = await page(env, window, PREVIEW_PAGE);
  const have = await alreadyHave(
    env.DB,
    source.id,
    events.map((e) => e.id),
  );
  return {
    listed: events.length,
    missing: events
      .filter((e) => !have.has(e.id))
      .map((e) => ({ id: e.id, type: e.type, created: e.created * 1000 })),
    next,
  };
}

/**
 * Lists one page again and saves what is still missing. Nothing the browser sends
 * is stored: the events come from the list.
 */
export async function importPage(
  env: Env,
  waitUntil: (work: Promise<unknown>) => void,
  window: Window,
  types: string[],
  now = Date.now(),
): Promise<StripeImport> {
  const source = await stripeSource(env.DB);
  if (!source) throw new StripeError("There is no Stripe source in Latch.");
  const { events, next } = await page(env, window, IMPORT_PAGE);
  const chosen = events.filter((e) => types.includes(e.type));
  const have = await alreadyHave(
    env.DB,
    source.id,
    chosen.map((e) => e.id),
  );
  let imported = 0;
  let had = have.size;
  for (const event of chosen.filter((e) => !have.has(e.id))) {
    // Made-up events share the playground's daily ration.
    if (window.practice && !(await takeSample(env.DB, dailyCap(env), now)))
      return { imported, had, next: null, stopped: usedUp(env, now) };
    const body = JSON.stringify(event);
    const headers = {
      "content-type": "application/json",
      "latch-imported-from": window.practice ? "practice" : "stripe",
    };
    const result = await save(env, waitUntil, source, {
      ...describe("stripe", null, new Headers(headers), body),
      headers: JSON.stringify(headers),
      body,
      now,
      // Made-up payments must never reach a real app.
      practiceOnly: window.practice,
    });
    // It may have arrived by webhook since the check above.
    if (result.body.duplicate) had++;
    else imported++;
  }
  return { imported, had, next, stopped: null };
}

/** Null when the window can be asked for, otherwise what is wrong with it. */
export function badWindow({ from, to }: Window, now = Date.now()) {
  if (from >= to) return "The start has to be before the end.";
  if (from < now - KEPT_DAYS * DAY)
    return `Stripe only lists events from the last ${KEPT_DAYS} days.`;
  if (to > now + 120_000) return "The end cannot be in the future.";
  return null;
}
