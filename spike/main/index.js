// Throwaway spike: can a deployed Worker deliver to the sink, directly and from a queue?
const TIMEOUT_MS = 10_000;
const KINDS = ["ok", "fail", "slow", "hang"];

async function deliver(env, id) {
  const row = await env.DB.prepare("SELECT kind FROM results WHERE id = ?").bind(id).first();
  if (!row) return;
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
}

export default {
  async fetch(req, env) {
    if (req.headers.get("authorization") !== `Bearer ${env.SPIKE_TOKEN}`)
      return new Response("unauthorized", { status: 401 });
    const url = new URL(req.url);

    if (url.pathname === "/run" && req.method === "POST") {
      const { via, kinds } = await req.json();
      if (!["direct", "queue"].includes(via) || !Array.isArray(kinds) ||
          kinds.length > 40 || !kinds.every((k) => KINDS.includes(k)))
        return new Response("bad request", { status: 400 });
      const run = crypto.randomUUID();
      const rows = kinds.map((kind) => ({ id: crypto.randomUUID(), kind }));
      const now = Date.now();
      await env.DB.batch(rows.map((r) =>
        env.DB.prepare("INSERT INTO results (id, run, kind, via, created_at) VALUES (?,?,?,?,?)")
          .bind(r.id, run, r.kind, via, now)));
      if (via === "queue") await env.QUEUE.sendBatch(rows.map((r) => ({ body: { id: r.id } })));
      else await Promise.all(rows.map((r) => deliver(env, r.id)));
      return Response.json({ run });
    }

    if (url.pathname === "/results") {
      const { results } = await env.DB.prepare(
        `SELECT kind, via, outcome, http_status, finished_at - started_at AS request_ms,
                finished_at - created_at AS total_ms, detail
         FROM results WHERE run = ? ORDER BY finished_at`,
      ).bind(url.searchParams.get("run")).all();
      return Response.json(results);
    }
    return new Response("not found", { status: 404 });
  },

  async queue(batch, env) {
    await Promise.all(batch.messages.map(async (m) => {
      await deliver(env, m.body.id);
      m.ack();
    }));
  },
};
