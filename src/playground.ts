/**
 * Made-up events for trying Latch without a server of your own. A sample is signed
 * with the source's secret and accepted by the same code as a real webhook.
 */
import type { Practice, SampleSent } from "./api-types";
import { hmac } from "./crypto";
import type { Env } from "./env";
import { accept, type Source } from "./ingest";
import type { Provider } from "./providers";
import { utcDay } from "./retry";

export const SAMPLE_PROVIDERS = ["stripe", "shopify", "github"] as const;
export type SampleProvider = (typeof SAMPLE_PROVIDERS)[number];

const PEOPLE = [
  "priya.nair",
  "arjun.mehta",
  "sam.dsouza",
  "lee.wong",
  "fatima.sheikh",
  "meera.krishnan",
  "kiran.rao",
  "noor.haddad",
];
const pick = <T>(list: readonly T[]) =>
  list[Math.floor(Math.random() * list.length)]!;

async function sample(provider: SampleProvider, secret: string, now: number) {
  const id = crypto.randomUUID().slice(0, 12);
  const person = pick(PEOPLE);
  const email = `${person}@example.com`;
  const amount = 100 * (199 + Math.floor(Math.random() * 4000));
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  if (provider === "stripe") {
    const type = "payment_intent.succeeded";
    const body = JSON.stringify({
      id: `evt_sample_${id}`,
      type,
      data: {
        object: {
          object: "payment_intent",
          customer: `cus_${person.replace(".", "_")}`,
          customer_email: email,
          amount,
          currency: "inr",
        },
      },
    });
    const at = Math.floor(now / 1000);
    headers["stripe-signature"] =
      `t=${at},v1=${await hmac(secret, `${at}.${body}`, "hex")}`;
    return { type, about: email, headers, body };
  }
  if (provider === "shopify") {
    const type = "orders/paid";
    const body = JSON.stringify({
      id,
      email,
      customer: { id: person, email },
      total_price: (amount / 100).toFixed(2),
    });
    Object.assign(headers, {
      "x-shopify-topic": type,
      "x-shopify-webhook-id": `wh_sample_${id}`,
      "x-shopify-hmac-sha256": await hmac(secret, body, "base64"),
    });
    return { type, about: email, headers, body };
  }
  const type = "push";
  const repository = "example-store/shop";
  const body = JSON.stringify({
    ref: "refs/heads/main",
    repository: { full_name: repository },
    head_commit: { message: "Fix the checkout total" },
  });
  Object.assign(headers, {
    "x-github-event": type,
    "x-github-delivery": `gh_sample_${id}`,
    "x-hub-signature-256": `sha256=${await hmac(secret, body, "hex")}`,
  });
  return { type, about: repository, headers, body };
}

/** The free plan's database writes are shared with real webhooks, so samples are rationed. */
export const dailyCap = (env: Env) => Number(env.PLAYGROUND_DAILY_CAP);

/** The limit starts again at midnight UTC, when the database's own allowance does. */
const resetsAt = (now: number) => Date.parse(utcDay(now)) + 24 * 3_600_000;

/** Counts one sample against today. One statement, so two requests cannot both take the last. */
export async function takeSample(db: D1Database, cap: number, now: number) {
  const taken = await db
    .prepare(
      `INSERT INTO playground_days (day, sent) SELECT ?1, 1 WHERE ?2 > 0
       ON CONFLICT (day) DO UPDATE SET sent = sent + 1 WHERE sent < ?2 RETURNING sent`,
    )
    .bind(utcDay(now), cap)
    .first();
  return !!taken;
}

