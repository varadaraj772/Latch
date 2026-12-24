// Checks the deployed app. Usage: node scripts/verify-deployed.mjs https://<app> [burst|recover|lost|restart|outage|expiry]
// Needs .dev.vars (from seed.mjs) and a logged-in wrangler. Uses made-up data only.
import { execFile, execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

const [base, phase] = process.argv.slice(2);
const vars =
  /** @type {Record<"ACCESS_KEY" | "SECRET_GITHUB" | "INGEST_TOKEN_GITHUB", string>} */ (
    Object.fromEntries(
      readFileSync(".dev.vars", "utf8")
        .trim()
        .split("\n")
        .map((l) => /** @type {[string, string]} */ (l.split("="))),
    )
  );
/** JSON.parse, without its `any`. @type {(text: string) => unknown} */
const parse = (text) => JSON.parse(text);

/**
 * The columns the queries below select; each query returns some of them.
 * @typedef {{ id: string, n: number, status: string, ms: number | null, attempt_count: number, alert_state: string, alert_text: string }} Row
 */
const wrangler = "node_modules/.bin/wrangler";
const sleep = (/** @type {number} */ ms) =>
  new Promise((r) => setTimeout(r, ms));
const stateFile = "evidence/run.json";
const report = (/** @type {string} */ label, /** @type {unknown} */ value) =>
  console.log(
    label.padEnd(44),
    typeof value === "string" ? value : JSON.stringify(value),
  );

/** @param {string} command */
function sql(command) {
  const out = execFileSync(
    wrangler,
    ["d1", "execute", "latch", "--remote", "--json", "--command", command],
    {
      encoding: "utf8",
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    },
  );
  return /** @type {[{ results: Row[] }]} */ (parse(out))[0].results;
}

/** @param {string} id */
async function emit(id) {
  const body = JSON.stringify({
    repository: { full_name: "example-store/shop" },
    ref: "refs/heads/main",
    id,
  });
  const started = Date.now();
  const response = await fetch(`${base}/in/${vars.INGEST_TOKEN_GITHUB}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": id,
      "x-hub-signature-256": `sha256=${createHmac("sha256", vars.SECRET_GITHUB).update(body).digest("hex")}`,
    },
    body,
  });
  return { status: response.status, ms: Date.now() - started };
}

const setMode = (
  /** @type {string} */ destination,
  /** @type {string} */ mode,
) =>
  sql(`UPDATE destinations SET sim_mode='${mode}' WHERE id='${destination}'`);
const forRun = (/** @type {string} */ run, /** @type {string} */ destination) =>
  sql(`SELECT d.status, d.attempt_count, d.completed_at - d.created_at AS ms FROM deliveries d
       JOIN events e ON e.id = d.event_id WHERE e.provider_event_id LIKE '${run}-%' AND d.destination_id='${destination}'`);
/** @param {{ status: string | number }[]} rows */
const tally = (rows) =>
  rows.reduce(
    (t, r) => ({ ...t, [r.status]: (t[r.status] ?? 0) + 1 }),
    /** @type {Record<string, number>} */ ({}),
  );
/** @type {(values: number[], p: number) => number | undefined} */
const percentile = (values, p) =>
  values.sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * p) - 1)];

/** @param {() => boolean} check @param {number} limitMs */
async function waitFor(check, limitMs) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > limitMs) return null;
    await sleep(3000);
  }
  return Math.round((Date.now() - started) / 1000);
}

if (phase === "burst") {
  const run = `burst-${randomUUID().slice(0, 8)}`;
  setMode("dst-shop-app", "ok");
  setMode("dst-fulfilment", "hang");
  const started = Date.now();
  const sent = await Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      await sleep(i * 100);
      return emit(`${run}-${i}`);
    }),
  );
  report("run", run);
  report(
    "100 requests sent over (s)",
    ((Date.now() - started) / 1000).toFixed(1),
  );
  report("responses by status", tally(sent.map((s) => ({ status: s.status }))));
  report("ingest response ms (median, p95)", [
    percentile(
      sent.map((s) => s.ms),
      0.5,
    ),
    percentile(
      sent.map((s) => s.ms),
      0.95,
    ),
  ]);
  await sleep(30_000);
  report(
    "events recorded",
    sql(
      `SELECT COUNT(*) AS n FROM events WHERE provider_event_id LIKE '${run}-%'`,
    )[0]?.n,
  );
  const healthy = forRun(run, "dst-shop-app");
  report("healthy destination deliveries", tally(healthy));
  const ms = healthy.flatMap((r) => (r.ms === null ? [] : [r.ms]));
  report("healthy latency ms (median, p95, max)", [
    percentile(ms, 0.5),
    percentile(ms, 0.95),
    percentile(ms, 1),
  ]);
  report(
    "hanging destination deliveries",
    tally(forRun(run, "dst-fulfilment")),
  );
  report(
    "requests made to hanging destination",
    sql(`SELECT COUNT(*) AS n FROM attempts a JOIN deliveries d ON d.id=a.delivery_id
    JOIN events e ON e.id=d.event_id WHERE e.provider_event_id LIKE '${run}-%' AND d.destination_id='dst-fulfilment'`)[0]
      ?.n,
  );
  writeFileSync(stateFile, JSON.stringify({ run }));
}

if (phase === "recover") {
  const { run } = /** @type {{ run: string }} */ (
    parse(readFileSync(stateFile, "utf8"))
  );
  setMode("dst-fulfilment", "ok");
  const seconds = await waitFor(
    () => tally(forRun(run, "dst-fulfilment")).succeeded === 100,
    420_000,
  );
  report("run", run);
  report("seconds until all 100 recovered", String(seconds));
  report(
    "recovered destination deliveries",
    tally(forRun(run, "dst-fulfilment")),
  );
}

if (phase === "lost") {
  // A committed delivery with no wake-up and no alarm: exactly what a lost notification leaves behind.
  setMode("dst-shop-app", "ok");
  const id = `lost-${randomUUID().slice(0, 8)}`;
  const event = sql(
    "SELECT id FROM events WHERE source_id='src-github' LIMIT 1",
  )[0]?.id;
  sql(`INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       VALUES ('${id}', '${event}', 'dst-shop-app', 'pending', ${Date.now()}, ${Date.now()})`);
  const row = () =>
    sql(
      `SELECT status, completed_at - created_at AS ms FROM deliveries WHERE id='${id}'`,
    )[0];
  await waitFor(() => row()?.status === "succeeded", 150_000);
  report("delivery never announced to its object", id);
  report("after the sweep", row());
}

if (phase === "restart") {
  const run = `restart-${randomUUID().slice(0, 8)}`;
  setMode("dst-shop-app", "slow");
  setMode("dst-fulfilment", "ok");
  await Promise.all(Array.from({ length: 30 }, (_, i) => emit(`${run}-${i}`)));
  await sleep(2000);
  await promisify(execFile)(
    wrangler,
    ["deploy", "--var", `RESTART_MARKER:${run}`],
    { env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } },
  );
  report("run", run);
  report("redeployed while deliveries were in flight", "yes");
  const seconds = await waitFor(
    () => tally(forRun(run, "dst-shop-app")).succeeded === 30,
    300_000,
  );
  report("seconds after redeploy until all 30 done", String(seconds));
  report("slow destination deliveries", tally(forRun(run, "dst-shop-app")));
  report(
    "attempt outcomes",
    sql(`SELECT a.outcome, COUNT(*) AS n FROM attempts a JOIN deliveries d ON d.id=a.delivery_id
    JOIN events e ON e.id=d.event_id WHERE e.provider_event_id LIKE '${run}-%' AND d.destination_id='dst-shop-app' GROUP BY a.outcome`),
  );
  setMode("dst-shop-app", "ok");
}

// The fast preset is the shortened clock: it holds for 5 minutes where the standard one holds 24 hours.
/**
 * @param {string} path
 * @param {object} [body]
 * @returns {Promise<{ counts?: unknown, reasons?: unknown, created?: number }>}
 */
const api = async (path, body) =>
  /** @type {Promise<{ counts?: unknown, reasons?: unknown, created?: number }>} */ (
    (
      await fetch(`${base}/api${path}`, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${vars.ACCESS_KEY}` },
        body: body ? JSON.stringify(body) : undefined,
      })
    ).json()
  );
