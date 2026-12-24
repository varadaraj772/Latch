import { describe, expect, it } from "vitest";
import type { Practice, SampleSent } from "../src/api-types";
import { practice, sendSample } from "../src/playground";
import { utcDay } from "../src/retry";
import {
  addDestination,
  addSource,
  age,
  api,
  deliveries,
  drain,
  emit,
  env,
  makeDue,
  until,
} from "./helpers";

const appNow = async (id: string) =>
  (await (await api("/playground")).json<Practice>()).apps.find(
    (a) => a.id === id,
  )!;

describe("playground", () => {
  it("signs a sample that is accepted and delivered like a real webhook", async () => {
    const sources = [
      await addSource("stripe"),
      await addSource("shopify"),
      await addSource("github"),
    ];
    const app = await addDestination(sources, "ok");
    for (const provider of ["stripe", "shopify", "github"]) {
      const response = await api("/playground/events", { provider });
      expect(response.status).toBe(202);
      expect((await response.json<SampleSent>()).apps).toBeGreaterThan(0);
    }
    await until(async () => (await appNow(app)).received === 3);
  });

  it("breaks an app and brings it back without losing what it held", async () => {
    const source = await addSource("stripe");
    const app = await addDestination([source], "ok", "standard");
    await api(`/destinations/${app}/behaviour`, { mode: "fail" });
    expect(await appNow(app)).toMatchObject({ mode: "fail", clock: "fast" });

    await env.DB.prepare(
      "INSERT INTO events (id, source_id, type, headers_json, body, received_at) VALUES (?1, ?2, 't', '{}', '{}', 0)",
    )
      .bind(`evt-${app}`, source.id)
      .run();
    await env.DB.prepare(
      "INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at) VALUES (?1, ?2, ?3, 'pending', 0, ?4)",
    )
      .bind(`del-${app}`, `evt-${app}`, app, Date.now())
      .run();
    await drain(app);

    await api(`/destinations/${app}/behaviour`, { mode: "ok" });
    await makeDue(app);
    await drain(app);
    await until(async () => (await deliveries(app))[0]!.status === "succeeded");
  });

  it("does not put a failing app on the short clock, which would give up what it holds", async () => {
    const app = await addDestination([], "fail", "standard");
    await env.DB.prepare(
      "UPDATE destinations SET failing_since = ? WHERE id = ?",
    )
      .bind(Date.now(), app)
      .run();
    await age(app, 3_600_000);
    for (const mode of ["fail", "ok"]) {
      await api(`/destinations/${app}/behaviour`, { mode });
      expect((await appNow(app)).clock).toBe("standard");
    }
  });

  it("never sends made-up events to a real app", async () => {
    const source = await addSource("github");
    await env.DB.prepare("UPDATE sources SET id = '0-real' WHERE id = ?")
      .bind(source.id)
      .run();
    const real = await addDestination([], "ok");
    const pretend = await addDestination([], "ok");
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE destinations SET kind = 'http', url = 'https://real.example/hook' WHERE id = ?",
      ).bind(real),
      env.DB.prepare(
        "INSERT INTO routes (source_id, destination_id) VALUES ('0-real', ?), ('0-real', ?)",
      ).bind(real, pretend),
    ]);
    expect(
      (await api("/playground/events", { provider: "github" })).status,
    ).toBe(202);
    expect(await deliveries(pretend)).toHaveLength(1);
    expect(await deliveries(real)).toHaveLength(0);
    expect(
      (await api(`/destinations/${real}/behaviour`, { mode: "fail" })).status,
    ).toBe(404);
  });

  it("stops at the daily limit, says when it starts again, and still takes real webhooks", async () => {
    const source = await addSource("shopify");
    await addDestination([source], "ok");
    await env.DB.prepare("DELETE FROM playground_days").run();
    const capped = { ...env, PLAYGROUND_DAILY_CAP: "3" };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => sendSample(capped, () => {}, "shopify")),
    );
    expect(results.filter((r) => !("error" in r))).toHaveLength(3);
    expect(results.find((r) => "error" in r)).toMatchObject({
      limit: true,
      error: expect.stringContaining("used up") as string,
    });
    expect((await practice(capped)).samples).toMatchObject({ cap: 3, left: 0 });
    expect((await emit(source)).status).toBe(202);
  });

  it("answers 429 over the API once the day's samples are used", async () => {
    await env.DB.prepare(
      "INSERT OR REPLACE INTO playground_days (day, sent) VALUES (?, 500)",
    )
      .bind(utcDay(Date.now()))
      .run();
    const response = await api("/playground/events", { provider: "shopify" });
    expect(response.status).toBe(429);
    expect((await response.json<{ error: string }>()).error).toContain(
      "500 sample events are used up",
    );
    await env.DB.prepare("DELETE FROM playground_days").run();
  });
});