export function usedUp(env: Env, now: number) {
  const at = new Intl.DateTimeFormat("en-GB", {
    timeZone: env.DISPLAY_TIME_ZONE || "UTC",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(resetsAt(now));
  return `Today's ${dailyCap(env)} sample events are used up. You can send more after ${at}. Real webhooks are not affected.`;
}

export async function sendSample(
  env: Env,
  waitUntil: (work: Promise<unknown>) => void,
  provider: SampleProvider,
): Promise<SampleSent | { error: string; limit?: true }> {
  const source = await env.DB.prepare(
    "SELECT id, provider, secret_name, secret, config_json FROM sources WHERE provider = ? ORDER BY id LIMIT 1",
  )
    .bind(provider satisfies Provider)
    .first<Source>();
  if (!source) return { error: `There is no ${provider} source to send from` };
  const secret =
    source.secret ?? (source.secret_name ? env[source.secret_name] : null);
  if (typeof secret !== "string" || !secret)
    return { error: `The ${provider} source has no signing secret` };

  const now = Date.now();
  if (!(await takeSample(env.DB, dailyCap(env), now)))
    return { error: usedUp(env, now), limit: true };
  const { type, about, headers, body } = await sample(provider, secret, now);
  // The last argument: made-up payments must never reach a real app.
  const result = await accept(
    env,
    waitUntil,
    source,
    new Headers(headers),
    new TextEncoder().encode(body),
    now,
    true,
  );
  if (result.status !== 202)
    return { error: "Latch did not accept the sample" };
  return {
    id: result.body.id!,
    provider,
    type,
    about,
    apps: result.body.deliveries!,
  };
}

/** The practice apps: how each behaves, and what became of its events in the last hour. */
export async function practice(env: Env, now = Date.now()): Promise<Practice> {
  const db = env.DB;
  const today = await db
    .prepare("SELECT sent FROM playground_days WHERE day = ?")
    .bind(utcDay(now))
    .first<{ sent: number }>();
  const cap = dailyCap(env);
  const { results } = await db
    .prepare(
      `SELECT x.id, x.name, x.sim_mode AS mode, x.paused, x.retry_profile AS clock, x.failing_since,
         (SELECT group_concat(s.name) FROM routes r JOIN sources s ON s.id = r.source_id WHERE r.destination_id = x.id) AS gets,
         (SELECT COUNT(*) FROM deliveries WHERE destination_id = x.id AND status = 'succeeded' AND created_at > ?1 AND replay_of IS NULL)
           + (SELECT COUNT(*) FROM deliveries WHERE destination_id = x.id AND status = 'dead' AND created_at > ?1 AND recovered_at IS NOT NULL) AS received,
         (SELECT COUNT(*) FROM deliveries WHERE destination_id = x.id AND status IN ('pending', 'in_flight') AND created_at > ?1) AS waiting,
         (SELECT COUNT(*) FROM deliveries WHERE destination_id = x.id AND status = 'dead' AND created_at > ?1 AND recovered_at IS NULL) AS not_sent
       FROM destinations x WHERE x.kind = 'simulator' ORDER BY x.name`,
    )
    .bind(now - 3_600_000)
    .all<Practice["apps"][number]>();
  return {
    apps: results,
    samples: {
      cap,
      left: Math.max(0, cap - (today?.sent ?? 0)),
      resets_at: resetsAt(now),
    },
  };
}

/**
 * Changes how a practice app answers. Breaking a healthy one also puts it on the short
 * clock, so the result can be seen in a minute. The clock is never changed under an app
 * that is already failing: that could give up events it is holding.
 */
export async function behave(
  db: D1Database,
  id: string,
  mode: "ok" | "fail" | "slow",
): Promise<boolean> {
  const changed = await db
    .prepare(
      `UPDATE destinations SET sim_mode = ?1,
         retry_profile = CASE WHEN ?1 <> 'ok' AND failing_since IS NULL THEN 'fast' ELSE retry_profile END,
         probe_at = CASE WHEN ?1 = 'ok' THEN NULL ELSE probe_at END
       WHERE id = ?2 AND kind = 'simulator' RETURNING id`,
    )
    .bind(mode, id)
    .first();
  return !!changed;
}