const openIncident = () =>
  sql(
    "SELECT id, alert_state, alert_text FROM incidents WHERE destination_id='dst-fulfilment' AND resolved_at IS NULL",
  )[0];

/** @param {string} run @param {number} events */
async function startOutage(run, events) {
  sql(
    "UPDATE destinations SET retry_profile='fast', sim_mode='fail' WHERE id='dst-fulfilment'",
  );
  await Promise.all(
    Array.from({ length: events }, (_, i) => emit(`${run}-${i}`)),
  );
}

if (phase === "outage") {
  const run = `outage-${randomUUID().slice(0, 8)}`;
  await startOutage(run, 20);
  await sleep(180_000);
  report("run", run);
  report("after 3 minutes down", tally(forRun(run, "dst-fulfilment")));
  report(
    "requests made while down",
    sql(`SELECT COUNT(*) AS n, MAX(d.probe_count) AS most_probes_one_delivery
    FROM attempts a JOIN deliveries d ON d.id=a.delivery_id JOIN events e ON e.id=d.event_id
    WHERE e.provider_event_id LIKE '${run}-%' AND d.destination_id='dst-fulfilment'`)[0],
  );
  const incident = openIncident();
  if (!incident) throw new Error("No open incident for dst-fulfilment");
  report("incident alert", `${incident.alert_state}: ${incident.alert_text}`);
  sql("UPDATE destinations SET sim_mode='ok' WHERE id='dst-fulfilment'");
  const seconds = await waitFor(
    () => tally(forRun(run, "dst-fulfilment")).succeeded === 20,
    120_000,
  );
  report("seconds until all 20 delivered", String(seconds));
  await sleep(5000);
  report("incident still open", openIncident() ? "yes" : "no");
}

if (phase === "expiry") {
  const run = `expiry-${randomUUID().slice(0, 8)}`;
  await startOutage(run, 10);
  const died = await waitFor(
    () => tally(forRun(run, "dst-fulfilment")).dead === 10,
    450_000,
  );
  report("run", run);
  report("seconds until all 10 given up", String(died));
  const incident = openIncident();
  if (!incident) throw new Error("No open incident for dst-fulfilment");
  const detail = await api(`/incidents/${incident.id}`);
  report("incident counts", detail.counts);
  report("why", detail.reasons);
  sql("UPDATE destinations SET sim_mode='ok' WHERE id='dst-fulfilment'");
  const key = `verify-${run}`;
  report(
    "replay",
    await api(`/incidents/${incident.id}/replay`, { idempotencyKey: key }),
  );
  report(
    "same replay key again",
    await api(`/incidents/${incident.id}/replay`, { idempotencyKey: key }),
  );
  await waitFor(() => !openIncident(), 150_000);
  report(
    "counts after replay",
    (await api(`/incidents/${incident.id}`)).counts,
  );
  report("incident still open", openIncident() ? "yes" : "no");
  sql(
    "UPDATE destinations SET retry_profile='standard' WHERE id='dst-fulfilment'",
  );
}
