# Latch: build plan (revision 4)

Dated 2026-12-24. Status: **delivery engine built and verified** ([VERIFICATION.md](VERIFICATION.md)).
Choices and their reasons are tracked in [DECISIONS.md](DECISIONS.md).

## 1. Promise and its limits

"Every accepted event is accounted for. Every failed delivery is recoverable."

"Accepted" means Latch returned 2xx after committing the event and its deliveries.
Latch cannot account for events it never accepted (section 7).

## 2. Architecture

- One Worker: Hono API, ingestion, per-minute cron sweeper, and the `Destination` Durable Object class
- One Durable Object per destination does that destination's sending. No Queues
- A second "sink" Worker plays the receiving applications
- D1 is the only source of truth. An object holds no delivery data: it reads what is due from D1
- Vite + React SPA as static assets; Zod; Vitest

```
provider -> POST /in/:token
              verify signature, enforce size limit
              one D1 batch: event + one delivery per route   <- commit
              202, then wake each destination's object
                               |
        Destination object (one each): read due rows -> claim -> POST -> record
              alarm: next retry or probe        ^
                                                |
              cron, each minute: wake any destination with due or expired rows
```

A wake-up can be lost without losing a delivery: the row is still in D1 and the sweeper
finds it within about a minute. The main Worker needs `global_fetch_strictly_public` to
reach the sink ([spike](SPIKE.md)). Why objects and not queues: [ISOLATION.md](ISOLATION.md).

