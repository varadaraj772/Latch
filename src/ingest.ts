/** Accepts a webhook. Nothing is acknowledged until the event and its deliveries are committed. */
import type { Context } from "hono";
import type { Env } from "./env";
import {
  describe,
  genericConfig,
  verify,
  type Described,
  type Provider,
} from "./providers";
import { wake } from "./wake";

export const MAX_BODY_BYTES = 512 * 1024;

export interface Source {
  id: string;
  provider: Provider;
  secret_name: string | null;
  secret: string | null;
  config_json: string | null;
}

async function readCapped(
  request: Request,
  limit: number,
): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Workers types the body as a stream of `any`; a request body is always bytes.
  for await (const chunk of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

function storedHeaders(headers: Headers): string {
  const hidden = /^(authorization|cookie|cf-|x-forwarded-|x-real-ip)/;
  return JSON.stringify(
    Object.fromEntries([...headers].filter(([name]) => !hidden.test(name))),
  );
}

export async function ingest(c: Context<{ Bindings: Env }>): Promise<Response> {
  const source = await c.env.DB.prepare(
    "SELECT id, provider, secret_name, secret, config_json FROM sources WHERE ingest_token = ? AND removed_at IS NULL",
  )
    .bind(c.req.param("token"))
    .first<Source>();
  if (!source) return c.json({ error: "Unknown ingest URL" }, 404);

  const bytes = await readCapped(c.req.raw, MAX_BODY_BYTES);
  const result = await accept(
    c.env,
    (work) => c.executionCtx.waitUntil(work),
    source,
    c.req.raw.headers,
    bytes,
    Date.now(),
  );
  return c.json(result.body, result.status);
}

interface Result {
  status: 200 | 202 | 401 | 413 | 415 | 500;
  body: {
    id?: string;
    duplicate?: boolean;
    deliveries?: number;
    error?: string;
  };
}

/** Verifies and stores one request from a known source. `bytes` is null when it was too large to read. */
export async function accept(
  env: Env,
  waitUntil: (work: Promise<unknown>) => void,
  source: Source,
  headers: Headers,
  bytes: Uint8Array | null,
  now: number,
  /** Made-up events: deliver to Latch's own practice apps only. */
  practiceOnly = false,
): Promise<Result> {
  const reject = async (
    reason: string,
    status: 401 | 413 | 415,
    message: string,
  ): Promise<Result> => {
    await env.DB.prepare(
      `INSERT INTO ingest_rejections (source_id, reason, minute) VALUES (?, ?, ?)
       ON CONFLICT DO UPDATE SET count = count + 1`,
    )
      .bind(source.id, reason, Math.floor(now / 60_000) * 60_000)
      .run();
    return { status, body: { error: message } };
  };

  if (!bytes) return reject("too_large", 413, "Payload is larger than 512 KB");
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return reject("not_utf8", 415, "Payload is not UTF-8 text");
  }

  const secret =
    source.secret ?? (source.secret_name ? env[source.secret_name] : null);
  if (typeof secret !== "string" || !secret) {
    console.error(`Source ${source.id} has no signing secret configured`);
    return {
      status: 500,
      body: { error: "This source has no signing secret configured" },
    };
  }
  const config = source.config_json
    ? genericConfig.parse(JSON.parse(source.config_json))
    : null;
  if (!(await verify(source.provider, config, secret, headers, body, now))) {
    return reject("bad_signature", 401, "Signature did not match");
  }

  return save(env, waitUntil, source, {
    ...describe(source.provider, config, headers, body),
    headers: storedHeaders(headers),
    body,
    now,
    practiceOnly,
  });
}

/** Commits an event already known to be genuine, and its deliveries. */
export async function save(
  env: Env,
  waitUntil: (work: Promise<unknown>) => void,
  source: Source,
  event: Described & {
    headers: string;
    body: string;
    now: number;
    practiceOnly: boolean;
  },
): Promise<Result> {
  const { providerEventId, type, subject, body, now, practiceOnly } = event;
  const eventId = crypto.randomUUID();
  // One transaction: the event, a delivery per route, and the duplicate counter.
  const [, deliveries, duplicate] = await env.DB.batch<{
    destination_id: string;
    id: string;
  }>([
    env.DB.prepare(
      `INSERT INTO events (id, source_id, provider_event_id, type, headers_json, body, received_at,
                           subject_kind, subject_id, subject_email)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT (source_id, provider_event_id) DO NOTHING`,
    ).bind(
      eventId,
      source.id,
      providerEventId,
      type,
      event.headers,
      body,
      now,
      subject?.kind ?? null,
      subject?.id ?? null,
      subject?.email ?? null,
    ),
    env.DB.prepare(
      `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       SELECT lower(hex(randomblob(16))), ?1, destination_id, 'pending', ?2, ?2 FROM routes
       WHERE source_id = ?3 AND EXISTS (SELECT 1 FROM events WHERE id = ?1)
         AND (?4 = 0 OR destination_id IN (SELECT id FROM destinations WHERE kind = 'simulator'))
       RETURNING destination_id`,
    ).bind(eventId, now, source.id, practiceOnly ? 1 : 0),
    env.DB.prepare(
      `UPDATE events SET duplicate_count = duplicate_count + 1
       WHERE source_id = ? AND provider_event_id = ? AND id <> ? RETURNING id`,
    ).bind(source.id, providerEventId, eventId),
  ]);

  const original = duplicate?.results[0];
  if (original)
    return { status: 200, body: { id: original.id, duplicate: true } };

  // If this wake-up is lost the sweeper finds the rows within a minute.
  waitUntil(
    wake(
      env,
      deliveries!.results.map((row) => row.destination_id),
    ),
  );
  return {
    status: 202,
    body: { id: eventId, deliveries: deliveries!.results.length },
  };
}
