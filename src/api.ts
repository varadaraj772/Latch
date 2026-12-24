/** Everything here needs the access key. */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Env } from "./env";
import { SAMPLE_PROVIDERS, behave, practice, sendSample } from "./playground";
import * as queries from "./queries";
import { setup } from "./setup";
import { stripeCheck } from "./stripe-api";
import { REPLAY_LIMIT, replayDelivery, replayIncident } from "./replay";
import { wake } from "./wake";

export const api = new Hono<{ Bindings: Env }>();

const digest = (value: string) =>
  crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

api.use("*", async (c, next) => {
  const given = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
  // Closed when no key is configured.
  const ok =
    !!c.env.ACCESS_KEY &&
    crypto.subtle.timingSafeEqual(
      await digest(given),
      await digest(c.env.ACCESS_KEY),
    );
  if (!ok) return c.json({ error: "A valid access key is required" }, 401);
  await next();
  return;
});

api.route("/setup", setup);
api.route("/stripe-check", stripeCheck);

const filters = z.object({
  customer: z.string().max(200).optional(),
  status: z.enum(["sent", "waiting", "not_sent"]).optional(),
  destination: z.string().max(100).optional(),
  before: z.string().max(100).optional(),
});

api.get("/home", async (c) =>
  c.json({
    ...(await queries.home(c.env.DB)),
    alert_channel: !!c.env.ALERT_WEBHOOK_URL,
  }),
);

api.post("/destinations/:id/paused", async (c) => {
  const body = z
    .object({ paused: z.boolean() })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    return c.json({ error: "paused must be true or false" }, 400);
  const id = c.req.param("id");
  const changed = await c.env.DB.prepare(
    "UPDATE destinations SET paused = ? WHERE id = ? AND removed_at IS NULL RETURNING id",
  )
    .bind(body.data.paused ? 1 : 0, id)
    .first();
  if (!changed) return c.json({ error: "No such destination" }, 404);
  if (!body.data.paused) c.executionCtx.waitUntil(wake(c.env, [id]));
  return c.json({ paused: body.data.paused });
});

api.post("/outages/:id/dismiss", async (c) => {
  const found = await c.env.DB.prepare(
    "UPDATE outages SET dismissed_at = COALESCE(dismissed_at, ?) WHERE id = ? RETURNING id",
  )
    .bind(Date.now(), c.req.param("id"))
    .first();
  if (!found) return c.json({ error: "No such notice" }, 404);
  return c.json({ dismissed: true });
});

api.get("/playground", async (c) => c.json(await practice(c.env)));

api.post("/playground/events", async (c) => {
  const body = z
    .object({ provider: z.enum(SAMPLE_PROVIDERS) })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    return c.json({ error: "provider must be stripe, shopify or github" }, 400);
  const sent = await sendSample(
    c.env,
    (work) => c.executionCtx.waitUntil(work),
    body.data.provider,
  );
  if (!("error" in sent)) return c.json(sent, 202);
  return c.json({ error: sent.error }, sent.limit ? 429 : 409);
});

api.post("/destinations/:id/behaviour", async (c) => {
  const body = z
    .object({ mode: z.enum(["ok", "fail", "slow"]) })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    return c.json({ error: "mode must be ok, fail or slow" }, 400);
  const id = c.req.param("id");
  if (!(await behave(c.env.DB, id, body.data.mode)))
    return c.json({ error: "No such practice app" }, 404);
  // Try what is waiting straight away, without waiting for the next check.
  if (body.data.mode === "ok") c.executionCtx.waitUntil(wake(c.env, [id]));
  return c.json({ mode: body.data.mode });
});

api.get("/events", async (c) => {
  const parsed = filters.safeParse(c.req.query());
  if (!parsed.success) return c.json({ error: "Unknown filter value" }, 400);
  return c.json(await queries.events(c.env.DB, parsed.data));
});

api.get("/events/:id", async (c) => {
  const found = await queries.event(c.env.DB, c.req.param("id"));
  return found ? c.json(found) : c.json({ error: "No such event" }, 404);
});

api.get("/incidents/:id", async (c) => {
  const found = await queries.incident(c.env.DB, c.req.param("id"));
  return found ? c.json(found) : c.json({ error: "No such incident" }, 404);
});

const replayBody = z.object({ idempotencyKey: z.string().min(8).max(100) });

async function replay(
  c: Context<{ Bindings: Env }>,
  start: typeof replayIncident,
) {
  const body = replayBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    return c.json({ error: "idempotencyKey is required" }, 400);
  const result = await start(
    c.env.DB,
    c.req.param("id")!,
    body.data.idempotencyKey,
  );
  c.executionCtx.waitUntil(wake(c.env, result.destinationIds));
  return c.json({ created: result.created, limit: REPLAY_LIMIT }, 202);
}

api.post("/incidents/:id/replay", (c) => replay(c, replayIncident));
api.post("/deliveries/:id/replay", (c) => replay(c, replayDelivery));
