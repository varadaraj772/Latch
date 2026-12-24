/** What one probe and one sweep cost in D1 rows while 1,000 deliveries are held. */
import { describe, expect, it } from "vitest";
import { reconcile } from "../src/incidents";
import { PROFILES } from "../src/retry";
import * as store from "../src/store";
import { sweep } from "../src/sweeper";
import { addDestination, addSource, emit, env, metered } from "./helpers";

describe("free tier cost of holding deliveries", () => {
  it("does not grow with the number held", async () => {
    const source = await addSource();
    const destination = await addDestination([], "fail", "standard");
    await emit(source);
    const { id: eventId } = (await env.DB.prepare(
      "SELECT id FROM events WHERE source_id = ?",
    )
      .bind(source.id)
      .first<{ id: string }>())!;
    const now = Date.now();
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
       INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       SELECT ?1 || '-' || i, ?2, ?1, 'pending', ?3 - i, ?3 - i FROM n`,
    )
      .bind(destination, eventId, now)
      .run();
    await env.DB.prepare(
      "UPDATE destinations SET consecutive_failures = 5, failing_since = ? WHERE id = ?",
    )
      .bind(now - 3_600_000, destination)
      .run();
    await reconcile(env, destination); // opens the incident and files the 1,000, once

    const probe = metered(env.DB);
    const profile = PROFILES.standard;
    await store.reclaimExpired(probe.db, destination, profile, now);
    const row = (await store.getDestination(probe.db, destination))!;
    await store.expireHeld(probe.db, row, profile, now);
    const [due] = await store.dueDeliveries(probe.db, destination, 1, now);
    const claimed = (await store.claim(
      probe.db,
      destination,
      due!,
      1,
      30_000,
      now,
      true,
    ))!;
    await store.record(
      probe.db,
      destination,
      claimed,
      { outcome: "http_error", status: 500, error: "500", snippet: "" },
      profile,
      now,
      now,
    );
    await reconcile({ ...env, DB: probe.db }, destination);
    await store.nextWakeAt(probe.db, destination);

    const sweeping = metered(env.DB);
    await sweep({ ...env, DB: sweeping.db });

    console.log(
      "ONE PROBE",
      probe.total,
      "ONE SWEEP (all destinations in this file)",
      sweeping.total,
    );
    expect(probe.total.read).toBeLessThan(100);
    expect(probe.total.written).toBeLessThan(30);
    expect(sweeping.total.read).toBeLessThan(100);
  });

  it("writes a bounded number of rows for each ordinary delivery", async () => {
    const source = await addSource();
    const destination = await addDestination([], "ok", "standard");
    await emit(source);
    const { id: eventId } = (await env.DB.prepare(
      "SELECT id FROM events WHERE source_id = ?",
    )
      .bind(source.id)
      .first<{ id: string }>())!;
    const now = Date.now();

    const one = metered(env.DB);
    await one.db
      .prepare(
        `INSERT INTO deliveries (id, event_id, destination_id, status, next_attempt_at, created_at)
       VALUES (?1, ?2, ?3, 'pending', ?4, ?4)`,
      )
      .bind(`${destination}-1`, eventId, destination, now)
      .run();
    const claimed = (await store.claim(
      one.db,
      destination,
      `${destination}-1`,
      3,
      30_000,
      now,
      false,
    ))!;
    await store.record(
      one.db,
      destination,
      claimed,
      { outcome: "succeeded", status: 200, error: null, snippet: "" },
      PROFILES.standard,
      now,
      now,
    );

    console.log("ONE DELIVERY", one.total);
    expect(one.total.written).toBeLessThan(30);
  });
});
