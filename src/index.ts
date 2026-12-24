import { Hono } from "hono";
import type { Env } from "./env";
import { ingest } from "./ingest";
import { sweep } from "./sweeper";

export { Destination } from "./destination";

const app = new Hono<{ Bindings: Env }>();
app.get("/healthz", async (c) => {
  await c.env.DB.prepare("SELECT 1").first();
  return c.json({ ok: true });
});
app.post("/in/:token", ingest);

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(sweep(env));
  },
} satisfies ExportedHandler<Env>;
