import { describe, expect, it } from "vitest";
import type { Created, EventDetail, Home, Setup } from "../src/api-types";
import { reconcile } from "../src/incidents";
import {
  addDestination,
  addSource,
  api,
  attempts,
  deliveries,
  drain,
  emit,
  env,
  incidentsFor,
  sentAlerts,
} from "./helpers";

/** A source and app added as the screen adds them: these can be removed. */
async function added() {
  const seeded = await addSource();
  const app = await addDestination([seeded], "fail");
  await env.DB.prepare(
    "UPDATE destinations SET kind = 'http', url = 'https://gone.example.com/' WHERE id = ?",
  )
    .bind(app)
    .run();
  return { seeded, app };
}

const remove = (kind: "apps" | "sources", id: string) =>
  api(`/setup/${kind}/${id}/remove`, {});
const setupNow = async () => (await api("/setup")).json<Setup>();

describe("removing", () => {
  it("keeps an app's history, and marks what was waiting as not sent", async () => {
    const { seeded, app } = await added();
    await emit(seeded);
    await env.DB.prepare("UPDATE destinations SET paused = 1 WHERE id = ?")
      .bind(app)
      .run();
    await emit(seeded);
    await env.DB.prepare(
      "UPDATE destinations SET failing_since = ? WHERE id = ?",
    )
      .bind(Date.now() - 3_600_000, app)
      .run();
    await reconcile(env, app);
    const before = await deliveries(app);
    const tried = await attempts(app);
    expect((await setupNow()).apps.find((a) => a.id === app)).toMatchObject({
      waiting: 2,
      history: 2,
    });
    const alertsBefore = (await sentAlerts()).length;

    expect((await remove("apps", app)).status).toBe(200);

    const after = await deliveries(app);
    expect(after.map((d) => d.id).sort()).toEqual(
      before.map((d) => d.id).sort(),
    );
    expect(
      after.every(
        (d) => d.status === "dead" && d.dead_reason === "app_removed",
      ),
    ).toBe(true);
    expect((await attempts(app)).length).toBeGreaterThanOrEqual(tried.length);
    // Closed, without claiming that anything was delivered, and no new one opens.
    await reconcile(env, app);
    const incidents = await incidentsFor(app);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]!.resolved_at).not.toBeNull();
    expect((await sentAlerts()).length).toBe(alertsBefore);

    const home = await (await api("/home")).json<Home>();
    expect(home.destinations.some((d) => d.id === app)).toBe(false);
    expect((await setupNow()).apps.some((a) => a.id === app)).toBe(false);

    // Later events do not go to it, and nothing can be sent to it again.
    await emit(seeded);
    expect(await deliveries(app)).toHaveLength(2);
    const replay = await api(`/deliveries/${before[0]!.id}/replay`, {
      idempotencyKey: crypto.randomUUID(),
    });
    expect((await replay.json<{ created: number }>()).created).toBe(0);
    await drain(app);
    expect(await deliveries(app)).toHaveLength(2);
  });

  it("turns a removed source away, and still delivers what it had accepted", async () => {
    const app = await addDestination([], "ok");
    const response = await api("/setup/sources", {
      name: "Leaving",
      signatureHeader: "x-signature",
      encoding: "hex",
      secret: "test-generic-secret",
      appIds: [app],
    });
    await response.json<Created>();
    const source = (await setupNow()).sources.find(
      (s) => s.name === "Leaving",
    )!;
    const generic = {
      id: source.id,
      provider: "generic" as const,
      token: source.ingest_url.split("/in/")[1]!,
    };
    await env.DB.prepare("UPDATE destinations SET paused = 1 WHERE id = ?")
      .bind(app)
      .run();
    const { id } = await (await emit(generic, "g-1")).json<{ id: string }>();

    expect((await remove("sources", source.id)).status).toBe(200);
    expect((await emit(generic, "g-2")).status).toBe(404);

    await env.DB.prepare("UPDATE destinations SET paused = 0 WHERE id = ?")
      .bind(app)
      .run();
    await drain(app);
    const event = await (await api(`/events/${id}`)).json<EventDetail>();
    expect(event.event.source).toBe("Leaving");
    expect(event.deliveries).toMatchObject([{ status: "succeeded" }]);
    expect((await setupNow()).sources.some((s) => s.name === "Leaving")).toBe(
      false,
    );
  });

  it("protects the practice apps and built-in sources", async () => {
    const source = await addSource("stripe");
    const practice = await addDestination([source], "ok");
    expect((await remove("apps", practice)).status).toBe(409);
    expect((await remove("sources", source.id)).status).toBe(409);
    expect((await setupNow()).apps.some((a) => a.id === practice)).toBe(true);
    expect(
      (await api(`/setup/apps/${practice}/remove`, {}, "wrong")).status,
    ).toBe(401);
  });
});
