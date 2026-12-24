import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const alerts: string[] = [];
// What the receiving app was sent, so tests can check the headers.
const received: Record<string, string | null>[] = [];

// Stands in for the receiving app (mode in the query string) and for the alert channel.
/** 250 events, one a minute back from the asked-for end, paged as Stripe pages them. */
function fakeStripe(url: URL, authorization: string) {
  const key = atob(authorization.replace("Basic ", "")).replace(/:$/, "");
  const status = Number(key.match(/status(\d+)/)?.[1]);
  if (status)
    return Response.json(
      { error: { message: `Invalid API Key provided: ${key}` } },
      { status },
    );
  const end = Number(url.searchParams.get("created[lte]"));
  const limit = Number(url.searchParams.get("limit"));
  const after = url.searchParams.get("starting_after");
  const start = after ? Number(after.split("_").at(-1)) + 1 : 0;
  const data = [];
  for (let i = start; i < Math.min(250, start + limit); i++)
    data.push({
      id: `evt_fake_${i}`,
      object: "event",
      type: i % 2 ? "invoice.paid" : "payment_intent.succeeded",
      created: end - 60 * (i + 1),
      data: { object: { object: "charge", customer: "cus_fake" } },
    });
  return Response.json({ object: "list", data, has_more: start + limit < 250 });
}

async function receiver(request: {
  url: string;
  method: string;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
}): Promise<Response> {
  if (new URL(request.url).hostname === "alerts.test") {
    if (request.method === "GET") return Response.json(alerts);
    if (request.url.endsWith("/broken"))
      return new Response("no", { status: 500 });
    alerts.push((JSON.parse(await request.text()) as { text: string }).text);
    return new Response("ok");
  }
  if (new URL(request.url).hostname === "api.stripe.com")
    return fakeStripe(
      new URL(request.url),
      request.headers.get("authorization") ?? "",
    );
  if (new URL(request.url).pathname === "/log") return Response.json(received);
  received.push(
    Object.fromEntries(
      [
        "webhook-id",
        "webhook-timestamp",
        "webhook-signature",
        "latch-event-id",
        "latch-attempt",
      ].map((name) => [name, request.headers.get(name)]),
    ),
  );
  const mode = new URL(request.url).searchParams.get("mode");
  const delay = mode === "hang" ? 3_000 : mode === "slow" ? 300 : 0;
  await new Promise((resolve) => setTimeout(resolve, delay));
  return new Response(`receiver: ${mode}`, {
    status: mode === "fail" ? 500 : 200,
  });
}

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        outboundService: receiver as never,
        bindings: {
          SINK_URL: "http://receiver.test",
          REQUEST_TIMEOUT_MS: "800",
          ALERT_WEBHOOK_URL: "http://alerts.test/hook",
          ACCESS_KEY: "test-access-key",
          MIGRATIONS: await readD1Migrations("./migrations"),
          SECRET_STRIPE: "test-stripe-secret",
          SECRET_SHOPIFY: "test-shopify-secret",
          SECRET_GITHUB: "test-github-secret",
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 30_000 },
}));
