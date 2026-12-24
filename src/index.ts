import { Hono } from "hono";
import type { Env } from "./env";
import { api } from "./api";
import { ingest } from "./ingest";
import { watch } from "./outages";
import { sweep } from "./sweeper";

export { Destination } from "./destination";

const app = new Hono<{ Bindings: Env }>();
app.get("/healthz", async (c) => {
  await c.env.DB.prepare("SELECT 1").first();
  return c.json({ ok: true });
});
app.post("/in/:token", ingest);
app.route("/api", api);

export default {
  fetch: app.fetch,
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(sweep(env));
    ctx.waitUntil(watch(env));
  },
} satisfies ExportedHandler<Env>;
