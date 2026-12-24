// Throwaway spike: can a deployed Worker deliver to the sink, and which design isolates a hanging destination?
import { DurableObject } from "cloudflare:workers";

const TIMEOUT_MS = 10_000;
const KINDS = ["ok", "fail", "slow", "hang"];
const DO_CAP = 3; // in-flight limit inside one destination object
// base: the spike setup. one: batch size 1. slow-cold/slow-warm: second queue for slow
// destinations, not yet / already known to be slow. do: one Durable Object per destination.
const VARIANTS = ["direct", "base", "one", "slow-cold", "slow-warm", "do"];

async function deliver(env, id) {
  const row = await env.DB.prepare("SELECT kind FROM results WHERE id = ?").bind(id).first();
  if (!row) return null;
  const started = Date.now();
  let outcome, status = null, detail;
  try {
    const res = await fetch(`${env.SINK_URL}/${row.kind}`, {
      method: "POST",
      headers: { "content-type": "application/json", "webhook-id": id },
      body: JSON.stringify({ spike: true }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
    detail = (await res.text()).slice(0, 200);
    outcome = res.ok ? "succeeded" : "http_error";
  } catch (err) {
    outcome = err.name === "TimeoutError" ? "timeout" : "network_error";
    detail = `${err.name}: ${err.message}`.slice(0, 200);
  }
  await env.DB.prepare(
    "UPDATE results SET started_at=?, finished_at=?, outcome=?, http_status=?, detail=? WHERE id=?",
  ).bind(started, Date.now(), outcome, status, detail, id).run();
  return outcome;
}

async function publish(env, variant, run, rows) {
  const msg = (r) => ({ body: { id: r.id, kind: r.kind, variant, run } });
  if (variant === "direct") return Promise.all(rows.map((r) => deliver(env, r.id)));
  if (variant === "base" || variant === "slow-cold") return env.Q_BASE.sendBatch(rows.map(msg));
  if (variant === "one") return env.Q_ONE.sendBatch(rows.map(msg));
  if (variant === "slow-warm") {
    const slow = rows.filter((r) => r.kind === "hang");
    const rest = rows.filter((r) => r.kind !== "hang");
    return Promise.all([
      slow.length && env.Q_SLOW.sendBatch(slow.map(msg)),
      rest.length && env.Q_BASE.sendBatch(rest.map(msg)),
    ]);
  }
  return Promise.all([...new Set(rows.map((r) => r.kind))].map((kind) =>
    env.DEST.get(env.DEST.idFromName(kind))
      .enqueue(rows.filter((r) => r.kind === kind).map((r) => r.id))));
}

export class Destination extends DurableObject {
  async enqueue(ids) {
    await this.ctx.storage.put(Object.fromEntries(ids.map((id) => [`p:${id}`, id])));
    await this.ctx.storage.setAlarm(Date.now());
  }

  async alarm() {
    const active = new Map();
    for (;;) {
      for (const [key, id] of await this.ctx.storage.list({ prefix: "p:" })) {
        if (active.size >= DO_CAP) break;
        if (active.has(key)) continue;
        active.set(key, deliver(this.env, id)
          .then(() => this.ctx.storage.delete(key))
          .finally(() => active.delete(key)));
      }
      if (active.size === 0) return;
      await Promise.race(active.values());
    }
  }
}

export default {
  async fetch(req, env) {
    if (req.headers.get("authorization") !== `Bearer ${env.SPIKE_TOKEN}`)
      return new Response("unauthorized", { status: 401 });
    const url = new URL(req.url);

    if (url.pathname === "/run" && req.method === "POST") {
      const { via, kinds } = await req.json();
      if (!VARIANTS.includes(via) || !Array.isArray(kinds) ||
          kinds.length > 40 || !kinds.every((k) => KINDS.includes(k)))
        return new Response("bad request", { status: 400 });
      const run = crypto.randomUUID();
      const rows = kinds.map((kind) => ({ id: crypto.randomUUID(), kind }));
      const now = Date.now();
      await env.DB.batch(rows.map((r) =>
        env.DB.prepare("INSERT INTO results (id, run, kind, via, created_at) VALUES (?,?,?,?,?)")
          .bind(r.id, run, r.kind, via, now)));
      await publish(env, via, run, rows);
      return Response.json({ run });
    }

    if (url.pathname === "/results") {
      const { results } = await env.DB.prepare(
        `SELECT kind, via, outcome, http_status, finished_at - started_at AS request_ms,
                finished_at - created_at AS total_ms,
                started_at - created_at AS wait_ms, detail
         FROM results WHERE run = ? ORDER BY finished_at`,
      ).bind(url.searchParams.get("run")).all();
      return Response.json(results);
    }
    return new Response("not found", { status: 404 });
  },

  async queue(batch, env) {
    await Promise.all(batch.messages.map(async (m) => {
      const { id, kind, variant, run } = m.body;
      // A destination marked slow has its remaining messages moved off the main queue.
      const movable = variant === "slow-cold" && batch.queue === "latch-spike" && kind === "hang";
      if (movable && await env.DB.prepare("SELECT 1 FROM slow WHERE run = ?").bind(run).first()) {
        await env.Q_SLOW.send(m.body);
      } else if (await deliver(env, id) === "timeout" && variant === "slow-cold") {
        await env.DB.prepare("INSERT OR IGNORE INTO slow (run) VALUES (?)").bind(run).run();
      }
      m.ack();
    }));
  },
};
