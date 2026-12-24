import { describe, expect, it } from "vitest";
import type { Created, Setup } from "../src/api-types";
import { hmac } from "../src/crypto";
import { unsafeUrl } from "../src/urls";
import {
  addDestination,
  addSource,
  api,
  deliveries,
  env,
  post,
  until,
} from "./helpers";

const OWN = ["latch.test"];

describe("app addresses", () => {
  it.each([
    "http://shop.example.com/hook",
    "ftp://shop.example.com",
    "file:///etc/passwd",
    "shop.example.com",
    "https://user:pass@shop.example.com/",
    "https://shop.example.com:8080/",
    "https://127.0.0.1/",
    "https://127.1/",
    "https://2130706433/",
    "https://0x7f.0.0.1/",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/",
    "https://8.8.8.8/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://localhost/",
    "https://LOCALHOST./",
    "https://shop.localhost/",
    "https://router/",
    "https://db.internal/",
    "https://nas.local/",
    "https://pi.home.arpa/",
    "https://latch.test/in/abc",
    "https://LATCH.test./in/abc",
  ])("refuses %s", (url) =>
    expect(unsafeUrl(url, OWN)).toEqual(expect.any(String)),
  );

  it.each([
    "https://shop.example.com/webhooks?key=1",
    "https://shop.example.com:443/",
    "https://internal.example.com/",
  ])("allows %s", (url) => expect(unsafeUrl(url, OWN)).toBeNull());
});

const setupNow = async () => (await api("/setup")).json<Setup>();

describe("adding apps and sources", () => {
  it("needs the access key", async () => {
    expect((await api("/setup", undefined, "wrong")).status).toBe(401);
    expect((await api("/setup/apps", {}, "wrong")).status).toBe(401);
    expect((await api("/setup/sources", {}, "wrong")).status).toBe(401);
  });

  it("stores nothing for an unsafe address", async () => {
    const source = await addSource();
    const response = await api("/setup/apps", {
      name: "Sneaky",
      url: "https://127.0.0.1/",
      sourceIds: [source.id],
    });
    expect(response.status).toBe(400);
    expect((await setupNow()).apps.some((a) => a.name === "Sneaky")).toBe(
      false,
    );
  });

  it("shows an app's secret once, and never again", async () => {
    const source = await addSource();
    const app = {
      name: "Second shop",
      url: "https://shop.example.com/hook?token=abc123",
      sourceIds: [source.id],
    };
    const response = await api("/setup/apps", app);
    expect(response.status).toBe(201);
    const { secret } = await response.json<Created>();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    for (const path of ["/setup", "/home", "/playground", "/events"]) {
      const text = await (await api(path)).text();
      expect(text).not.toContain(secret);
      expect(text).not.toContain("abc123");
    }
    expect(
      (await setupNow()).apps.find((a) => a.name === "Second shop"),
    ).toMatchObject({
      kind: "http",
      url: "https://shop.example.com/hook",
      sources: source.id,
    });
    expect(
      (await api("/setup/apps", { ...app, name: "second SHOP" })).status,
    ).toBe(409);
  });

  it("adds a signed source whose events reach the chosen app", async () => {
    const app = await addDestination([], "ok");
    const response = await api("/setup/sources", {
      name: "Courier",
      signatureHeader: "X-Courier-Signature",
      encoding: "hex",
      eventIdHeader: "X-Courier-Id",
      appIds: [app],
    });
    expect(response.status).toBe(201);
    const { secret, ingest_url } = await response.json<Created>();
    const source = {
      id: "",
      provider: "generic" as const,
      token: ingest_url!.split("/in/")[1]!,
    };
    const body = '{"parcel":1}';
    const signature = await hmac(secret!, body, "hex");
    const headers = {
      "x-courier-signature": `sha256=${signature}`,
      "x-courier-id": "p-1",
    };
    expect((await post(source, body, headers)).status).toBe(202);
    expect((await post(source, body, headers)).status).toBe(200);
    expect(
      (await post(source, body, { "x-courier-signature": "00" })).status,
    ).toBe(401);
    await until(async () => (await deliveries(app))[0]?.status === "succeeded");
    expect(await (await api("/setup")).text()).not.toContain(secret);
  });

  it("never returns a secret she typed in, and refuses built-in names and unknown apps", async () => {
    const app = await addDestination([], "ok");
    const source = {
      name: "Till",
      signatureHeader: "x-sig",
      encoding: "base64",
      secret: "typed-by-her-123",
      appIds: [app],
    };
    const response = await api("/setup/sources", source);
    expect(await response.text()).not.toContain("typed-by-her-123");
    expect(
      (await api("/setup/sources", { ...source, name: "Stripe" })).status,
    ).toBe(409);
    expect(
      (
        await api("/setup/sources", {
          ...source,
          name: "Other",
          appIds: ["nope"],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("/setup/sources", {
          ...source,
          name: "Other",
          signatureHeader: "bad header",
        })
      ).status,
    ).toBe(400);
  });

  it("stops at ten apps", async () => {
    const source = await addSource();
    let last = 201;
    for (let i = 0; i < 11 && last === 201; i++) {
      last = (
        await api("/setup/apps", {
          name: `Extra ${i}`,
          url: "https://x.example.com/",
          sourceIds: [source.id],
        })
      ).status;
    }
    expect(last).toBe(409);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM destinations").first<{
        n: number;
      }>())!.n,
    ).toBe(10);
  });
});
