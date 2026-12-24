// Creates the three seeded sources and two simulator destinations, with fresh random secrets.
// Writes seed.sql and .dev.vars, both ignored by git.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const random = (bytes = 24) => randomBytes(bytes).toString("hex");
const sources = ["stripe", "shopify", "github"].map((provider) => ({
  provider,
  token: random(),
  secretName: `SECRET_${provider.toUpperCase()}`,
  secret: random(),
}));
const destinations = [
  ["dst-shop-app", "Shop app"],
  ["dst-fulfilment", "Fulfilment app"],
];
const now = Date.now();

const sql = [
  ...sources.map(
    (s) =>
      `INSERT INTO sources (id, name, provider, ingest_token, secret_name) VALUES ('src-${s.provider}', '${s.provider}', '${s.provider}', '${s.token}', '${s.secretName}');`,
  ),
  ...destinations.map(
    ([id, name]) =>
      `INSERT INTO destinations (id, name, url, kind, signing_secret, created_at) VALUES ('${id}', '${name}', '', 'simulator', '${random()}', ${now});`,
  ),
  ...sources.flatMap((s) =>
    destinations.map(
      ([id]) =>
        `INSERT INTO routes (source_id, destination_id) VALUES ('src-${s.provider}', '${id}');`,
    ),
  ),
].join("\n");

writeFileSync("seed.sql", sql, { mode: 0o600 });
writeFileSync(
  ".dev.vars",
  sources
    .map(
      (s) =>
        `${s.secretName}=${s.secret}\nINGEST_TOKEN_${s.provider.toUpperCase()}=${s.token}`,
    )
    .join("\n") + `\nACCESS_KEY=${random()}\n`,
  { mode: 0o600 },
);
