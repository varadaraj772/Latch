# Latch: build plan (revision 3)

Dated 2026-12-24. Status: **approved to start the deployment spike**.
Choices and their reasons are tracked in [DECISIONS.md](DECISIONS.md).

## 1. Promise and its limits

"Every accepted event is accounted for. Every failed delivery is recoverable."

"Accepted" means Latch returned 2xx after committing the event and its deliveries.
Latch cannot account for events it never accepted (section 7).

## 2. Architecture

- Vite + React SPA, served as Worker static assets
- One Worker: Hono API, ingestion, queue consumer, per-minute cron sweeper
- A second small "sink" Worker that plays the receiving applications
- D1 is the source of truth. Queues only wake the consumer and carry delivery IDs
- Zod for validation, Vitest for tests

```
provider -> POST /in/:sourceToken
              verify signature, enforce size limit
              one D1 batch: event + one delivery per route   <- commit
              202, then publish delivery IDs
                               |
                             Queue -> consumer: claim -> POST -> record
                               ^
               cron, each minute: republish due or expired rows, send pending alerts
```

Platform limits that shape this (Workers Free):

| Limit | Effect |
|---|---|
| [10,000 queue operations/day](https://developers.cloudflare.com/queues/platform/pricing/) | About 3,300 deliveries/day |
| [24 h queue retention](https://developers.cloudflare.com/queues/platform/limits/) | The queue cannot be the record |
| [10 ms CPU per HTTP request, 6 connections awaiting headers](https://developers.cloudflare.com/workers/platform/limits/) | Small handlers, bounded payloads |
| [100,000 D1 rows written/day](https://developers.cloudflare.com/d1/platform/pricing/) | Estimated 2,500 events/day at 3 destinations |

Spike results ([SPIKE.md](SPIKE.md)): the Worker reaches the sink only with the
`global_fetch_strictly_public` flag. Healthy deliveries were delayed badly behind
hanging ones (p95 38 s), so destination isolation is **unsolved**; it is the first
task of step 4. The CPU limit for queue consumers on Free is still unverified.

## 3. Data model

```sql
sources        (id, name, provider, ingest_token UNIQUE, secret_name) -- secret value is a Worker secret
destinations   (id, name, url, kind, signing_secret, paused, retry_profile,
                max_in_flight, failing_since)
routes         (source_id, destination_id, PRIMARY KEY(source_id, destination_id))
events         (id, source_id, provider_event_id, type, headers_json, body, received_at,
                duplicate_count, subject_kind, subject_id, subject_email,
                UNIQUE(source_id, provider_event_id))
deliveries     (id, event_id, destination_id, status, attempt_count, next_attempt_at,
                lease_token, lease_expires_at, replay_of, replay_batch_id, incident_id,
                created_at, completed_at)
attempts       (id, delivery_id, number, started_at, finished_at, outcome,
                http_status, error, response_snippet, UNIQUE(delivery_id, number))
incidents      (id, destination_id, opened_at, resolved_at,
                alert_state, alert_attempts, alerted_at, alert_error)
                -- partial unique index: one open incident per destination
replay_batches (id, idempotency_key UNIQUE, filter_json, created_at)
customer_identities (source_id, external_id, email, PRIMARY KEY(source_id, external_id))
ingest_rejections   (source_id, reason, minute, count)
```

## 4. Delivery lifecycle

```
pending --claim--> in_flight --2xx--> succeeded
   ^                  |
   +--retry, backoff--+--attempts exhausted--> dead
```

- Claim is a conditional update that sets a lease token. The attempt row is written before the HTTP call.
- A result is recorded only if the lease token still matches.
- Lease length exceeds the request timeout (10 s).
- Retry: another attempt on the same delivery. Replay: a new delivery linked by `replay_of`.
- Standard backoff: 10 s base, x3, 1 h cap, 8 attempts, equal jitter (spans at least an hour). A fast profile exists for the playground.
- Latch signs every attempt itself, because a provider's timestamped signature can expire before a late retry.

| Failure | Handling |
|---|---|
| Crash before commit | No 2xx; recovery depends on the provider |
| Crash after commit, before publish | Sweeper publishes |
| Crash during HTTP call | Lease expires, attempt marked `unknown`, retried |
| Destination succeeds, result not recorded | **Delivered twice.** Consumers must deduplicate on `webhook-id` |
| Duplicate ingestion | Unique constraint; 200 with the original event ID |
| Double-clicked bulk replay | Idempotency key |
| SSRF and loops | HTTPS only, no IP literals or URL credentials, own hostnames blocked, redirects not followed, response reads capped |
| Oversized payload | 413 above 512 KB, recorded as a rejection |

### Destination isolation (in-flight cap)

Each destination may hold at most `max_in_flight` (default 3) leased deliveries. The
claim is one conditional update that counts that destination's live leases.

A delivery refused by the cap stays `pending` and its message is acknowledged, not
re-queued in a loop. When a delivery to that destination finishes, the consumer
publishes the next waiting one; the sweeper is the backstop. This keeps queue
operations bounded while a destination hangs.

**Test:** with one destination hanging until timeout, a healthy destination routed
from the same events still receives them promptly (target: 95% within 5 s). It runs
locally and again on the deployed platform, because local queues do not reproduce
platform concurrency.

## 5. Ordering guarantee

**Latch does not guarantee delivery order.** Not in order received, not per customer,
not across destinations. Concurrency, retries and replay all reorder events.

What is guaranteed:

- Attempts on one delivery are numbered and recorded in sequence.
- At most one worker holds a valid lease on a delivery. A stale request may still be travelling.
- Each delivery carries `webhook-id` (stable across retries), the event ID and Latch's received time.

Stripe [does not guarantee order](https://docs.stripe.com/events/how-events-work), and
neither does [Shopify](https://shopify.dev/docs/apps/build/webhooks). No GitHub statement was found.

Consumers should treat an event as a signal and check current state or the object's
`updated_at` before overwriting. The replay dialog warns that old events may arrive after newer ones.

## 6. Alerts and incidents

**Opens** when the destination has no open incident and either:

- a delivery to it becomes `dead`, or
- it has had no success and has been failing for 15 minutes.

`failing_since` is set by the first failed attempt and cleared by any success. The
sweeper checks the window each minute, so it opens without further traffic. The fast
playground preset uses a 60 s window.

**Collects** that destination's unfinished failed deliveries, and later failures while open.
Later failures send no further alert.

**Resolves** when every delivery in it has succeeded (directly or by replay), or
when Riya closes it manually. A later failure opens a new incident with a new alert.

**Alert: sent at least once** per incident, as a Slack-compatible `{"text": ...}` POST
with destination, first failure, affected count and link. The URL is a Worker secret.
It is sent after the incident commits and retried by the sweeper, honouring `Retry-After`
([Slack limits](https://docs.slack.dev/apis/web-api/rate-limits)), up to 5 attempts.
If all fail, the home screen shows the failed alert. A crash after Slack accepts and
before Latch records it causes a repeat.

With no Slack URL configured, the alert goes to the sink so reviewers can inspect it.

## 7. When Latch may have missed events

Smallest useful version: a **recovery guide** per source. Riya picks a time window.
Latch shows what it accepted and rejected in that window, then the provider's steps
with the window filled in, as text to copy. Latch holds no provider API keys and
calls no provider API.

The signal Latch has is signature or size rejections. It cannot detect its own
downtime; an external uptime monitor on `/healthz` is the recommended check.

| Provider | What Riya can do | Limit |
|---|---|---|
| Stripe | [List events](https://docs.stripe.com/webhooks/process-undelivered-events) with `delivery_success=false` and a `created` range, then `stripe events resend <id> --webhook-endpoint=<we_id>` | API lists 30 days; Dashboard resend 15 days |
| GitHub | Webhook settings > Recent deliveries > Redeliver, or the [deliveries API](https://docs.github.com/en/rest/repos/webhooks) | [Past 3 days only](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks); not automatic |
| Shopify | Check [Dev Dashboard logs](https://shopify.dev/docs/apps/build/webhooks/troubleshoot), recreate removed subscriptions, then [reconcile](https://shopify.dev/docs/apps/build/webhooks) by querying objects with `updated_at` | Logs 7 days. No redelivery option found in the docs read. Reconciled data does not pass through Latch |

Resent Stripe and GitHub events keep their IDs, so Latch deduplicates them and
resending too many is safe. To redeliver an event Latch already accepted, use replay.

The steps have not been run against live provider accounts.

## 8. Affected customers

Each event gets a **subject**: `customer`, `repository` or none.

| Case | Rule |
|---|---|
| Stripe or Shopify with a customer ID | Key is (source, ID) |
| Email but no ID (guest checkout) | Key is the normalised email |
| Neither | "Unidentified": counted and listed by event, never dropped |
| Same person in Stripe and Shopify | Merged only on exact email after trimming and lowercasing. Labelled "matched by email", with both IDs shown |
| ID now, email seen on another event | `customer_identities` remembers it, so both group together |
| GitHub | The repository is the subject, listed under "Repositories", never counted as a customer |

No fuzzy matching, name matching or `+tag` stripping. Limits: a shared mailbox can
merge two people; differing emails keep one person split; Shopify may
[redact customer fields](https://shopify.dev/docs/apps/launch/protected-customer-data)
for unapproved apps.

## 9. Screens

1. **Needs you** (home): open incidents with affected customers and replay actions;
   failed alerts; paused destinations holding deliveries; recent rejections.
   Recovering items are shown apart from those needing action. No resolved history.
   Empty state: "Nothing needs you", with the last event time per source.
2. **Incident detail**: reached from home.
3. **Events**: filter by status and source.
4. **Event detail**: payload, deliveries, attempt history, replay.
5. **Destinations**: add, edit, pause, health, and choose which sources route to it.
6. **Playground**: send signed sample events; choose success, error, slow or outage.
7. **Recovery guide**: per source (section 7).

Sources are seeded (one per provider) with no management screen. A destination's
signing secret is shown once, in the response that creates it, and never returned again.

### Adding a source (no UI)

For a new source of a supported provider:

1. `npx wrangler secret put SOURCE_SECRET_<NAME>` with the provider's signing secret.
2. Generate an ingest token: `openssl rand -hex 24`.
3. `npx wrangler d1 execute <db> --remote --command "INSERT INTO sources (id, name, provider, ingest_token, secret_name) VALUES (...)"`.
4. In the UI, open each destination that should receive it and tick the new source.
5. Point the provider at `https://<latch-host>/in/<ingest_token>`.

A new *provider* also needs code: a signature verifier, an event-ID extractor and a
subject extractor. These steps move to README.md, verified, once the code exists.

**Visual gate:** before any UI code, three directions are presented as throwaway
static mockups of "Needs you" at desktop and phone width, with labelled sample data.
One is chosen.

**UI done means:** works at phone width; every action reachable by keyboard with
visible focus; dialogs trap and restore focus; each screen has loading, empty and error states.

## 10. Schedule

Hours of joint working time, including review.

| # | Step | Hours |
|---|---|---|
| 1 | Deploy spike: Worker, D1, Queue, sink | 0.5 |
| 2 | Scaffold, git, schema, test harness | 0.75 |
| 3 | Ingestion, signatures, dedup, fan-out, subject extraction | 1.25 |
| 4 | Delivery engine: claim, lease, in-flight cap, backoff, sweeper | 2.25 |
| 5 | Simulator behaviours (built in step 1) | 0 |
| 6 | Incidents and alert | 0.95 |
| 7 | Replay and customer grouping | 0.7 |
| 8 | Rejection records | 0.1 |
| 9 | Three visual directions, choose one | 0.5 |
| 10 | UI, including phone, keyboard, loading and empty states | 3.5 |
| 11 | Security checks and access key | 0.5 |
| 12 | Deploy and run 100 events in 10 s | 0.5 |
| 13 | README, PRODUCT, ARCHITECTURE, AI session export | 0.75 |
| | **Total** | **12.0** |

Tests are written inside steps 3-8: the ten in the brief, plus one alert per
incident, and customer grouping.

**There is no slack.** If a step overruns, cut in this order, after asking the PO:

1. Rejection records on the home screen
2. The fast preset's separate incident window (reviewers wait for a dead delivery instead)

Reliability tests and the UI states in section 9 are not on the cut list.

### Paying for the in-flight cap (revision 3)

The cap and the time-based incident rule add about 0.7 h.

| Freed | Hours (estimate) |
|---|---|
| Heartbeat-gap detection (PO) | 0.15 |
| Resolved-incident history (PO) | 0.15 |
| Event filters by subject and time (AI, additional) | 0.25 |
| Simulator step absorbed into the spike (AI) | 0.25 |

The first two are not enough on their own. Customers stay visible on incident screens;
only filtering the event list by them is lost.

### Cut earlier (revision 2)

| Cut | Cost |
|---|---|
| Separate overview and incidents screens | None; replaced by "Needs you" |
| Source management screen | Three seeded sources; adding one is a command-line task |
| Custom retry fields per destination | Two presets: standard and fast |
| Application-level encryption of destination secrets | See known problems |
| Paced bulk replay | Capped at 500 per batch, no pacing |

Still out: accounts and teams, transformations, circuit breakers, other notification
channels, payload search, retention purging, charts, Queues dead-letter queue.

## Known problems

- Destination signing secrets are stored unencrypted by Latch in D1. Accepted for the
  demo. The API never returns them after creation.
- Delivery is at least once; consumers must deduplicate.
- Alerts are sent at least once and can repeat.
- No ordering guarantee.
- Bulk replay is not paced.
- Latch cannot detect its own downtime.

## 11. Comparable products

| Product | Relevant behaviour |
|---|---|
| [Hookdeck](https://hookdeck.com/docs) | Closest match: inbound, issues, bulk retry, mock destinations; free 10k events/month, 3-day retention |
| [Svix](https://docs.svix.com/retries) | 8 attempts over about a day; disables failing endpoints; recover and replay-missing |
| [Convoy](https://getconvoy.io/docs) | Inbound and outbound; idempotency keys; self-hosted option |
| [Inngest](https://www.inngest.com/pricing) | Durable execution, a different category |
| [Cloudflare Queues](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) | At-least-once building block; no replay UI found |

Latch does not try to match Hookdeck's breadth. Its angle: who was affected, what
recovered, and what needs you.