| Free limit                                                                                                                     | Effect                                               |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| [100,000 Durable Object requests/day and 13,000 GB-s/day](https://developers.cloudflare.com/durable-objects/platform/pricing/) | See "Hanging destinations"                           |
| [10 ms CPU per HTTP request, 6 connections awaiting headers](https://developers.cloudflare.com/workers/platform/limits/)       | Small handlers, bounded payloads                     |
| [100,000 D1 rows written/day](https://developers.cloudflare.com/d1/platform/pricing/)                                          | About 1,300 events/day at 3 destinations (section 4) |

## 3. Data model

```sql
sources        (id, name, provider, ingest_token UNIQUE, secret_name, secret, config_json)
destinations   (id, name, url, kind, sim_mode, signing_secret, paused, retry_profile,
                consecutive_failures, failing_since, probe_at, hung_day, hung_ms)
routes         (source_id, destination_id)
events         (id, source_id, provider_event_id, type, headers_json, body, received_at,
                duplicate_count, subject_kind, subject_id, subject_email,
                UNIQUE(source_id, provider_event_id))
deliveries     (id, event_id, destination_id, status, attempt_count, next_attempt_at,
                lease_token, lease_expires_at, dead_reason, replay_of, replay_batch_id,
                incident_id, created_at, completed_at)
attempts       (delivery_id, number, started_at, finished_at, outcome, http_status,
                error, response_snippet, PRIMARY KEY(delivery_id, number))
incidents      (id, destination_id, opened_at, resolved_at, alert_state, alert_text,
                alert_attempts, alerted_at, alert_error)   -- one open per destination
replay_batches (id, idempotency_key UNIQUE, filter_json, created_at)
ingest_rejections (source_id, reason, minute, count)
```

## 4. Delivery lifecycle

```
pending --claim--> in_flight --2xx--> succeeded
   ^                  |
   +--retry, backoff--+--attempts exhausted--> dead
```

- Claim is a conditional update that sets a lease token. The attempt row is written before the HTTP call.
- A result is recorded only if the lease token still matches.
- Request timeout 10 s; lease 30 s.
- Retry: another attempt on the same delivery. Replay: a new delivery linked by `replay_of`.
- Standard: 10 s base, x3, **10 min cap, 10 attempts**, equal jitter (28 to 57 minutes), and hold for 24 hours. Fast (playground): 2 s base, x2, 10 s cap, 5 attempts, hold for 5 minutes.
- **A success releases that destination's waiting deliveries immediately**, so recovery does not wait out a long backoff.
- Latch signs every attempt itself, because a provider's timestamped signature can expire before a late retry.

| Failure                                   | Handling                                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Crash before commit                       | No 2xx; recovery depends on the provider                                                                            |
| Crash after commit, before publish        | Sweeper publishes                                                                                                   |
| Crash during HTTP call                    | Lease expires, attempt marked `unknown`, retried                                                                    |
| Destination succeeds, result not recorded | **Delivered twice.** Consumers must deduplicate on `webhook-id`                                                     |
| Duplicate ingestion                       | Unique constraint; 200 with the original event ID                                                                   |
| Double-clicked bulk replay                | Idempotency key                                                                                                     |
| SSRF and loops                            | HTTPS only, no IP literals or URL credentials, own hostnames blocked, redirects not followed, response reads capped |
| Oversized payload                         | 413 above 512 KB, recorded as a rejection                                                                           |

### Destination isolation

Each destination has its own object, which sends at most 3 deliveries at once.

### Hanging destinations

An object is billed for the time it waits on a request (128 MB, so 0.128 GB x seconds).

**Without protection**, a destination that always hangs keeps its object busy all day:
86,400 s x 0.128 = 11,059 GB-s. Two need 22,118, over the 13,000 allowance.

**Probe mode.** Each consecutive failure lowers the limit by one (3, 2, 1). After 3 a
destination is only probed: 30 s after the failure, then doubling to every 5 minutes. Probes rotate through the
waiting deliveries and **do not count against any delivery's retry limit**. Deliveries are
held for 24 hours, then marked dead as `held_too_long`; the incident says why and offers
replay. One success ends probe mode and releases them all.

A delivery is marked dead for using up its attempts only if they failed while the
destination was otherwise working. A single bad event with no other traffic looks the
same as an outage, so it is held for the full 24 hours; the incident opens at 15 minutes.

| Per hanging destination, per day                        | GB-s                                  |
| ------------------------------------------------------- | ------------------------------------- |
| Entering probe mode: 3 requests that overlap for 10 s   | 1.3                                   |
| Probes: at most 288 + 5 ramp-up, 10 s each              | 375                                   |
| **Total**                                               | **about 377** (2.9% of the allowance) |
| Same, if each probe is billed for 10 extra idle seconds | about 750 (5.8%)                      |

Two hanging destinations use about 6%, and about 17 could hang all day in the worst case.

**Flapping.** A destination that succeeds now and then never stays in probe mode. So a
second rule: once a destination has spent 1 hour of a day in timed-out requests
(3,600 x 0.128 = 461 GB-s), it stays at one request at a time with 5 minute spacing after
each timeout. That bounds any timing-out destination at about 840 GB-s a day.

**Not bounded:** a destination that answers slowly but successfully. At 4 s each it would
take about 76,000 deliveries a day to exhaust the allowance. The billing of these figures
is computed from documentation, not measured.

### What holding costs (measured with 1,000 deliveries held)

| Operation             | D1 rows read      | D1 rows written | Per dead destination per day                                |
| --------------------- | ----------------- | --------------- | ----------------------------------------------------------- |
| One probe             | 24                | 14              | about 293 probes: 7,000 read, 4,100 written (4% of 100,000) |
| One sweep, per minute | 5 (test database) | 0               | under 10,000 read (under 0.2% of 5,000,000)                 |

The cost does not grow with the number held. Holding adds nothing beyond the rows already
stored: at most 512 KB per event, against a 500 MB database. Recovery then costs one
normal delivery each: **23 rows written**, plus about 6 per event. At 3 destinations that
is about **1,300 events a day**, not the 2,500 estimated earlier.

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

**Resolves** when every delivery in it has succeeded, directly or by replay. A later
failure opens a new incident with a new alert.

**Messages: sent at least once**, one when an incident opens and one when it resolves, as a Slack-compatible `{"text": ...}` POST
with destination, first failure, affected count and link. The URL is a Worker secret.
It is sent after the incident commits and retried by the sweeper, honouring `Retry-After`
([Slack limits](https://docs.slack.dev/apis/web-api/rate-limits)), up to 5 attempts.
If all fail, the home screen shows the failed alert. A crash after Slack accepts and
before Latch records it causes a repeat.

With no Slack URL configured, the alert goes to the sink so reviewers can inspect it.

## 7. When Latch may have missed events

Smallest useful version: a **recovery guide**, a documentation page linked from the
app, with each provider's steps. Latch holds no provider API keys and calls no
provider API.

The signal Latch has is signature or size rejections. It cannot detect its own
downtime; an external uptime monitor on `/healthz` is the recommended check.

| Provider | What Riya can do                                                                                                                                                                                                            | Limit                                                                                                                             |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Stripe   | [List events](https://docs.stripe.com/webhooks/process-undelivered-events) with `delivery_success=false` and a `created` range, then `stripe events resend <id> --webhook-endpoint=<we_id>`                                 | API lists 30 days; Dashboard resend 15 days                                                                                       |
| GitHub   | Webhook settings > Recent deliveries > Redeliver, or the [deliveries API](https://docs.github.com/en/rest/repos/webhooks)                                                                                                   | [Past 3 days only](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks); not automatic |
| Shopify  | Check [Dev Dashboard logs](https://shopify.dev/docs/apps/build/webhooks/troubleshoot), recreate removed subscriptions, then [reconcile](https://shopify.dev/docs/apps/build/webhooks) by querying objects with `updated_at` | Logs 7 days. No redelivery option found in the docs read. Reconciled data does not pass through Latch                             |

Resent Stripe and GitHub events keep their IDs, so Latch deduplicates them and
resending too many is safe. To redeliver an event Latch already accepted, use replay.

The steps have not been run against live provider accounts.

## 8. Affected customers

Each event gets a **subject**: `customer`, `repository` or none. Subjects are grouped
within one source only.

| Case                                 | Rule                                                       |
| ------------------------------------ | ---------------------------------------------------------- |
| Stripe or Shopify with a customer ID | Key is (source, ID)                                        |
| Email but no ID (guest checkout)     | Key is (source, normalised email)                          |
| Neither                              | "Unidentified": counted and listed by event, never dropped |
| GitHub                               | The repository is the subject, never counted as a customer |

**The UI never claims a number of unique people.** It counts records per source, for
example "7 Stripe customer records, 3 Shopify, 2 events with no customer identified".
One person can appear more than once. Shopify may
[redact customer fields](https://shopify.dev/docs/apps/launch/protected-customer-data)
for unapproved apps.

## 9. Screens

1. **Needs you** (home): open incidents with affected customers and replay actions;
   failed alerts; paused destinations holding deliveries; recent rejections.
   Recovering items are shown apart from those needing action. No resolved history.
   Empty state: "Nothing needs you", with the last event time per source.
2. **Incident detail**: reached from home, with the alert text and whether it was sent.
3. **Events**: look up a customer by exact email or ID; filter by status and destination; paginated.
4. **Event detail**: collapsible payload, deliveries, attempt history, single replay.
5. **Destinations**: add, pause, health, change URL and routed sources. Simulators have a
   behaviour switch (succeed, fail, slow, hang) that applies to the next request.
6. **Sources**: list, and add a generic signed source.
7. **Playground**: send signed sample events, one or 100.

The recovery guide (section 7) is linked from the app.

Stripe, Shopify and GitHub sources are seeded, with secrets held as Worker secrets. A
**generic** source (another service) is added in the UI: a signature header, hex or
base64 HMAC-SHA256 of the body, and optional event-ID and type headers. Its secret is
stored in D1. Source and destination secrets are never returned after creation.

A provider with a different signing scheme still needs code.

**Visual gate:** before any UI code, three directions are presented as throwaway
static mockups of "Needs you" at desktop and phone width, with labelled sample data.
One is chosen.

**UI done means:** works at phone width; every action reachable by keyboard with
visible focus; dialogs trap and restore focus; each screen has loading, empty and error states.

## 10. Schedule

Original estimate 12.0 h. Approved additions (G1-G9 in DECISIONS.md) add about 2.5 h of
estimate, to be checked against real time **after the delivery engine**.

| #   | Step                                                                                     | Hours (estimate) |
| --- | ---------------------------------------------------------------------------------------- | ---------------- |
| 1   | Spike, research, isolation experiment (done)                                             | 2.0              |
| 2   | Scaffold, schema, test harness                                                           | 0.75             |
| 3   | Ingestion, four verifiers, dedup, fan-out, subjects                                      | 1.45             |
| 4   | Delivery engine: objects, claim, backoff, probe mode, sweeper; deployed tests            | 2.25             |
|     | **Time check:** about 1.25 h of wall clock used through step 4, against 6.45 h estimated |                  |
| 6   | Incidents and alert                                                                      | 1.05             |
| 7   | Replay and customer lookup                                                               | 0.95             |
| 9   | Three visual directions, choose one                                                      | 0.5              |
| 10  | UI, including phone, keyboard, loading and empty states                                  | 3.5              |
| 11  | Security checks and access key                                                           | 0.5              |
| 12  | Deploy and verify                                                                        | 0.5              |
| 13  | README, PRODUCT, ARCHITECTURE, AI export, video, Paxel                                   | 1.95             |

**Do not cut without asking:** tests for accepted events and the alert, and UI polish on
the home and event screens.

`PRODUCT.md` and `ARCHITECTURE.md` are about one page each, in the PO's words; the AI
supplies notes. Exported sessions have secrets and personal data redacted; the brief's
text stays.

## Known problems

- Destination and generic-source secrets are stored unencrypted by Latch in D1. The
  API never returns them after creation.
- A destination that answers slowly but successfully is not limited by probe mode.
- Delivery is at least once; consumers must deduplicate.
- Alerts are sent at least once and can repeat.
- No ordering guarantee.
- Bulk replay is not paced.
- Latch cannot detect its own downtime.
- "Check Stripe for missed events" has been run only against a Stripe CLI sandbox
  with `stripe trigger` events, not a live account or a large window. The sandbox
  key expires.

## 11. Comparable products

| Product                                                                                      | Relevant behaviour                                                                                    |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Hookdeck](https://hookdeck.com/docs)                                                        | Closest match: inbound, issues, bulk retry, mock destinations; free 10k events/month, 3-day retention |
| [Svix](https://docs.svix.com/retries)                                                        | 8 attempts over about a day; disables failing endpoints; recover and replay-missing                   |
| [Convoy](https://getconvoy.io/docs)                                                          | Inbound and outbound; idempotency keys; self-hosted option                                            |
| [Inngest](https://www.inngest.com/pricing)                                                   | Durable execution, a different category                                                               |
| [Cloudflare Queues](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) | At-least-once building block; no replay UI found                                                      |

Latch does not try to match Hookdeck's breadth. Its angle: who was affected, what
recovered, and what needs you.
