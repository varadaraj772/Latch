// Puts the app into a state worth looking at, with made-up data, and takes it out again.
//   node scripts/demo.mjs <base-url> down   one app starts failing, one is paused, two requests are refused
//   node scripts/demo.mjs <base-url> up     the failing app works again
// Needs .dev.vars (from seed.mjs). Against a localhost URL it edits the local database.
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const [base, command] = process.argv.slice(2);
if (!base || !["down", "up"].includes(command ?? ""))
  throw new Error("Usage: node scripts/demo.mjs <base-url> down|up");
/** @typedef {"stripe" | "shopify" | "github"} Provider */
/** @typedef {`SECRET_${Uppercase<Provider>}` | `INGEST_TOKEN_${Uppercase<Provider>}`} Name */
const vars = /** @type {Record<Name, string>} */ (
  Object.fromEntries(
    readFileSync(".dev.vars", "utf8")
      .trim()
      .split("\n")
      .map((l) => /** @type {[string, string]} */ (l.split("="))),
  )
);
/** JSON.parse, without its `any`. @type {(text: string) => unknown} */
const parse = (text) => JSON.parse(text);
const where = new URL(base).hostname === "localhost" ? "--local" : "--remote";
const sleep = (/** @type {number} */ ms) =>
  new Promise((r) => setTimeout(r, ms));
const run = randomBytes(3).toString("hex");

/** Runs SQL against D1 and returns the last statement's rows. @param {string} statement */
function sql(statement) {
  const out = execFileSync(
    "node_modules/.bin/wrangler",
    ["d1", "execute", "latch", where, "--json", "--command", statement],
    {
      encoding: "utf8",
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    },
  );
  return /** @type {{ results: unknown[] }[]} */ (parse(out)).at(-1)?.results;
}

/** @type {(secret: string, data: string, encoding?: "hex" | "base64") => string} */
const hmac = (secret, data, encoding = "hex") =>
  createHmac("sha256", secret).update(data).digest(encoding);

/**
 * @param {Provider} provider
 * @param {string} type
 * @param {{ webhook_id?: string } & Record<string, unknown>} payload
 */
async function send(provider, type, payload, { wrongSecret = false } = {}) {
  const body = JSON.stringify(payload);
  const secret = wrongSecret
    ? "not-the-secret"
    : vars[
        `SECRET_${/** @type {Uppercase<Provider>} */ (provider.toUpperCase())}`
      ];
  /** @type {Record<string, string>} */
  const headers = { "content-type": "application/json" };
  if (provider === "stripe") {
    const at = Math.floor(Date.now() / 1000);
    headers["stripe-signature"] = `t=${at},v1=${hmac(secret, `${at}.${body}`)}`;
  } else if (provider === "shopify") {
    Object.assign(headers, {
      "x-shopify-topic": type,
      "x-shopify-webhook-id": payload.webhook_id,
      "x-shopify-hmac-sha256": hmac(secret, body, "base64"),
    });
  } else {
    Object.assign(headers, {
      "x-github-event": type,
      "x-github-delivery": `gh_${run}_${type}`,
      "x-hub-signature-256": `sha256=${hmac(secret, body)}`,
    });
  }
  const response = await fetch(
    `${base}/in/${vars[`INGEST_TOKEN_${/** @type {Uppercase<Provider>} */ (provider.toUpperCase())}`]}`,
    { method: "POST", headers, body },
  );
  console.log(
    `${response.status} ${provider} ${type}${wrongSecret ? " (wrong secret, meant to be refused)" : ""}`,
  );
}

let n = 0;
/** @type {(type: string, customer: string, email: string, amount: number) => Promise<void>} */
const payment = (type, customer, email, amount) =>
  send("stripe", type, {
    id: `evt_demo_${run}_${++n}`,
    type,
    data: {
      object: {
        object: "payment_intent",
        customer,
        customer_email: email,
        amount,
        currency: "inr",
        description: `Order #${4200 + n}`,
      },
    },
  });
/** @type {(topic: string, id: number, email: string) => Promise<void>} */
const order = (topic, id, email) =>
  send("shopify", topic, {
    webhook_id: `wh_demo_${run}_${++n}`,
    id: 9000 + n,
    email,
    customer: { id, email },
    total_price: "1499.00",
  });

if (command === "down") {
  sql(`UPDATE destinations SET name = 'Shop app' WHERE id = 'dst-shop-app';
    UPDATE destinations SET name = 'Analytics app' WHERE id = 'dst-analytics';
    UPDATE destinations SET name = 'Fulfilment app', sim_mode = 'fail', retry_profile = 'standard' WHERE id = 'dst-fulfilment';
    INSERT OR IGNORE INTO destinations (id, name, url, kind, signing_secret, paused, created_at)
      VALUES ('dst-analytics', 'Analytics app', '', 'simulator', '${randomBytes(24).toString("hex")}', 1, ${Date.now()});
    UPDATE destinations SET paused = 1 WHERE id = 'dst-analytics';
    INSERT OR IGNORE INTO routes (source_id, destination_id) VALUES ('src-shopify', 'dst-analytics');`);
  await payment(
    "payment_intent.succeeded",
    "cus_priya",
    "priya.nair@example.com",
    249900,
  );
  await payment(
    "charge.succeeded",
    "cus_priya",
    "priya.nair@example.com",
    249900,
  );
  await order("orders/paid", 7001, "arjun.mehta@example.com");
  await payment(
    "payment_intent.succeeded",
    "cus_meera",
    "meera.krishnan.long.address@subdomain.example.com",
    89900,
  );
  await order("orders/create", 7002, "sam.dsouza@example.com");
  await payment(
    "invoice.paid",
    "cus_fatima",
    "fatima.sheikh@example.com",
    120000,
  );
  await order("orders/paid", 7003, "lee.wong@example.com");
  await send("github", "push", {
    ref: "refs/heads/main",
    repository: { full_name: "example-store/shop" },
    head_commit: { message: "Fix the checkout total" },
  });
  await payment(
    "payment_intent.succeeded",
    "cus_kiran",
    "kiran.rao@example.com",
    34900,
  );
  for (let i = 0; i < 2; i++)
    await send(
      "stripe",
      "charge.failed",
      { id: `evt_refused_${run}_${i}` },
      { wrongSecret: true },
    );
  console.log("Waiting for the first failures…");
  await sleep(15_000);
  // Only so you need not wait 15 minutes: the failure is made to look 16 minutes old.
  sql(
    `UPDATE destinations SET failing_since = failing_since - ${16 * 60_000} WHERE id = 'dst-fulfilment' AND failing_since IS NOT NULL;`,
  );
  console.log("Done. The incident and its alert appear within about a minute.");
} else {
  sql(
    "UPDATE destinations SET sim_mode = 'ok', probe_at = NULL WHERE id = 'dst-fulfilment';",
  );
  await payment(
    "payment_intent.succeeded",
    "cus_priya",
    "priya.nair@example.com",
    49900,
  ); // wakes the app's queue
  console.log(
    "Fulfilment app works again. Held events send now; the resolve message follows.",
  );
}
