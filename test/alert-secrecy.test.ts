/** The alert webhook address is a secret: it must never be stored, returned or logged. */
import { describe, expect, it, vi } from "vitest";
import { reconcile } from "../src/incidents";
import { addDestination, api, env, incidentsFor } from "./helpers";

const SECRET = "T000-B000-very-secret-token";

describe("alert webhook secrecy", () => {
  it.each([
    ["an address fetch cannot parse", `https//hooks.example/${SECRET}`],
    ["a scheme fetch refuses", `slack://hooks.example/${SECRET}`],
    [
      "a webhook that answers with an error",
      `http://alerts.test/${SECRET}/broken`,
    ],
  ])("keeps %s out of storage, the API and the logs", async (_, url) => {
    const logged: unknown[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) =>
        vi
          .spyOn(console, level)
          .mockImplementation(
            (...args: unknown[]) => void logged.push(...args),
          ),
    );
    const destination = await addDestination([], "ok");
    // Still failing, so the incident stays open long enough to be announced.
    await env.DB.prepare(
      "UPDATE destinations SET failing_since = ? WHERE id = ?",
    )
      .bind(Date.now(), destination)
      .run();
    const id = `inc-${destination}`;
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO incidents (id, destination_id, opened_at, alert_next_at) VALUES (?, ?, ?, ?)",
    )
      .bind(id, destination, now, now)
      .run();

    await reconcile({ ...env, ALERT_WEBHOOK_URL: url }, destination, now);
    spies.forEach((spy) => spy.mockRestore());

    const [stored] = await incidentsFor(destination);
    expect(stored!.alert_attempts).toBe(1);
    expect(stored!.alert_error).toMatch(/^(http_\d{3}|[A-Za-z]*Error)$/);
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    expect(await (await api(`/incidents/${id}`)).text()).not.toContain(SECRET);
    expect(
      logged
        .map((entry) => String(entry instanceof Error ? entry.stack : entry))
        .join("\n"),
    ).not.toContain(SECRET);
  });
});
