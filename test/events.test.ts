import { describe, expect, it } from "vitest";
import type { EventList } from "../src/api-types";
import {
  addDestination,
  addSource,
  api,
  emit,
  env,
  until,
  deliveries,
} from "./helpers";

const list = async (query: string) =>
  (await api(`/events?${query}`)).json<EventList>();

describe("events list", () => {
  it("filters by what became of an event, for all apps or one", async () => {
    const source = await addSource();
    const good = await addDestination([source], "ok");
    const bad = await addDestination([source], "ok");
    await env.DB.prepare("UPDATE destinations SET paused = 1 WHERE id = ?")
      .bind(bad)
      .run();
    const { id } = await (await emit(source)).json<{ id: string }>();
    await until(
      async () => (await deliveries(good))[0]!.status === "succeeded",
    );
    const has = async (query: string) =>
      (await list(query)).events.some((e) => e.id === id);

    expect(await has("status=waiting")).toBe(true);
    expect(await has("status=sent")).toBe(false);
    expect(await has(`status=sent&destination=${good}`)).toBe(true);
    expect(await has(`status=waiting&destination=${good}`)).toBe(false);
    expect(await has(`status=waiting&destination=${bad}`)).toBe(true);
    const [mine] = (await list(`destination=${good}`)).events;
    expect(mine).toMatchObject({
      deliveries: 1,
      waiting: 0,
      not_received_by: null,
    });

    await env.DB.prepare(
      "UPDATE deliveries SET status = 'dead' WHERE destination_id = ?",
    )
      .bind(bad)
      .run();
    expect(await has("status=not_sent")).toBe(true);
    expect(await has("status=waiting")).toBe(false);
    expect((await list("")).apps.map((a) => a.id)).toContain(bad);
    expect((await api("/events?status=dead")).status).toBe(400);
  });

  it("pages through hundreds without repeating or skipping one", async () => {
    const source = await addSource();
    const app = await addDestination([source], "ok");
    // Several share a millisecond, as a burst does.
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 230)
       INSERT INTO events (id, source_id, type, headers_json, body, received_at)
       SELECT ?1 || '-' || i, ?2, 't', '{}', '{}', 1000 + i / 7 FROM n`,
    )
      .bind(app, source.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       SELECT 'd-' || id, id, ?1, 'succeeded', 0, 0 FROM events WHERE source_id = ?2`,
    )
      .bind(app, source.id)
      .run();
    const seen: string[] = [];
    let next: string | null = "";
    let pages = 0;
    while (next !== null) {
      const page: EventList = await list(
        `destination=${app}&status=sent${next && `&before=${next}`}`,
      );
      seen.push(...page.events.map((e) => e.id));
      next = page.next;
      pages++;
    }
    expect(new Set(seen).size).toBe(230);
    expect(seen).toHaveLength(230);
    expect(pages).toBe(5);
  });
});
