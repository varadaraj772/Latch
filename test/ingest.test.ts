import { describe, expect, it } from "vitest";
import { MAX_BODY_BYTES } from "../src/ingest";
import {
  addDestination,
  addSource,
  deliveries,
  emit,
  env,
  post,
  signedHeaders,
} from "./helpers";

const count = async (sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...args)
    .first<{ n: number }>())!.n;
const eventsFor = (sourceId: string) =>
  count("SELECT COUNT(*) AS n FROM events WHERE source_id = ?", sourceId);

describe("ingestion", () => {
  it.each(["stripe", "shopify", "github", "generic"] as const)(
    "accepts a signed %s event",
    async (provider) => {
      const source = await addSource(provider);
      const response = await emit(source);
      expect(response.status).toBe(202);
      expect(await eventsFor(source.id)).toBe(1);
    },
  );

  it.each(["stripe", "shopify", "github", "generic"] as const)(
    "rejects a %s event whose body was altered, and counts it",
    async (provider) => {
      const source = await addSource(provider);
      const headers = await signedHeaders(provider, '{"amount":1}', "evt-1");
      const response = await post(source, '{"amount":100}', headers);
      expect(response.status).toBe(401);
      expect(await eventsFor(source.id)).toBe(0);
      expect(
        await count(
          "SELECT SUM(count) AS n FROM ingest_rejections WHERE source_id = ?",
          source.id,
        ),
      ).toBe(1);
    },
  );

  it("commits one delivery per routed destination before answering", async () => {
    const source = await addSource();
    const first = await addDestination([source]);
    const second = await addDestination([source]);
    const response = await emit(source);
    expect(await response.json()).toMatchObject({ deliveries: 2 });
    expect(await deliveries(first)).toHaveLength(1);
    expect(await deliveries(second)).toHaveLength(1);
  });

  it("keeps an event that no destination subscribes to", async () => {
    const source = await addSource();
    const response = await emit(source);
    expect(response.status).toBe(202);
    expect(await eventsFor(source.id)).toBe(1);
  });

  it("records a repeated event once, even when the copies arrive together", async () => {
    const source = await addSource();
    const destination = await addDestination([source]);
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => emit(source, "same-event")),
    );
    const ids = await Promise.all(
      responses.map(async (r) => (await r.json<{ id: string }>()).id),
    );

    expect(responses.filter((r) => r.status === 202)).toHaveLength(1);
    expect(new Set(ids).size).toBe(1);
    expect(await eventsFor(source.id)).toBe(1);
    expect(await deliveries(destination)).toHaveLength(1);
    expect(
      await count(
        "SELECT duplicate_count AS n FROM events WHERE id = ?",
        ids[0],
      ),
    ).toBe(7);
  });

  it("records all of 100 events sent at once", async () => {
    const source = await addSource();
    const first = await addDestination([source]);
    const second = await addDestination([source]);
    const responses = await Promise.all(
      Array.from({ length: 100 }, () => emit(source)),
    );

    expect(responses.every((r) => r.status === 202)).toBe(true);
    expect(await eventsFor(source.id)).toBe(100);
    expect(await deliveries(first)).toHaveLength(100);
    expect(await deliveries(second)).toHaveLength(100);
  });

  it("refuses a payload over 512 KB", async () => {
    const source = await addSource();
    const response = await post(source, "x".repeat(MAX_BODY_BYTES + 1), {});
    expect(response.status).toBe(413);
    expect(await eventsFor(source.id)).toBe(0);
  });

  it("stores who an event is about, with the email normalised", async () => {
    const source = await addSource("stripe");
    const response = await emit(source, "evt-subject", {
      data: {
        object: {
          object: "checkout.session",
          customer: "cus_123",
          customer_email: " Ada@Example.COM ",
        },
      },
    });
    const { id } = await response.json<{ id: string }>();
    const row = await env.DB.prepare(
      "SELECT subject_kind, subject_id, subject_email FROM events WHERE id = ?",
    )
      .bind(id)
      .first();
    expect(row).toEqual({
      subject_kind: "customer",
      subject_id: "cus_123",
      subject_email: "ada@example.com",
    });
  });
});
