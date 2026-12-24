import { describe, expect, it, vi } from "vitest";
import type { StripeImport, StripePreview } from "../src/api-types";
import { importPage, preview, stripeKey, type Window } from "../src/stripe";
import {
  addDestination,
  addSource,
  api,
  deliveries,
  env,
  until,
} from "./helpers";

const HOUR = 3_600_000;
const window = (practice = false, hours = 6): Window => ({
  practice,
  from: Date.now() - hours * HOUR,
  to: Date.now(),
});
const keyed = (key = "rk_test_fake") => ({ ...env, STRIPE_API_KEY: key });
const later = () => {};

async function stripeSource() {
  // Retire earlier tests' sources, so the check picks this one.
  await env.DB.prepare(
    "UPDATE sources SET removed_at = 1 WHERE provider = 'stripe'",
  ).run();
  const source = await addSource("stripe");
  // The check uses the first Stripe source.
  await env.DB.prepare("UPDATE sources SET id = ? WHERE id = ?")
    .bind(`0-${source.id}`, source.id)
    .run();
  return { ...source, id: `0-${source.id}` };
}

const count = async (like: string) =>
  (await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM events WHERE provider_event_id LIKE ?",
  )
    .bind(like)
    .first<{ n: number }>())!.n;

async function importAll(where: typeof env, asked: Window, types: string[]) {
  const total = { imported: 0, had: 0, requests: 0 };
  let after: string | undefined;
  do {
    const page: StripeImport = await importPage(
      where,
      later,
      { ...asked, after },
      types,
    );
    total.imported += page.imported;
    total.had += page.had;
    total.requests++;
    after = page.next ?? undefined;
  } while (after);
  return total;
}

describe("checking Stripe for missed events", () => {
  it("walks every page, imports only what is missing, and twice makes no duplicates", async () => {
    await stripeSource();
    const asked = window();
    const types = ["payment_intent.succeeded", "invoice.paid"];
    let after: string | undefined;
    let listed = 0;
    let pages = 0;
    do {
      const page: StripePreview = await preview(keyed(), { ...asked, after });
      listed += page.listed;
      pages++;
      after = page.next ?? undefined;
    } while (after);
    expect([listed, pages]).toEqual([250, 3]);
    expect(await count("evt_fake_%")).toBe(0);

    expect(await importAll(keyed(), asked, ["invoice.paid"])).toMatchObject({
      imported: 125,
      had: 0,
      requests: 25,
    });
    expect(await importAll(keyed(), asked, types)).toMatchObject({
      imported: 125,
      had: 125,
    });
    expect(await importAll(keyed(), asked, types)).toMatchObject({
      imported: 0,
      had: 250,
    });
    expect(await count("evt_fake_%")).toBe(250);
    const dup = await env.DB.prepare(
      "SELECT MAX(duplicate_count) AS n FROM events WHERE provider_event_id LIKE 'evt_fake_%'",
    ).first<{ n: number }>();
    expect(dup!.n).toBe(0);
  });

  it("imports practice events by the same path, delivering only to practice apps", async () => {
    const source = await stripeSource();
    const pretend = await addDestination([source], "ok");
    const real = await addDestination([source], "ok");
    await env.DB.prepare(
      "UPDATE destinations SET kind = 'http', url = 'https://real.example/' WHERE id = ?",
    )
      .bind(real)
      .run();
    const asked = window(true);
    const types = [
      "payment_intent.succeeded",
      "invoice.paid",
      "charge.refunded",
    ];
    const first = await preview(env, asked);
    expect(first.missing.length).toBe(first.listed);
    expect(first.listed).toBeGreaterThanOrEqual(18);

    const done = await importAll(env, asked, types);
    expect(done.imported).toBe(first.listed);
    expect((await preview(env, asked)).missing).toHaveLength(0);
    expect((await importAll(env, asked, types)).imported).toBe(0);
    await until(async () =>
      (await deliveries(pretend)).every((d) => d.status === "succeeded"),
    );
    expect(await deliveries(pretend)).toHaveLength(done.imported);
    expect(await deliveries(real)).toHaveLength(0);
  });

  it.each([
    [401, "did not accept the key"],
    [403, "not allowed to read events"],
    [429, "slow down"],
    [500, "code 500"],
  ])(
    "explains a %i from Stripe without quoting the key",
    async (status, words) => {
      await stripeSource();
      const logged: unknown[] = [];
      const spy = vi
        .spyOn(console, "warn")
        .mockImplementation((...args: unknown[]) => void logged.push(...args));
      const key = `rk_test_status${status}_secretpart`;
      const failure = await preview(keyed(key), window()).then(
        () => "",
        (error: Error) => error.message,
      );
      spy.mockRestore();
      expect(failure).toContain(words);
      expect(`${failure} ${logged.join(" ")}`).not.toContain("secretpart");
    },
  );

  it("uses nothing but a restricted test or sandbox key, and refuses windows Stripe cannot answer", async () => {
    for (const key of ["rk_test_abc", "rkcs_test_abc"])
      expect(stripeKey({ ...env, STRIPE_API_KEY: key })).toBe(key);
    for (const key of [
      undefined,
      "",
      "sk_test_abc",
      "sk_live_abc",
      "rk_live_abc",
      "rkcs_live_abc",
      "pk_test_abc",
      "xrk_test_abc",
    ])
      expect(stripeKey({ ...env, STRIPE_API_KEY: key })).toBeNull();
    const bad = [
      { practice: true, from: Date.now(), to: Date.now() - HOUR },
      { practice: true, from: Date.now() - 31 * 24 * HOUR, to: Date.now() },
      { practice: true, from: Date.now(), to: Date.now() + HOUR },
    ];
    for (const body of bad)
      expect((await api("/stripe-check/preview", body)).status).toBe(400);
    // No key in tests: the real mode says so, and does not sign her out.
    const response = await api("/stripe-check/preview", window());
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("No Stripe test key");
    expect((await api("/stripe-check/import", {}, "wrong")).status).toBe(401);
  });
});
