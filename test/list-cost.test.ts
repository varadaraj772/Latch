/** What one look at the event list and Home cost in D1 rows. The free plan counts them. */
import { beforeAll, describe, expect, it } from "vitest";
import * as queries from "../src/queries";
import { addDestination, addSource, env, metered } from "./helpers";

const EVENTS = 500;
const APPS = 3;
let app = "";

const read = async (run: (db: D1Database) => Promise<unknown>) => {
  const { db, total } = metered(env.DB);
  await run(db);
  return total.read;
};

beforeAll(async () => {
  const source = await addSource();
  const apps = [];
  for (let i = 0; i < APPS; i++) apps.push(await addDestination([source]));
  app = apps[0]!;
  const numbers = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${EVENTS})`;
  await env.DB.prepare(
    `${numbers} INSERT INTO events (id, source_id, type, headers_json, body, received_at)
     SELECT 'cost-' || i, ?1, 'test.event', '{}', '{}', ?2 - i FROM n`,
  )
    .bind(source.id, Date.now())
    .run();
  // Every app has received every event, as after weeks of ordinary use.
  await env.DB.prepare(
    `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
     SELECT r.destination_id || e.id, e.id, r.destination_id, 'succeeded', 0, e.received_at
     FROM events e JOIN routes r ON r.source_id = e.source_id WHERE e.source_id = ?1`,
  )
    .bind(source.id)
    .run();
});

describe("free tier cost of looking", () => {
  it("finds an app's delivery of an event by both", async () => {
    const { results } = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT 1 FROM deliveries
       WHERE event_id = 'e' AND destination_id = 'd' AND status = 'succeeded'`,
    ).all<{ detail: string }>();
    expect(results[0]!.detail).toContain("deliveries_event_app");
  });

  it("reads a page of events without reading each app's history", async () => {
    for (const filter of [
      {},
      { status: "sent" },
      { status: "waiting" },
      { status: "not_sent" },
      { destination: "app", status: "sent" },
    ] as const) {
      const asked =
        "destination" in filter ? { ...filter, destination: app } : filter;
      const rows = await read((db) => queries.events(db, asked));
      // Unfiltered, only the count looks past the page. A filtered count still
      // looks at each event and its few deliveries.
      expect(rows).toBeLessThan("status" in asked ? EVENTS * 12 : EVENTS * 2);
    }
  });

  it("reads Home without reading every event for each source", async () => {
    const rows = await read((db) => queries.home(db));
    expect(rows).toBeLessThan(EVENTS * 1.5);
  });
});
