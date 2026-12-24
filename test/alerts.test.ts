import { describe, expect, it } from "vitest";
import { alerts } from "../src/alerts";
import type { Home } from "../src/api-types";
import { reconcile } from "../src/incidents";
import { addDestination, api, env } from "./helpers";

const SECRET = "T000-B000-very-secret-token";

/** A destination that has been failing long enough to be announced. */
async function failing() {
  const app = await addDestination([], "ok");
  await env.DB.prepare("UPDATE destinations SET failing_since = ? WHERE id = ?")
    .bind(Date.now() - 120_000, app)
    .run();
  return app;
}

const record = async (app: string) =>
  (await alerts(env.DB, 100)).find((a) => a.app === app)!;

describe("the alert as the app shows it", () => {
  it("gives the time it was sent and its exact text, then the all-clear", async () => {
    const app = await failing();
    await reconcile(env, app);
    const sent = await record(app);
    expect(sent.alert).toMatchObject({ state: "sent", reason: null });
    expect(sent.alert.sent_at).toBeGreaterThan(0);
    expect(sent.alert.text).toContain(`${app} is failing`);
    expect(sent.all_clear).toBeNull();

    await env.DB.prepare(
      "UPDATE destinations SET failing_since = NULL WHERE id = ?",
    )
      .bind(app)
      .run();
    await reconcile(env, app);
    const over = await record(app);
    expect(over.resolved_at).toBeGreaterThan(0);
    expect(over.all_clear).toMatchObject({ state: "sent" });
    expect(over.all_clear!.sent_at).toBeGreaterThan(0);
    expect(over.all_clear!.text).toContain("is working again");

    const home = await (await api("/home")).json<Home>();
    expect(home.alert_channel).toBe(true);
    expect(home.alerts.some((a) => a.incident_id === sent.incident_id)).toBe(
      true,
    );
  });

  it("says why it was not sent, without the channel's address", async () => {
    const app = await failing();
    await reconcile(
      { ...env, ALERT_WEBHOOK_URL: `http://alerts.test/${SECRET}/broken` },
      app,
    );
    const { alert } = await record(app);
    expect(alert).toMatchObject({
      state: "waiting",
      tries: 1,
      reason: "the alert channel answered with an error (code 500)",
    });
    expect(alert.next_try_at).toBeGreaterThan(Date.now());
    expect(await (await api("/home")).text()).not.toContain(SECRET);

    await env.DB.prepare(
      "UPDATE destinations SET failing_since = NULL WHERE id = ?",
    )
      .bind(app)
      .run();
    await reconcile(env, app);
    expect((await record(app)).alert.state).toBe("skipped");
  });
});
