import { describe, expect, it } from "vitest";
import { PROFILES, allowedInFlight, backoffMs } from "../src/retry";

const delays = (random: number) => {
  const profile = PROFILES.standard;
  return Array.from({ length: profile.maxAttempts - 1 }, (_, i) =>
    backoffMs(profile, i + 1, random),
  );
};

describe("retry schedule", () => {
  it("outlasts a 20 minute outage even with the shortest jitter", () => {
    expect(delays(0).reduce((a, b) => a + b)).toBeGreaterThan(20 * 60_000);
  });

  it("never leaves more than 10 minutes between attempts", () => {
    expect(Math.max(...delays(1))).toBe(10 * 60_000);
  });
});

describe("probe mode", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const healthy = {
    consecutive_failures: 0,
    probe_at: null,
    hung_day: null,
    hung_ms: 0,
  };

  it("limits failing and over-budget destinations to one request", () => {
    expect(allowedInFlight(healthy, now)).toBe(3);
    expect(allowedInFlight({ ...healthy, consecutive_failures: 1 }, now)).toBe(
      2,
    );
    expect(allowedInFlight({ ...healthy, consecutive_failures: 3 }, now)).toBe(
      1,
    );
    expect(
      allowedInFlight(
        { ...healthy, hung_day: "2026-12-24", hung_ms: 3_600_000 },
        now,
      ),
    ).toBe(1);
    expect(
      allowedInFlight(
        { ...healthy, hung_day: "2026-12-23", hung_ms: 3_600_000 },
        now,
      ),
    ).toBe(3);
  });

  it("sends nothing before the next probe time", () => {
    expect(allowedInFlight({ ...healthy, probe_at: now + 1 }, now)).toBe(0);
  });
});
