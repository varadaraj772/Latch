import { describe, expect, it } from "vitest";
import { hmac } from "../src/crypto";
import {
  addDestination,
  addSource,
  api,
  deliveries,
  drain,
  emit,
  makeDue,
  setMode,
  until,
} from "./helpers";

type Sent = Record<string, string>;

describe("webhook-id", () => {
  it("is the same on every retry and on each Send again, and is what gets signed", async () => {
    const source = await addSource();
    const app = await addDestination([source], "fail");
    const body = '{"id":"same-id","type":"test.event"}';
    const { id: eventId } = await (
      await emit(source, "same-id")
    ).json<{ id: string }>();
    const sent = async () =>
      (await (await fetch("http://receiver.test/log")).json<Sent[]>()).filter(
        (s) => s["latch-event-id"] === eventId,
      );
    const settled = async (tries: number) => {
      await until(async () => {
        await makeDue(app);
        await drain(app);
        return (await sent()).length >= tries;
      });
    };

    await settled(2);
    await setMode(app, "ok");
    await until(async () => {
      await makeDue(app);
      await drain(app);
      return (await deliveries(app))[0]!.status === "succeeded";
    });
    const first = (await deliveries(app))[0]!.id;
    for (let i = 0; i < 2; i++) {
      // Send again, then again from the resend.
      const latest = (await deliveries(app)).sort(
        (a, b) => b.created_at - a.created_at,
      )[0]!.id;
      await api(`/deliveries/${latest}/replay`, {
        idempotencyKey: crypto.randomUUID(),
      });
      await until(async () => {
        await drain(app);
        return (await deliveries(app)).every((d) => d.status === "succeeded");
      });
    }

    const all = await sent();
    expect(all.length).toBeGreaterThanOrEqual(5);
    expect(new Set(all.map((s) => s["webhook-id"]))).toEqual(new Set([first]));
    expect((await deliveries(app)).length).toBe(3);
    const last = all.at(-1)!;
    expect(last["webhook-signature"]).toBe(
      `v1,${await hmac("whsec-test", `${first}.${last["webhook-timestamp"]}.${body}`, "base64")}`,
    );
  });
});
