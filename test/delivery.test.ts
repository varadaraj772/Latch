import { abortAllDurableObjects } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sweep } from "../src/sweeper";
import {
  addDestination, addSource, attempts, deliveries, drain, emit, env, makeDue, setMode, until,
} from "./helpers";

const statuses = async (destination: string) => (await deliveries(destination)).map((d) => d.status);
const all = (destination: string, status: string) => async () => {
  const list = await statuses(destination);
  return list.length > 0 && list.every((s) => s === status);
};

/** Largest number of requests to a destination that were open at the same moment. */
async function peakConcurrency(destination: string) {
  const list = await attempts(destination);
  return Math.max(
    ...list.map((a) => list.filter((b) => b.started_at <= a.started_at && (b.finished_at ?? Infinity) > a.started_at).length),
  );
}

describe("delivery", () => {
  it("gives each destination its own outcome and records what came back", async () => {
    const source = await addSource();
    const healthy = await addDestination([source], "ok");
    const failing = await addDestination([source], "fail");
    await emit(source);
    await Promise.all([drain(healthy), drain(failing)]);

    expect(await statuses(healthy)).toEqual(["succeeded"]);
    expect(await statuses(failing)).toEqual(["pending"]);
    expect((await attempts(failing))[0]).toMatchObject({
      number: 1, outcome: "http_error", http_status: 500, response_snippet: "receiver: fail",
    });
  });

  it("recovers by itself after a temporary outage", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "fail");
    for (let i = 0; i < 6; i++) await emit(source);
    await drain(destination);
    expect(await statuses(destination)).not.toContain("succeeded");

    await setMode(destination, "ok");
    await makeDue(destination);
    await drain(destination);
    await until(all(destination, "succeeded"));
    expect(await statuses(destination)).toHaveLength(6);
  });

  it("marks a delivery dead after its last attempt, keeping every attempt", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "fail");
    await emit(source);
    for (let i = 0; i < 5; i++) {
      await drain(destination);
      await makeDue(destination);
    }
    await until(all(destination, "dead"));
    expect((await deliveries(destination))[0]).toMatchObject({ attempt_count: 5, dead_reason: "attempts_exhausted" });
    expect((await attempts(destination)).map((a) => a.number)).toEqual([1, 2, 3, 4, 5]);
  });

  it("sends one request at a time to a destination that keeps failing", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "hang");
    for (let i = 0; i < 12; i++) await emit(source);
    await drain(destination);
    const before = (await attempts(destination)).length;
    expect(before).toBeLessThanOrEqual(3);

    await makeDue(destination);
    await drain(destination);
    expect((await attempts(destination)).length).toBe(before + 1);
  });

  it("gives up on held deliveries once the destination has failed for the whole window", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "fail");
    for (let i = 0; i < 10; i++) await emit(source);
    await drain(destination);
    await env.DB.batch([
      env.DB.prepare("UPDATE destinations SET failing_since = 0 WHERE id = ?").bind(destination),
      env.DB.prepare("UPDATE deliveries SET created_at = 0 WHERE destination_id = ?").bind(destination),
    ]);
    await drain(destination);
    await until(all(destination, "dead"));
    expect((await deliveries(destination)).some((d) => d.dead_reason === "destination_unavailable")).toBe(true);
  });

  it("delivers to a healthy destination promptly while another hangs", async () => {
    const source = await addSource();
    const hanging = await addDestination([source], "hang");
    const healthy = await addDestination([source], "ok");
    await Promise.all(Array.from({ length: 30 }, () => emit(source)));
    await until(all(healthy, "succeeded"));

    const latencies = (await deliveries(healthy)).map((d) => d.completed_at! - d.created_at).sort((a, b) => a - b);
    expect(latencies).toHaveLength(30);
    expect(latencies[Math.ceil(30 * 0.95) - 1]).toBeLessThan(5_000);
    expect(await statuses(hanging)).not.toContain("succeeded");
  });

  it("never has more than three requests open to one destination", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "slow");
    await Promise.all(Array.from({ length: 12 }, () => emit(source)));
    await until(all(destination, "succeeded"));
    expect(await peakConcurrency(destination)).toBe(3);
  });
});

describe("recovery", () => {
  it("sweeps up a delivery whose destination was never woken", async () => {
    const source = await addSource();
    const destination = await addDestination([], "ok");
    await emit(source);
    const event = await env.DB.prepare("SELECT id FROM events WHERE source_id = ?").bind(source.id).first<{ id: string }>();
    await env.DB.prepare(
      `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       VALUES (?, ?, ?, 'pending', 0, ?)`,
    ).bind(crypto.randomUUID(), event!.id, destination, Date.now()).run();

    expect(await sweep(env)).toContain(destination);
    await until(all(destination, "succeeded"));
  });

  it("retries a delivery whose object restarted in the middle of the request", async () => {
    const source = await addSource();
    const destination = await addDestination([source], "slow");
    await emit(source);
    await until(async () => (await statuses(destination))[0] === "in_flight");
    await abortAllDurableObjects();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await statuses(destination)).toEqual(["in_flight"]);

    await env.DB.prepare("UPDATE deliveries SET lease_expires_at = 0 WHERE destination_id = ?").bind(destination).run();
    expect(await sweep(env)).toContain(destination);
    await until(all(destination, "succeeded"));
    expect((await attempts(destination)).map((a) => a.outcome)).toEqual(["unknown", "succeeded"]);
  });
});
