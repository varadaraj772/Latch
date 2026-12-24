# Latch

Latch sits between the services that send you webhooks (Stripe, Shopify, GitHub,
or anything that signs its requests) and your own apps. It saves each event
before answering the sender, delivers it to every app that should get it,
retries while an app is down, tells you when one is not getting through, and lets
you send events again. It is built for someone running a small store with no
time to watch a queue.

Every accepted event is accounted for. Every failed delivery is recoverable.

It runs on Cloudflare's free plan: a Worker, a D1 database, one Durable Object
per app, and a React front end.

## Live

**<https://latch.varadaraj277-3b3.workers.dev>**

Sign in with the access key. **The key is in the submission message**; it is not
in this repository. Paste it into the sign-in screen. All data there is made up.

## Try it

No server or account needed. After signing in:

1. Open **Try it**. Set one practice app to **Fails**.
2. Press **Send 1 event** or **Send 100 events**.
3. Open **Home**. After about a minute it names the failing app, who is affected
   and what to do, and records the alert it sent. A practice app runs on a short
   clock: Latch gives up after 5 minutes (24 hours for a real app).
4. Set the app back to **Works** and watch the waiting events deliver. Anything
   Latch gave up on can be sent again from Home.
5. Open **Events**, choose one, and see each attempt for each app. Look someone
   up by email or customer ID in the header (on Home on a phone).

Also: **Setup** adds apps and sources, the **Recovery guide** says how to get
back events that never reached Latch, and "Check Stripe for missed events" (in
the guide) has a practice mode. Sample events are limited to 500 a day, counted
from midnight UTC.

To send a real webhook, copy a source's address from **Setup** into the sending
service. It must be signed with the secret Latch holds for that source. For
GitHub choose the content type `application/json`.

## Run it locally

Tested with Node 26 and pnpm 12. No Cloudflare account is needed to run it
locally.

```sh
pnpm install
node scripts/seed.mjs       # writes .dev.vars and seed.sql with new random secrets
```

`seed.mjs` **overwrites `.dev.vars`**. Both files are ignored by git.

Add these two lines to `.dev.vars`. Without them, a local Latch sends its
practice deliveries to the deployed practice receiver named in `wrangler.jsonc`.

```sh
SINK_URL=http://localhost:8788
PUBLIC_URL=http://localhost:8787
```

```sh
npx wrangler d1 migrations apply latch --local
npx wrangler d1 execute latch --local --file seed.sql
pnpm build                  # the screens are served from dist/
npx wrangler dev -c sink/wrangler.jsonc --port 8788   # first terminal: the practice receiver
pnpm dev                                              # second terminal: Latch
```

Open <http://localhost:8787> and sign in with `ACCESS_KEY` from `.dev.vars`.

The once-a-minute job (catching up lost work, raising incidents, noticing
outages) does not run by itself locally. Run it with
`curl http://localhost:8787/cdn-cgi/handler/scheduled`.

`pnpm check` runs formatting, type checks, lint and the tests. After changing a
screen, run `pnpm build` again.

## Deploy your own

`wrangler.jsonc` holds this deployment's database ID and addresses. Replace them.

1. `npx wrangler login`
2. `npx wrangler d1 create latch`, then put the printed `database_id` in
   `wrangler.jsonc`.
3. `pnpm run deploy:sink`, then set `SINK_URL` in `wrangler.jsonc` to the address
   it prints.
4. `pnpm run migrate:remote`
5. `node scripts/seed.mjs`, then
   `npx wrangler d1 execute latch --remote --file seed.sql`
6. `pnpm run deploy`, set `PUBLIC_URL` to the address it prints, and run
   `pnpm run deploy` again. (Write `run`: `pnpm deploy` is a different command.)
