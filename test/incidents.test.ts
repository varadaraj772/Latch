import { describe, expect, it } from "vitest";
import { reconcile } from "../src/incidents";
import type { EventList, Home, Incident } from "../src/api-types";
import { sweep } from "../src/sweeper";
import {
  addDestination,
  addSource,
  age,
  api,
  attempts,
  deliveries,
  drain,
  emit,
  env,
  incidentsFor,
  makeDue,
  sentAlerts,
  setMode,
  until,
} from "./helpers";

const HOUR = 3_600_000;

const detailOf = async (id: string) =>
  (await api(`/incidents/${id}`)).json<Incident>();
const eventsFor = async (query: string) =>
  (await api(`/events?${query}`)).json<EventList>();
const statuses = async (destination: string) =>
  (await deliveries(destination)).map((d) => d.status);
const all = (destination: string, status: string) => async () => {
  const list = await statuses(destination);
  return list.length > 0 && list.every((s) => s === status);
};

async function outage(events: number, profile: "fast" | "standard" = "fast") {
  const source = await addSource("stripe");
  const destination = await addDestination([source], "fail", profile);
  for (let i = 0; i < events; i++) await emit(source);
  await drain(destination);
  return { source, destination };
}

async function probe(destination: string, times: number) {
  for (let i = 0; i < times; i++) {
    await makeDue(destination);
    await drain(destination);
  }
}

describe("long outages", () => {
  it("holds every delivery for hours and sends them all once a probe succeeds", async () => {
    const { destination } = await outage(20, "standard");
    await probe(destination, 30);
    await age(destination, 23 * HOUR);
    await probe(destination, 2);
    expect(await statuses(destination)).not.toContain("dead");

    await setMode(destination, "ok");
    await env.DB.prepare("UPDATE destinations SET probe_at = 0 WHERE id = ?")
      .bind(destination)
      .run();
    await drain(destination);
    await until(all(destination, "succeeded"));
    expect(await statuses(destination)).toHaveLength(20);
  });

  it("does not spend a lone delivery's retry limit on probes", async () => {
    const { destination } = await outage(1);
    await probe(destination, 12);
    expect((await attempts(destination)).length).toBeGreaterThan(10);
    expect(await statuses(destination)).toEqual(["pending"]);
  });

  it("gives up after 24 hours, says why, and recovers everything on replay", async () => {
    const { destination } = await outage(6, "standard");
    await age(destination, 25 * HOUR);
    await probe(destination, 1);
    await until(all(destination, "dead"));

    const [open] = await incidentsFor(destination);
    const detail = await detailOf(open!.id);
    expect(detail.counts).toMatchObject({
      affected: 6,
      needs_action: 6,
      recovered: 0,
    });
    expect(detail.reasons).toEqual([
      expect.objectContaining({ reason: "held_too_long", count: 6 }),
    ]);
    expect(detail.reasons[0]!.explanation).toMatch(/replay/);

    await setMode(destination, "ok");
    const replay = await api(`/incidents/${open!.id}/replay`, {
      idempotencyKey: `replay-${destination}`,
    });
    expect(await replay.json()).toMatchObject({ created: 6 });
    await until(
      async () => (await incidentsFor(destination))[0]!.resolved_at !== null,
    );
    const after = await detailOf(open!.id);
    expect(after.counts).toMatchObject({
      affected: 6,
      recovered: 6,
      needs_action: 0,
    });
    // The original deliveries and their history are still there.
    expect(
      (await statuses(destination)).filter((s) => s === "dead"),
    ).toHaveLength(6);
  });
});

