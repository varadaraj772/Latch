# Architecture

## An event's path

When a provider like Stripe, Shopify or GitHub sends a webhook, it reaches Latch through a unique intake URL. Latch verifies the provider signature and saves the event along with one delivery record for every destination connected to that source, in a single D1 transaction. It only returns `202` after that transaction succeeds.

Once the event is saved, Latch wakes the Durable Object for each destination that needs to receive it. Each destination has its own Durable Object managing delivery, while the actual event and delivery data stays in D1. A cron job runs every minute as a fallback, picking up anything that is due but didn't get woken up.

```mermaid
flowchart LR
  P[Stripe / Shopify / GitHub] -->|webhook| I[Intake: verify signature]
  I -->|one transaction| DB[(D1: event and deliveries)]
  I -->|202 after saving| P
  I -->|wake| O[One Durable Object per app]
  C[Cron, every minute] -->|wake if due| O
  O <-->|claim and record| DB
  O -->|signed request| A[Your app]
  O -->|alert| S[Slack]
  C -->|alert| S
```

## Data model and delivery safety

The main tables are `sources`, `destinations`, `routes`, `events`, `deliveries`, `attempts` and `incidents`.

Sources represent webhook providers, destinations represent receiving applications, and routes connect the two. Events store incoming payloads, with a unique constraint on `(source, provider_event_id)` to prevent duplicate ingestion. Deliveries track the status of sending each event to each application. Attempts preserve the history of individual tries, while incidents track failures and recovery for each destination.

There are also supporting tables for replay batches, outages, heartbeats, rejected intake requests and playground usage.

Before sending a delivery, Latch creates a 30-second lease and records the attempt. A lease is basically a temporary claim on a delivery. It prevents multiple workers from processing the same delivery at once. If a worker crashes, the lease expires and the delivery can be picked up again. The attempt is marked as unknown because Latch can't be certain whether the receiving application got the request.

This means duplicate delivery is still possible. An application might have processed the request just before Latch crashed. To handle this, Latch keeps the same `webhook-id` across retries and manual resends. The receiving application should verify the signature and store that ID in the same transaction as its business operation, skipping IDs it has already processed.

Ordering isn't guaranteed either, so applications should check the current state before applying changes that depend on event order. Generic sources without an event ID header treat repeated requests as separate events.

## Handling failing applications

Each destination can process up to three requests concurrently. After three consecutive failures, Latch stops normal delivery and starts probing the application instead. A probe is one of the real waiting events, sent by itself to check whether the application has recovered. If it succeeds, normal delivery can resume.

If an application accumulates an hour of timeouts within a day, concurrency is reduced to one request at a time.

This isolation is why I moved away from Cloudflare Queues. In a small test of 36 deliveries, a healthy destination maintained p95 latency of around 0.6–0.7 seconds while another destination was hanging. With a shared queue, the result was around 38–42 seconds. Claude Code ran these tests, and the results are documented in `docs/ISOLATION.md`.

Retries start at 10 seconds and multiply by three, up to a maximum of 10 minutes. Latch makes up to 10 attempts. Probes don't count towards these. Failing destinations can have their events held for 24 hours, and an incident opens after 15 minutes of continued failure. Practice applications use a faster retry schedule.

Claude Code also ran the crash recovery test on the deployed application. The Durable Object was killed with three requests in flight, and all 12 deliveries succeeded within 49 seconds. The results are in `docs/VERIFICATION.md`.

## What happens at 100x scale?

By 100x, I mean 100 times the estimated free-tier write capacity: roughly 1,300 incoming events per day with three destinations, or around 130,000 incoming events per day. This is an estimate, not a tested limit.

The first concern is the D1 free daily write limit.

During testing, database reads also reached around 75% of the daily allowance. Claude Code traced that to a lookup that was scanning every successful delivery, and added an index to avoid it.

Beyond that, the shared database is likely to become a bottleneck, especially as event history grows. There is also a risk of backlogs for busy destinations because each one is limited to three concurrent requests.

I haven't load-tested the system at 100x, so these are expected constraints rather than measured failures. If I had to scale it first, I'd start with database usage and query performance, then look at event retention and destination-specific throughput.
