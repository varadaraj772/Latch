import { beforeEach, describe, expect, it } from "vitest";
import type { Home, Outage } from "../src/api-types";
import { GAP_MS, watch } from "../src/outages";
import { addSource, api, env, sentAlerts } from "./helpers";

const MINUTE = 60_000;
const keyed = (key: string) => ({ ...env, STRIPE_API_KEY: key });
const outages = async () => (await (await api("/home")).json<Home>()).outages;
const only = async (): Promise<Outage> => {
  const found = await outages();
  expect(found).toHaveLength(1);
  return found[0]!;
};
/** A run, then nothing for twenty minutes, then another run. */
async function gap(where: typeof env) {
  const now = Date.now();
  await watch(where, now - 20 * MINUTE);
  await watch(where, now);
  return now;
}

/** The channel is shared with other test files, so only these alerts are counted. */
const outageAlerts = async () =>
  (await sentAlerts()).filter((text) => text.includes("may have been down"));

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM heartbeat"),
    env.DB.prepare("DELETE FROM outages"),
  ]);
});

describe("noticing that Latch may have been down", () => {
  it("raises no alarm on the first run or after a short gap", async () => {
    const before = (await outageAlerts()).length;
    const now = Date.now();
    await watch(env, now - GAP_MS - MINUTE);
    await watch(env, now - MINUTE - 1);
    await watch(env, now);
    expect(await outages()).toEqual([]);
    expect(await outageAlerts()).toHaveLength(before);
  });

  it("saves the window, alerts once, and shows it until dismissed", async () => {
    const before = (await outageAlerts()).length;
    const now = await gap(env);
    await watch(env, now + MINUTE);
    await watch(env, now + 2 * MINUTE);

    const outage = await only();
    expect(outage).toMatchObject({
      started_at: now - 20 * MINUTE,
      ended_at: now,
      stripe_missing: null,
      alert_state: "sent",
    });
    const sent = (await outageAlerts()).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("may be missing");
    expect(sent[0]).toContain("Stripe has not been checked");

    expect((await api(`/outages/${outage.id}/dismiss`, {})).status).toBe(200);
    expect(await outages()).toEqual([]);
    expect((await api("/outages/nothing/dismiss", {})).status).toBe(404);
  });

  it("counts what Stripe has that Latch does not, and imports nothing", async () => {
    await addSource("stripe");
    const saved = async () =>
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first<{
        n: number;
      }>())!.n;
    const events = await saved();
    const before = (await outageAlerts()).length;
    await gap(keyed("rk_test_fake"));

    expect(await only()).toMatchObject({
      stripe_missing: 250,
      stripe_more: 0,
    });
    expect(await saved()).toBe(events);
    const [alert] = (await outageAlerts()).slice(before);
    expect(alert).toContain("\n• Stripe: 250 events may be missing\n");
    expect(alert).toContain("Nothing has been imported");
  });

  it("says Stripe was not checked when the check fails, and still alerts", async () => {
    await addSource("stripe");
    const before = (await outageAlerts()).length;
    await gap(keyed("rk_test_status401"));

    expect(await only()).toMatchObject({
      stripe_missing: null,
      stripe_checked_at: null,
      alert_state: "sent",
    });
    const sent = (await outageAlerts()).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Stripe has not been checked");
    expect(sent[0]).not.toContain("rk_test");
  });
});
