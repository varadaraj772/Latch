/** Retry timing and the "probe mode" rules that protect the Durable Object allowance. */
export interface RetryProfile {
  baseMs: number;
  factor: number;
  capMs: number;
  maxAttempts: number;
  /** While a destination is failing, deliveries are held this long before they are given up. */
  holdMs: number;
  /** An incident opens once a destination has failed this long without one success. */
  incidentAfterMs: number;
  probeBaseMs: number;
  probeCapMs: number;
}

export const PROFILES: Record<"standard" | "fast", RetryProfile> = {
  standard: {
    baseMs: 10_000,
    factor: 3,
    capMs: 600_000,
    maxAttempts: 10,
    holdMs: 24 * 3_600_000,
    incidentAfterMs: 15 * 60_000,
    probeBaseMs: 30_000,
    probeCapMs: 300_000,
  },
  fast: {
    baseMs: 2_000,
    factor: 2,
    capMs: 10_000,
    maxAttempts: 5,
    holdMs: 5 * 60_000,
    incidentAfterMs: 60_000,
    probeBaseMs: 5_000,
    probeCapMs: 20_000,
  },
};

/** Deliveries one destination may have in flight while it is healthy. */
const MAX_IN_FLIGHT = 3;
/** Consecutive failures after which a destination is only probed, on a growing interval. */
export const PROBE_AFTER = 3;
/** Timed-out request time per day after which a destination stays at one request at a time. */
export const HUNG_BUDGET_MS = 3_600_000;

/** Exponential backoff with equal jitter: between half and all of the nominal delay. */
export function backoffMs(
  profile: RetryProfile,
  attempt: number,
  random = Math.random(),
): number {
  const nominal = Math.min(
    profile.capMs,
    profile.baseMs * profile.factor ** (attempt - 1),
  );
  return Math.round(nominal / 2 + (random * nominal) / 2);
}

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export interface Health {
  consecutive_failures: number;
  probe_at: number | null;
  hung_day: string | null;
  hung_ms: number;
}

/** How many deliveries may be in flight to a destination right now. */
export function allowedInFlight(health: Health, now: number): number {
  if (health.probe_at !== null && health.probe_at > now) return 0;
  const overBudget =
    health.hung_day === utcDay(now) && health.hung_ms >= HUNG_BUDGET_MS;
  if (overBudget) return 1;
  // The limit shrinks with each failure, so a freed slot is not refilled on the way to probe mode.
  return Math.max(1, MAX_IN_FLIGHT - health.consecutive_failures);
}
