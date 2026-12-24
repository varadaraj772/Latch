import { env as workerEnv, exports } from "cloudflare:workers";
import { hmac } from "../src/crypto";
import type { Env } from "../src/env";

export const env = workerEnv as unknown as Env;
const worker = (exports as unknown as { default: Fetcher }).default;

export type Mode = "ok" | "fail" | "slow" | "hang";
type Provider = "stripe" | "shopify" | "github" | "generic";

const unique = () => crypto.randomUUID().slice(0, 8);

export async function addSource(provider: Provider = "github") {
  const id = `src-${unique()}`;
  const token = `token-${id}`;
  const config =
    provider === "generic"
      ? JSON.stringify({
          signatureHeader: "x-signature",
          encoding: "hex",
          eventIdHeader: "x-event-id",
        })
      : null;
  await env.DB.prepare(
    "INSERT INTO sources (id, name, provider, ingest_token, secret_name, secret, config_json) VALUES (?,?,?,?,?,?,?)",
  )
    .bind(
      id,
      id,
      provider,
      token,
      provider === "generic" ? null : `SECRET_${provider.toUpperCase()}`,
      provider === "generic" ? "test-generic-secret" : null,
      config,
    )
    .run();
  return { id, token, provider };
}
export type Source = Awaited<ReturnType<typeof addSource>>;

export async function addDestination(
  sources: Source[],
  mode: Mode = "ok",
  profile: "fast" | "standard" = "fast",
) {
  const id = `dst-${unique()}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO destinations (id, name, url, kind, sim_mode, signing_secret, retry_profile, created_at)
       VALUES (?1, ?1, '', 'simulator', ?2, 'whsec-test', ?3, ?4)`,
    ).bind(id, mode, profile, Date.now()),
    ...sources.map((source) =>
      env.DB.prepare(
        "INSERT INTO routes (source_id, destination_id) VALUES (?, ?)",
      ).bind(source.id, id),
    ),
  ]);
  return id;
}

export async function signedHeaders(
  provider: Provider,
  body: string,
  eventId: string,
): Promise<Record<string, string>> {
  switch (provider) {
    case "stripe": {
      const t = Math.floor(Date.now() / 1000);
      return {
        "stripe-signature": `t=${t},v1=${await hmac("test-stripe-secret", `${t}.${body}`, "hex")}`,
      };
    }
    case "shopify":
      return {
        "x-shopify-hmac-sha256": await hmac(
          "test-shopify-secret",
          body,
          "base64",
        ),
        "x-shopify-webhook-id": eventId,
        "x-shopify-topic": "orders/create",
      };
    case "github":
      return {
        "x-hub-signature-256": `sha256=${await hmac("test-github-secret", body, "hex")}`,
        "x-github-delivery": eventId,
        "x-github-event": "push",
      };
    case "generic":
      return {
        "x-signature": await hmac("test-generic-secret", body, "hex"),
        "x-event-id": eventId,
      };
  }
}

export async function post(
  source: Source,
  body: string,
  headers: Record<string, string>,
) {
  return worker.fetch(`https://latch.test/in/${source.token}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

export async function emit(
  source: Source,
  eventId: string = crypto.randomUUID(),
  payload: object = {},
) {
  const body = JSON.stringify({ id: eventId, type: "test.event", ...payload });
  return post(
    source,
    body,
    await signedHeaders(source.provider, body, eventId),
  );
}

const stub = (destinationId: string) =>
  env.DEST.get(env.DEST.idFromName(destinationId));
export const drain = (destinationId: string) =>
  stub(destinationId).drain(destinationId);

export const setMode = (destinationId: string, mode: Mode) =>
  env.DB.prepare("UPDATE destinations SET sim_mode = ? WHERE id = ?")
    .bind(mode, destinationId)
    .run();

/** Skips waiting: makes every retry and probe for a destination due now. */
export const makeDue = (destinationId: string) =>
  env.DB.batch([
    env.DB.prepare(
      "UPDATE deliveries SET next_attempt_at = 0 WHERE destination_id = ? AND status = 'pending'",
    ).bind(destinationId),
    env.DB.prepare("UPDATE destinations SET probe_at = NULL WHERE id = ?").bind(
      destinationId,
    ),
  ]);

export async function deliveries(destinationId: string) {
  const { results } = await env.DB.prepare(
    "SELECT id, status, attempt_count, dead_reason, completed_at, created_at FROM deliveries WHERE destination_id = ?",
  )
    .bind(destinationId)
    .all<{
      id: string;
      status: string;
      attempt_count: number;
      dead_reason: string | null;
      completed_at: number | null;
      created_at: number;
    }>();
  return results;
}

export async function attempts(destinationId: string) {
  const { results } = await env.DB.prepare(
    `SELECT a.* FROM attempts a JOIN deliveries d ON d.id = a.delivery_id
     WHERE d.destination_id = ? ORDER BY a.started_at, a.number`,
  )
    .bind(destinationId)
    .all<{
      delivery_id: string;
      number: number;
      started_at: number;
      finished_at: number | null;
      outcome: string | null;
      http_status: number | null;
      response_snippet: string | null;
    }>();
  return results;
}

export async function until(check: () => Promise<boolean>, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Condition was not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Moves a destination's history into the past: the shortened clock for long outages. */
export const age = (destinationId: string, ms: number) =>
  env.DB.batch([
    env.DB.prepare(
      "UPDATE destinations SET failing_since = failing_since - ? WHERE id = ?",
    ).bind(ms, destinationId),
    env.DB.prepare(
      "UPDATE deliveries SET created_at = created_at - ? WHERE destination_id = ?",
    ).bind(ms, destinationId),
  ]);

export async function api(
  path: string,
  body?: object,
  key = "test-access-key",
) {
  return worker.fetch(`https://latch.test/api${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}` },
    body: body ? JSON.stringify(body) : undefined,
  });
}

export const sentAlerts = async () =>
  (await fetch("http://alerts.test/log")).json<string[]>();

export const incidentsFor = async (destinationId: string) =>
  (
    await env.DB.prepare(
      "SELECT * FROM incidents WHERE destination_id = ? ORDER BY opened_at",
    )
      .bind(destinationId)
      .all<{
        id: string;
        resolved_at: number | null;
        alert_state: string;
        alert_attempts: number;
        alert_error: string | null;
      }>()
  ).results;

/** Wraps D1 so that every statement's rows read and written are added up. */
export function metered(db: D1Database) {
  const total = { read: 0, written: 0 };
  const add = <T>(result: D1Result<T>) => {
    total.read += result.meta.rows_read;
    total.written += result.meta.rows_written;
    return result;
  };
  // batch() needs the real statements back.
  const originals = new Map<D1PreparedStatement, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    // Only the methods the store uses; hence the cast.
    const wrapped = {
      bind: (...args: unknown[]) => wrap(statement.bind(...args)),
      all: async () => add(await statement.all()),
      run: async () => add(await statement.run()),
      first: async () => add(await statement.all()).results[0] ?? null,
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  const counted = {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: async (statements: D1PreparedStatement[]) =>
      (await db.batch(statements.map((s) => originals.get(s)!))).map(add),
  } as unknown as D1Database;
  return { db: counted, total };
}