describe("incidents and alerts", () => {
  it("waits for failure to persist, then alerts once however many deliveries fail", async () => {
    const { source, destination } = await outage(5);
    expect(await incidentsFor(destination)).toHaveLength(0);

    await age(destination, 2 * 60_000);
    await Promise.all([
      reconcile(env, destination),
      reconcile(env, destination),
      reconcile(env, null),
    ]);
    for (let i = 0; i < 5; i++) await emit(source);
    await probe(destination, 3);
    await sweep(env);

    const open = await incidentsFor(destination);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ alert_state: "sent", alert_attempts: 1 });
    expect(
      (await sentAlerts()).filter((text) => text.includes(open[0]!.id)),
    ).toHaveLength(1);
    const detail = await detailOf(open[0]!.id);
    expect(detail.counts.affected).toBe(10);
  });

  it("says what broke, how much, how long it is kept and what to do, then that it ended", async () => {
    const { destination } = await outage(3, "standard");
    await age(destination, 20 * 60_000);
    await probe(destination, 1);
    const [open] = await incidentsFor(destination);
    const about = async () =>
      (await sentAlerts()).filter((text) => text.includes(open!.id));

    const link = `https://[^\\n]+/incidents/${open!.id}`;
    const until3 = "kept until \\w{3},? \\d\\d:\\d\\d";
    expect((await about())[0]).toMatch(
      new RegExp(
        `^${destination} is failing\n• Error 500 since \\d\\d:\\d\\d\n` +
          `• 3 events waiting, ${until3}\n• Fix the app and they will be delivered\\.\n${link}$`,
      ),
    );
    await setMode(destination, "ok");
    await probe(destination, 1);
    await until(async () => (await about()).length === 2);
    expect((await about())[1]).toMatch(
      new RegExp(
        `^${destination} is working again\n• 3 events delivered\n• Nothing to do\\.\n${link}$`,
      ),
    );
    await sweep(env);
    expect(await about()).toHaveLength(2);
  });

  it("speaks of one event as one", async () => {
    const { destination } = await outage(1, "standard");
    await age(destination, 20 * 60_000);
    await probe(destination, 1);
    const [open] = await incidentsFor(destination);
    const about = async () =>
      (await sentAlerts()).filter((text) => text.includes(open!.id));

    expect((await about())[0]).toContain("\n• 1 event waiting, kept until ");
    expect((await about())[0]).toContain(
      "\n• Fix the app and it will be delivered.\n",
    );
    await setMode(destination, "ok");
    await probe(destination, 1);
    await until(async () => (await about()).length === 2);
    expect((await about())[1]).toContain("\n• 1 event delivered\n");
  });

  it("says when Latch has already given up", async () => {
    const { destination } = await outage(2, "standard");
    await env.DB.prepare(
      "UPDATE deliveries SET status = 'dead', completed_at = ? WHERE destination_id = ?",
    )
      .bind(Date.now(), destination)
      .run();
    await env.DB.prepare(
      "UPDATE destinations SET failing_since = NULL WHERE id = ?",
    )
      .bind(destination)
      .run();
    await reconcile(env, destination);
    const [open] = await incidentsFor(destination);
    const [text] = (await sentAlerts()).filter((t) => t.includes(open!.id));
    expect(text).toContain(
      `${destination} rejected 2 events\n• Error 500\n• 2 events failed: Latch gave up\n` +
        "• Check the app, then send them again.\n",
    );
  });

  it("resolves by itself when the destination comes back", async () => {
    const { destination } = await outage(4);
    await age(destination, 2 * 60_000);
    await probe(destination, 1);
    await setMode(destination, "ok");
    await probe(destination, 1);
    await until(
      async () => (await incidentsFor(destination))[0]?.resolved_at != null,
    );
  });

  it("retries a failed alert and reports it after five tries", async () => {
    const destination = await addDestination([], "ok");
    // Still failing, so the incident stays open long enough to be announced.
    await env.DB.prepare(
      "UPDATE destinations SET failing_since = ? WHERE id = ?",
    )
      .bind(Date.now(), destination)
      .run();
    const broken = { ...env, ALERT_WEBHOOK_URL: "http://alerts.test/broken" };
    let now = Date.now();
    await env.DB.prepare(
      "INSERT INTO incidents (id, destination_id, opened_at, alert_next_at) VALUES (?, ?, ?, ?)",
    )
      .bind(`inc-${destination}`, destination, now, now + HOUR)
      .run();
    for (let i = 0; i < 7; i++)
      await reconcile(broken, destination, (now += 2 * HOUR));
    expect((await incidentsFor(destination))[0]).toMatchObject({
      alert_state: "failed",
      alert_attempts: 5,
    });
  });
});

