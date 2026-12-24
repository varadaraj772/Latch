import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const alerts: string[] = [];

// Stands in for the receiving app (mode in the query string) and for the alert channel.
async function receiver(request: {
  url: string;
  method: string;
  text(): Promise<string>;
}): Promise<Response> {
  if (new URL(request.url).hostname === "alerts.test") {
    if (request.method === "GET") return Response.json(alerts);
    if (request.url.endsWith("/broken"))
      return new Response("no", { status: 500 });
    alerts.push((JSON.parse(await request.text()) as { text: string }).text);
    return new Response("ok");
  }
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
