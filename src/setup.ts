/** Adding apps and sources. A secret is returned once, by the request that creates it. */
import { Hono } from "hono";
import { z } from "zod";
import type { Created, Setup } from "./api-types";
import type { Env } from "./env";
import { removeApp, removeSource } from "./remove";
import { unsafeUrl } from "./urls";

/** Each app multiplies the writes per event, and the free plan's writes are limited. */
export const LIMIT = 10;
const BUILT_IN = ["stripe", "shopify", "github"];

export const setup = new Hono<{ Bindings: Env }>();

const random = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const name = z
  .string()
  .trim()
  .min(1, "Give it a name")
  .max(40, "Keep the name under 40 characters")
  // The list of names is joined with commas.
  .regex(/^[^,]+$/, "Leave commas out of the name");
const header = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9-]{1,64}$/,
    "A header name has only letters, numbers and dashes",
  );
const optionalHeader = z.union([header, z.literal("")]).optional();

const newApp = z.object({
  name,
  url: z.string().trim().max(2000, "That address is too long"),
  sourceIds: z
    .array(z.string())
    .min(1, "Choose at least one source for it to get events from"),
});

const newSource = z.object({
  name,
  signatureHeader: header,
  encoding: z.enum(["hex", "base64"]),
  eventIdHeader: optionalHeader,
  typeHeader: optionalHeader,
  secret: z
    .union([
      z.string().trim().min(8, "A secret needs at least 8 characters").max(200),
      z.literal(""),
    ])
    .optional(),
  appIds: z
    .array(z.string())
    .min(1, "Choose at least one app to send its events to"),
});

const firstProblem = (error: z.ZodError) =>
  error.issues[0]?.message ?? "Check what you entered";

async function allExist(
  db: D1Database,
  table: "sources" | "destinations",
  ids: string[],
) {
  const found = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM ${table} WHERE removed_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(ids))
    .first<{ n: number }>();
  return found!.n === new Set(ids).size;
}

