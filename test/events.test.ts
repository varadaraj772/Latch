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
    const cursors = [""];
    const pages: EventList[] = [];
    const query = (before: string) =>
      `destination=${app}&status=sent${before && `&before=${before}`}`;
    for (let i = 0; i < cursors.length; i++) {
      const page = await list(query(cursors[i]!));
      // Where the page sits, counted by the server.
      expect(page).toMatchObject({ total: 230, newer: seen.length });
      seen.push(...page.events.map((e) => e.id));
      pages.push(page);
      if (page.next) cursors.push(page.next);
    }
    expect(new Set(seen).size).toBe(230);
    expect(seen).toHaveLength(230);
    // 23 full pages, and no empty one after the last.
    expect(pages).toHaveLength(23);
    expect(pages.every((p) => p.events.length === 10)).toBe(true);

    // Going back with a kept cursor shows the same ten.
    const back = await list(query(cursors[11]!));
    expect(back.events).toEqual(pages[11]!.events);

    // One arriving meanwhile moves the positions, not the page.
    await env.DB.prepare(
      `INSERT INTO events (id, source_id, type, headers_json, body, received_at)
       VALUES (?1 || '-new', ?2, 't', '{}', '{}', 5000)`,
    )
      .bind(app, source.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       VALUES ('d-' || ?1 || '-new', ?1 || '-new', ?1, 'succeeded', 0, 0)`,
    )
      .bind(app)
      .run();
    const after = await list(query(cursors[11]!));
    expect(after).toMatchObject({ total: 231, newer: 111 });
    expect(after.events).toEqual(pages[11]!.events);
  });
});
