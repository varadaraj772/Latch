/** Everything here needs the access key. */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Env } from "./env";
import * as queries from "./queries";
import { REPLAY_LIMIT, replayDelivery, replayIncident } from "./replay";
import { wake } from "./wake";

export const api = new Hono<{ Bindings: Env }>();

const digest = (value: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

api.use("*", async (c, next) => {
  const given = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
  // Closed when no key is configured.
  const ok = !!c.env.ACCESS_KEY && crypto.subtle.timingSafeEqual(await digest(given), await digest(c.env.ACCESS_KEY));
  if (!ok) return c.json({ error: "A valid access key is required" }, 401);
  await next();
});

const filters = z.object({
  customer: z.string().max(200).optional(),
  status: z.enum(["pending", "in_flight", "succeeded", "dead"]).optional(),
  destination: z.string().max(100).optional(),
  before: z.string().max(100).optional(),
});

api.get("/attention", async (c) => c.json(await queries.attention(c.env.DB)));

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

async function replay(c: Context<{ Bindings: Env }>, start: typeof replayIncident) {
  const body = replayBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "idempotencyKey is required" }, 400);
  const result = await start(c.env.DB, c.req.param("id")!, body.data.idempotencyKey);
  c.executionCtx.waitUntil(wake(c.env, result.destinationIds));
  return c.json({ created: result.created, limit: REPLAY_LIMIT }, 202);
}

api.post("/incidents/:id/replay", (c) => replay(c, replayIncident));
api.post("/deliveries/:id/replay", (c) => replay(c, replayDelivery));