async function why(
  db: D1Database,
  table: "sources" | "destinations",
  kind: string,
) {
  const found = await db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE removed_at IS NULL`)
    .first<{ n: number }>();
  return found!.n >= LIMIT
    ? `Latch takes up to ${LIMIT} ${kind}s on this plan`
    : `There is already ${kind === "app" ? "an app" : "a source"} with that name`;
}

setup.get("/", async (c) => {
  const origin = new URL(c.req.url).origin;
  const [apps, sources] = await c.env.DB.batch<Record<string, unknown>>([
    // Signing secrets are not selected, so they cannot be returned.
    c.env.DB.prepare(
      `SELECT x.id, x.name, x.kind, x.url, x.paused,
         (SELECT COUNT(*) FROM deliveries WHERE destination_id = x.id AND status IN ('pending', 'in_flight')) AS waiting,
         (SELECT COUNT(*) FROM deliveries WHERE destination_id = x.id) AS history,
         (SELECT group_concat(s.name) FROM routes r JOIN sources s ON s.id = r.source_id WHERE r.destination_id = x.id) AS sources
       FROM destinations x WHERE x.removed_at IS NULL ORDER BY x.created_at, x.name`,
    ),
    c.env.DB.prepare(
      `SELECT s.id, s.name, s.provider, s.ingest_token,
         (SELECT COUNT(*) FROM events WHERE source_id = s.id) AS events,
         (SELECT COUNT(*) FROM deliveries d JOIN events e ON e.id = d.event_id
          WHERE d.status IN ('pending', 'in_flight') AND e.source_id = s.id) AS waiting,
         (SELECT group_concat(x.name) FROM routes r JOIN destinations x ON x.id = r.destination_id WHERE r.source_id = s.id) AS apps
       FROM sources s WHERE s.removed_at IS NULL ORDER BY s.name`,
    ),
  ]);
  return c.json({
    limit: LIMIT,
    apps: (apps!.results as unknown as Setup["apps"]).map((app) => ({
      ...app,
      // Anything after "?" may be a token, so it is not shown again.
      url: app.url ? app.url.split("?")[0]! : null,
    })),
    sources: (
      sources!.results as unknown as (Setup["sources"][number] & {
        ingest_token: string;
      })[]
    ).map(({ ingest_token, ...source }) => ({
      ...source,
      ingest_url: `${origin}/in/${ingest_token}`,
    })),
  } satisfies Setup);
});

setup.post("/apps", async (c) => {
  const body = newApp.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: firstProblem(body.error) }, 400);
  const { name, url, sourceIds } = body.data;
  const own = [new URL(c.req.url).hostname, new URL(c.env.PUBLIC_URL).hostname];
  const unsafe = unsafeUrl(url, own);
  if (unsafe) return c.json({ error: unsafe }, 400);
  const db = c.env.DB;
  if (!(await allExist(db, "sources", sourceIds)))
    return c.json({ error: "One of those sources no longer exists" }, 400);

  const id = `dst-${crypto.randomUUID()}`;
  const secret = random(32);
  const [added] = await db.batch([
    db
      .prepare(
        `INSERT INTO destinations (id, name, url, kind, signing_secret, created_at)
       SELECT ?1, ?2, ?3, 'http', ?4, ?5
       WHERE (SELECT COUNT(*) FROM destinations WHERE removed_at IS NULL) < ?6
         AND NOT EXISTS (SELECT 1 FROM destinations WHERE lower(name) = lower(?2) AND removed_at IS NULL)
       RETURNING id`,
      )
      .bind(id, name, new URL(url).href, secret, Date.now(), LIMIT),
    db
      .prepare(
        `INSERT INTO routes (source_id, destination_id)
       SELECT id, ?1 FROM sources WHERE id IN (SELECT value FROM json_each(?2))
         AND EXISTS (SELECT 1 FROM destinations WHERE id = ?1)`,
      )
      .bind(id, JSON.stringify(sourceIds)),
  ]);
  if (!added!.results.length)
    return c.json({ error: await why(db, "destinations", "app") }, 409);
  return c.json({ name, secret, ingest_url: null } satisfies Created, 201);
});

setup.post("/sources", async (c) => {
  const body = newSource.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: firstProblem(body.error) }, 400);
  const { name, signatureHeader, encoding, eventIdHeader, typeHeader, appIds } =
    body.data;
  if (BUILT_IN.includes(name.toLowerCase()))
    return c.json({ error: "That name belongs to a built-in source" }, 409);
  const db = c.env.DB;
  if (!(await allExist(db, "destinations", appIds)))
    return c.json({ error: "One of those apps no longer exists" }, 400);

  const id = `src-${crypto.randomUUID()}`;
  const token = random(24);
  // Hers if the service gives one out; otherwise made here and shown once.
  const made = body.data.secret ? null : random(32);
  const config = JSON.stringify({
    signatureHeader,
    encoding,
    ...(eventIdHeader && { eventIdHeader }),
    ...(typeHeader && { typeHeader }),
  });
  const [added] = await db.batch([
    db
      .prepare(
        `INSERT INTO sources (id, name, provider, ingest_token, secret, config_json)
       SELECT ?1, ?2, 'generic', ?3, ?4, ?5
       WHERE (SELECT COUNT(*) FROM sources WHERE removed_at IS NULL) < ?6
         AND NOT EXISTS (SELECT 1 FROM sources WHERE lower(name) = lower(?2) AND removed_at IS NULL)
       RETURNING id`,
      )
      .bind(id, name, token, made ?? body.data.secret, config, LIMIT),
    db
      .prepare(
        `INSERT INTO routes (source_id, destination_id)
       SELECT ?1, id FROM destinations WHERE id IN (SELECT value FROM json_each(?2))
         AND EXISTS (SELECT 1 FROM sources WHERE id = ?1)`,
      )
      .bind(id, JSON.stringify(appIds)),
  ]);
  if (!added!.results.length)
    return c.json({ error: await why(db, "sources", "source") }, 409);
  return c.json(
    {
      name,
      secret: made,
      ingest_url: `${new URL(c.req.url).origin}/in/${token}`,
    } satisfies Created,
    201,
  );
});

const KEPT =
  "Practice apps and built-in sources stay, and so does anything already removed";

setup.post("/apps/:id/remove", async (c) => {
  if (!(await removeApp(c.env.DB, c.req.param("id"))))
    return c.json({ error: KEPT }, 409);
  return c.json({ removed: true });
});

setup.post("/sources/:id/remove", async (c) => {
  if (!(await removeSource(c.env.DB, c.req.param("id"))))
    return c.json({ error: KEPT }, 409);
  return c.json({ removed: true });
});
