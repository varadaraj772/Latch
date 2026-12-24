/**
 * One object per destination sends that destination's deliveries, so a hanging
 * destination only ever occupies itself. It holds no delivery data: D1 does.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { reconcile } from "./incidents";
import { PROBE_AFTER, PROFILES, allowedInFlight } from "./retry";
import { send } from "./send";
import * as store from "./store";

const MAX_RUN_MS = 5 * 60_000;

export class Destination extends DurableObject<Env> {
  private running: Promise<void> | undefined;
  private dirty = false;
  private poke: () => void = () => {};

  /** Called after new work is committed, and by the sweeper. */
  async wake(destinationId: string): Promise<void> {
    if (!(await this.ctx.storage.get("id")))
      await this.ctx.storage.put("id", destinationId);
    this.dirty = true;
    this.poke();
    await this.ctx.storage.setAlarm(Date.now());
  }

  override async alarm(): Promise<void> {
    const id = await this.ctx.storage.get<string>("id");
    if (id) await this.drain(id);
  }

  /** Sends everything that is due, then sets the alarm for what comes next. */
  drain(destinationId: string): Promise<void> {
    this.dirty = true;
    this.poke();
    this.running ??= this.loop(destinationId).finally(
      () => (this.running = undefined),
    );
    return this.running;
  }

  private async loop(id: string): Promise<void> {
    const db = this.env.DB;
    const timeoutMs = Number(this.env.REQUEST_TIMEOUT_MS);
    const leaseMs = timeoutMs + 20_000;
    const startedAt = Date.now();
    const active = new Set<Promise<void>>();

    for (;;) {
      this.dirty = false;
      const poked = new Promise<void>((resolve) => (this.poke = resolve));
      const destination = await store.getDestination(db, id);
      if (destination && Date.now() - startedAt < MAX_RUN_MS) {
        const profile = PROFILES[destination.retry_profile];
        const now = Date.now();
        await store.reclaimExpired(db, id, profile, now);
        if (!destination.paused) {
          await store.expireHeld(db, destination, profile, now);
          const limit = allowedInFlight(destination, now);
          const free = limit - active.size;
          for (const deliveryId of free > 0
            ? await store.dueDeliveries(db, id, free, now)
            : []) {
            const claimedAt = Date.now();
            const probe = destination.consecutive_failures >= PROBE_AFTER;
            const claimed = await store.claim(
              db,
              id,
              deliveryId,
              limit,
              leaseMs,
              claimedAt,
              probe,
            );
            if (!claimed) break;
            const job: Promise<void> = this.attempt(
              destination,
              claimed,
              claimedAt,
              timeoutMs,
            )
              // A failed write leaves the lease to expire; the delivery is retried.
              .catch((cause) =>
                console.error(
                  `Attempt on ${claimed.deliveryId} was not recorded`,
                  cause,
                ),
              )
              .finally(() => active.delete(job));
            active.add(job);
          }
        }
        // Opens, files and resolves this destination's incident, and sends its alert.
        await reconcile(this.env, id).catch((cause) =>
          console.error(`Incident check failed for ${id}`, cause),
        );
      }
      if (active.size > 0) {
        await Promise.race([...active, poked]);
        continue;
      }
      if (this.dirty && Date.now() - startedAt < MAX_RUN_MS) continue;
      await this.schedule(id);
      if (!this.dirty || Date.now() - startedAt >= MAX_RUN_MS) return;
    }
  }

  private async attempt(
    destination: store.DestinationRow,
    claimed: store.Claim,
    startedAt: number,
    timeoutMs: number,
  ) {
    const url =
      destination.kind === "simulator"
        ? `${this.env.SINK_URL}/receive?mode=${destination.sim_mode}`
        : destination.url;
    const sent = await send(
      {
        url,
        signingSecret: destination.signing_secret,
        deliveryId: claimed.deliveryId,
        eventId: claimed.eventId,
        attempt: claimed.attempt,
        type: claimed.type,
        contentType: claimed.contentType,
        body: claimed.body,
      },
      timeoutMs,
    );
    const profile = PROFILES[destination.retry_profile];
    await store.record(
      this.env.DB,
      destination.id,
      claimed,
      sent,
      profile,
      startedAt,
      Date.now(),
    );
  }

  private async schedule(id: string): Promise<void> {
    const destination = await store.getDestination(this.env.DB, id);
    const next =
      destination && !destination.paused
        ? await store.nextWakeAt(this.env.DB, id)
        : null;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1_000));
  }
}