describe("replay", () => {
  it("creates one batch per idempotency key, even when clicked twice", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "ok");
    await emit(source);
    await until(all(destination, "succeeded"));
    const [original] = await deliveries(destination);

    const key = `resend-${destination}`;
    const [first, second] = await Promise.all(
      [1, 2].map(() =>
        api(`/deliveries/${original!.id}/replay`, { idempotencyKey: key }),
      ),
    );
    const created = [
      await first!.json<{ created: number }>(),
      await second!.json<{ created: number }>(),
    ].map((r) => r.created);
    expect(created.sort()).toEqual([0, 1]);
    await until(
      async () =>
        (await statuses(destination)).filter((s) => s === "succeeded")
          .length === 2,
    );
  });
});

describe("finding what happened", () => {
  it("looks up a customer by exact email or ID", async () => {
    const source = await addSource("stripe");
    const customer = `cus_${source.id}`;
    const address = `${source.id}@example.com`;
    await emit(source, "a", {
      data: { object: { customer, customer_email: address } },
    });
    await emit(source, "b", { data: { object: { customer: "cus_other" } } });
    const find = async (term: string) =>
      (await eventsFor(`customer=${encodeURIComponent(term)}`)).events.length;

    expect(await find(customer)).toBe(1);
    expect(await find(address.toUpperCase())).toBe(1);
    expect(await find(customer.slice(0, -1))).toBe(0);
  });

  it("filters by status and destination, 10 to a page", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "ok");
    for (let i = 0; i < 15; i++) await emit(source);
    await until(all(destination, "succeeded"));
    const first = await eventsFor(`destination=${destination}&status=sent`);
    const rest = await eventsFor(
      `destination=${destination}&before=${first.next}`,
    );
    expect([first.events.length, rest.events.length]).toEqual([10, 5]);
    expect(
      new Set([...first.events, ...rest.events].map((e) => e.id)).size,
    ).toBe(15);
  });

  it("puts each problem on the home screen with who it affects", async () => {
    const source = await addSource("stripe");
    const destination = await addDestination([source], "fail");
    await emit(source, "known", {
      data: {
        object: { customer: "cus_home", customer_email: "home@example.com" },
      },
    });
    await emit(source, "unknown");
    await drain(destination);
    await age(destination, 2 * 60_000);
    await probe(destination, 1);

    const home = await (await api("/home")).json<Home>();
    const problem = home.problems.find((p) => p.destination_id === destination);
    expect(problem).toMatchObject({
      affected: 2,
      waiting: 2,
      needs_action: 0,
      failure: { status: 500 },
    });
    expect(problem!.by_source).toEqual([
      { source: source.id, records: 1, unidentified: 1, repositories: 0 },
    ]);
    expect(problem!.top).toEqual([
      expect.objectContaining({ who: "home@example.com", count: 1 }),
    ]);
  });

  it("does not call an event missing while it is only being sent again", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "ok");
    await emit(source, "again", {
      repository: { full_name: "example-store/again" },
    });
    await until(all(destination, "succeeded"));
    await api(`/destinations/${destination}/paused`, { paused: true });
    const [delivery] = await deliveries(destination);
    await api(`/deliveries/${delivery!.id}/replay`, {
      idempotencyKey: "send-again-1",
    });

    const list = await eventsFor("customer=example-store%2Fagain");
    expect(list.events[0]).toMatchObject({ waiting: 1, not_received_by: null });
  });

  it("pauses and resumes a destination", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "ok");
    await api(`/destinations/${destination}/paused`, { paused: true });
    await emit(source);
    await drain(destination);
    expect(await statuses(destination)).toEqual(["pending"]);
    await api(`/destinations/${destination}/paused`, { paused: false });
    await until(all(destination, "succeeded"));
  });

  it("needs the access key", async () => {
    expect((await api("/home", undefined, "wrong")).status).toBe(401);
    expect((await api("/events", undefined, "")).status).toBe(401);
    expect((await api("/home")).status).toBe(200);
  });
});
