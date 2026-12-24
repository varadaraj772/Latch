/** The "Check Stripe" screen's requests. */
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "./env";
import {
  StripeError,
  badWindow,
  importPage,
  preview,
  stripeKey,
} from "./stripe";

export const stripeCheck = new Hono<{ Bindings: Env }>();

const window = z.object({
  practice: z.boolean(),
  from: z.number().int(),
  to: z.number().int(),
  after: z
    .string()
    .max(100)
    .regex(/^evt_\w+$/)
    .optional(),
});
const chosen = window.extend({
  types: z.array(z.string().max(100)).min(1).max(300),
});

stripeCheck.get("/", (c) => c.json({ keySet: !!stripeKey(c.env) }));

/** 502 for Stripe's failures: a 401 here would sign her out of Latch. */
function answer(error: unknown) {
  if (error instanceof StripeError) return { error: error.message };
  throw error;
}

stripeCheck.post("/preview", async (c) => {
  const body = window.safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    return c.json({ error: "Choose a start and an end." }, 400);
  const wrong = badWindow(body.data);
  if (wrong) return c.json({ error: wrong }, 400);
  try {
    return c.json(await preview(c.env, body.data));
  } catch (error) {
    return c.json(answer(error), 502);
  }
});

stripeCheck.post("/import", async (c) => {
  const body = chosen.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "Choose what to import." }, 400);
  const wrong = badWindow(body.data);
  if (wrong) return c.json({ error: wrong }, 400);
  const { types, ...asked } = body.data;
  try {
    return c.json(
      await importPage(
        c.env,
        (work) => c.executionCtx.waitUntil(work),
        asked,
        types,
      ),
    );
  } catch (error) {
    return c.json(answer(error), 502);
  }
});