7. Set each secret with `npx wrangler secret put NAME`, which asks for the value:
   `ACCESS_KEY`, `SECRET_STRIPE`, `SECRET_SHOPIFY` and `SECRET_GITHUB` (from
   `.dev.vars`, or the sender's own signing secret), and the two optional ones
   below.

For later changes: `pnpm run migrate:remote` if there is a new migration, then
`pnpm run deploy`. Deploying does not apply migrations.

## Configuration

Plain settings, in `vars` in `wrangler.jsonc`:

| Name                   | What it does                                                                   |
| ---------------------- | ------------------------------------------------------------------------------ |
| `SINK_URL`             | The practice receiver that practice apps deliver to, and alerts go to if unset |
| `PUBLIC_URL`           | Latch's own address, used for the links in alerts                              |
| `REQUEST_TIMEOUT_MS`   | How long to wait for an app to answer (10000)                                  |
| `DISPLAY_TIME_ZONE`    | Time zone for times in alert messages; UTC if unset                            |
| `PLAYGROUND_DAILY_CAP` | Sample events allowed each day (500)                                           |

Secrets, set with `wrangler secret put` (or in `.dev.vars` locally):

| Name                | Needed     | What it does                                                                                                                                                                                      |
| ------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCESS_KEY`        | Yes        | Signs you in. With none set, the app's API refuses everyone                                                                                                                                       |
| `SECRET_STRIPE`     | Per source | Signing secret of the seeded Stripe source                                                                                                                                                        |
| `SECRET_SHOPIFY`    | Per source | Signing secret of the seeded Shopify source                                                                                                                                                       |
| `SECRET_GITHUB`     | Per source | Signing secret of the seeded GitHub source                                                                                                                                                        |
| `ALERT_WEBHOOK_URL` | No         | A Slack-compatible incoming webhook for alerts. If unset, alerts go to the practice receiver and still show in the app                                                                            |
| `STRIPE_API_KEY`    | No         | Lets "Check Stripe" list events. A restricted test key (`rk_test_`) or CLI sandbox key (`rkcs_test_`) with Events read; any other is ignored. **A sandbox key expires**, and then needs replacing |

`.dev.vars` also holds `INGEST_TOKEN_STRIPE`, `INGEST_TOKEN_SHOPIFY` and
`INGEST_TOKEN_GITHUB`: the secret part of each seeded source's address. Only the
scripts in `scripts/` read them; Latch itself reads addresses from the database.

Apps and sources added in **Setup** keep their secrets in the database, not here.
The database (`DB`) and the per-app Durable Object (`DEST`) are bindings in
`wrangler.jsonc`.

## Real webhooks

Tested once with a real GitHub webhook (a push to this repository), accepted,
delivered to both practice apps and shown in Events:
[evidence](evidence/github-push/README.md). Stripe and Shopify webhooks have only
been tested with requests signed the way their documentation describes.

## More

[Decisions](docs/DECISIONS.md), [plan](docs/PLAN.md),
[research](docs/RESEARCH.md), [what was verified](docs/VERIFICATION.md).

## Known problems

- **"Check Stripe for missed events" has been tested only in a Stripe CLI
  sandbox**, with events made by `stripe trigger` (2026-12-24): it listed 12
  missing events, imported them, and a second check found none missing. It has
  not been run on a live account or over a large time window (more than one page of
  100 events). The sandbox key expires; the check then stops working until a new
  one is stored. Imported data may also differ from what a webhook would have
  carried, because API versions can differ.
- A GitHub webhook has to use the content type `application/json`. A
  form-encoded one is accepted and forwarded as sent, but Latch cannot read the
  repository from it.
- Apps and sources cannot be edited, only removed and added again.
- A request made just after a deploy has occasionally failed to get through, and
  a page loaded seconds after one once showed without its styles. Old and new
  files being served side by side would explain it; that is not proven. Reload.
- Destination and source secrets added in the app are stored unencrypted in D1.
  They are never returned after creation.
- Delivery is at least once, so apps should skip a `webhook-id` they have seen.
  Alerts can repeat too.
- Order of delivery is not guaranteed.
- Sending many events again is not paced.
- **Outage detection only watches the cron.** Every run records a heartbeat,
  and a gap of more than five minutes is reported as a time Latch may have been
  down. It does not catch receiving failing while the cron still runs, and it
  says nothing while Latch is still down. A delayed cron can report a time when
  receiving was fine.
- **The automatic Stripe check after an outage has not been run against
  Stripe.** It lists events the same way as the manual check, which was tested
  in a sandbox. It runs once, when the outage is noticed. It
  reads at most 500 events, and what Stripe sends again by itself afterwards can
  make its count too high.
- One access key for everyone: no user accounts, and no limit on wrong tries.
- Nothing is deleted by age, so the database only grows.
- The free plan also limits database reads each day. Filtered event lists read
  more as events pile up, and heavy use can use up the day's allowance.
- An app that answers slowly but successfully is not limited.
- The free plan allows about 1,300 events a day with three apps.
- Not tested on a real phone or with a screen reader.
