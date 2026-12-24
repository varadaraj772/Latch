import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Stands in for the receiving app. The destination's mode is in the query string.
async function receiver(request: { url: string }): Promise<Response> {
  const mode = new URL(request.url).searchParams.get("mode");
  const delay = mode === "hang" ? 3_000 : mode === "slow" ? 300 : 0;
  await new Promise((resolve) => setTimeout(resolve, delay));
  return new Response(`receiver: ${mode}`, { status: mode === "fail" ? 500 : 200 });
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
