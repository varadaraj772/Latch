/** Accepts a webhook. Nothing is acknowledged until the event and its deliveries are committed. */
import type { Context } from "hono";
import type { Env } from "./env";
import { describe, genericConfig, verify, type Provider } from "./providers";
import { wake } from "./wake";

export const MAX_BODY_BYTES = 512 * 1024;

interface Source {
  id: string;
  provider: Provider;
  secret_name: string | null;
  secret: string | null;
  config_json: string | null;
}

async function readCapped(request: Request, limit: number): Promise<Uint8Array | null> {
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
  return JSON.stringify(Object.fromEntries([...headers].filter(([name]) => !hidden.test(name))));
}

export async function ingest(c: Context<{ Bindings: Env }>): Promise<Response> {
  const { env } = c;
  const source = await env.DB.prepare(
    "SELECT id, provider, secret_name, secret, config_json FROM sources WHERE ingest_token = ?",
  )
    .bind(c.req.param("token"))
    .first<Source>();
  if (!source) return c.json({ error: "Unknown ingest URL" }, 404);

  const now = Date.now();
  const reject = async (reason: string, status: 401 | 413 | 415, message: string) => {
    await env.DB.prepare(
      `INSERT INTO ingest_rejections (source_id, reason, minute) VALUES (?, ?, ?)
       ON CONFLICT DO UPDATE SET count = count + 1`,
    )
      .bind(source.id, reason, Math.floor(now / 60_000) * 60_000)
      .run();
    return c.json({ error: message }, status);
  };

  const bytes = await readCapped(c.req.raw, MAX_BODY_BYTES);
  if (!bytes) return reject("too_large", 413, "Payload is larger than 512 KB");
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return reject("not_utf8", 415, "Payload is not UTF-8 text");
  }

  const secret = source.secret ?? (source.secret_name ? env[source.secret_name] : null);
  if (typeof secret !== "string" || !secret) {
    console.error(`Source ${source.id} has no signing secret configured`);
    return c.json({ error: "This source has no signing secret configured" }, 500);
  }
  const config = source.config_json ? genericConfig.parse(JSON.parse(source.config_json)) : null;
  const headers = c.req.raw.headers;
  if (!(await verify(source.provider, config, secret, headers, body, now))) {
    return reject("bad_signature", 401, "Signature did not match");
  }

  const { providerEventId, type, subject } = describe(source.provider, config, headers, body);
  const eventId = crypto.randomUUID();
  // One transaction: the event, a delivery per route, and the duplicate counter.
  const [, deliveries, duplicate] = await env.DB.batch<{ destination_id: string; id: string }>([
    env.DB.prepare(
      `INSERT INTO events (id, source_id, provider_event_id, type, headers_json, body, received_at,
                           subject_kind, subject_id, subject_email)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT (source_id, provider_event_id) DO NOTHING`,
    ).bind(
      eventId, source.id, providerEventId, type, storedHeaders(headers), body, now,
      subject?.kind ?? null, subject?.id ?? null, subject?.email ?? null,
    ),
    env.DB.prepare(
      `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       SELECT lower(hex(randomblob(16))), ?1, destination_id, 'pending', ?2, ?2 FROM routes
       WHERE source_id = ?3 AND EXISTS (SELECT 1 FROM events WHERE id = ?1)
       RETURNING destination_id`,
    ).bind(eventId, now, source.id),
    env.DB.prepare(
      `UPDATE events SET duplicate_count = duplicate_count + 1
       WHERE source_id = ? AND provider_event_id = ? AND id <> ? RETURNING id`,
    ).bind(source.id, providerEventId, eventId),
  ]);

  const original = duplicate?.results[0];
  if (original) return c.json({ id: original.id, duplicate: true }, 200);

  // If this wake-up is lost the sweeper finds the rows within a minute.
  c.executionCtx.waitUntil(wake(env, deliveries!.results.map((row) => row.destination_id)));
  return c.json({ id: eventId, deliveries: deliveries!.results.length }, 202);
}
