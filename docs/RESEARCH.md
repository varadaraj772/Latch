# Research and product directions

Written 2026-12-24, **after** the first two plans and the deployment spike. It should
have come first. The product owner then chose **direction A**
([DECISIONS.md](DECISIONS.md)).

## 1. The problem

Riya's team of three lost events in a 20-minute outage. They could not tell what was
missed, who it affected, or recover all of it.

## 2. Hard parts and promises we cannot make literally

| Requirement or wish                          | What is actually possible                                                              |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| "Never lose an event"                        | Only for events Latch accepted. If Latch is down, recovery depends on the provider     |
| "Process exactly once"                       | At-least-once delivery. A destination can act and Latch can crash before recording it  |
| "One destination never blocks another"       | Separate records are easy; separate capacity is not. The [spike](SPIKE.md) failed this |
| Automatic recovery and no ordering surprises | Retries reorder events                                                                 |
| Replay                                       | Re-sends old state, which can overwrite newer state                                    |
| "Which customers?"                           | Only if the payload identifies one, and GitHub's do not describe customers             |
| Test without a server                        | Simulators prove our handling, not a real provider's behaviour                         |

## 3. How this is handled today

### Providers

| Provider                                                                                                 | Automatic retry                                          | Manual recovery                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Stripe](https://docs.stripe.com/webhooks/process-undelivered-events)                                    | Up to 3 days (live mode)                                 | List events, 30 days; Dashboard resend, 15 days                                                                                                                                                    |
| [Shopify](https://shopify.dev/docs/apps/build/webhooks/troubleshoot)                                     | 8 times in 4 hours; Admin API subscriptions then removed | Logs, 7 days; [reconcile by querying](https://shopify.dev/docs/apps/build/webhooks). No redelivery found                                                                                           |
| [GitHub](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks) | None                                                     | Redeliver, past 3 days. GitHub publishes a [scheduled redelivery script](https://docs.github.com/en/webhooks/using-webhooks/automatically-redelivering-failed-deliveries-for-a-repository-webhook) |

### Gateways and open source

| Product                                        | Direction | Notes                                                                                                                                                                                               |
| ---------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Hookdeck](https://hookdeck.com/docs/events)   | Inbound   | [Issues](https://hookdeck.com/docs/issues) grouped by connection, status or error. Payload search and custom columns (such as `customer.id`). [Free: 3-day retention](https://hookdeck.com/pricing) |
| [Convoy](https://github.com/frain-dev/convoy)  | Both      | Elastic License 2.0; Redis queue by default. [Payload search](https://github.com/frain-dev/convoy/blob/main/docs/event-search.md) needs a paid entitlement                                          |
| [Svix](https://github.com/svix/svix-webhooks)  | Outbound  | MIT; needs PostgreSQL                                                                                                                                                                               |
| [Outpost](https://github.com/hookdeck/outpost) | Outbound  | Apache-2.0; needs PostgreSQL, Redis and a queue                                                                                                                                                     |
| [Hook0](https://hook0.com/)                    | Outbound  | SSPL-1.0                                                                                                                                                                                            |

Inngest (durable execution) and Cloudflare Queues (a building block) solve adjacent problems.

### DIY

| Approach                                       | Gap                                                                                 |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| Handler writes to a database, then a job queue | Works if built carefully. Retry history, replay and alerting are all yours to build |
| Provider scripts (GitHub's, above)             | One provider each, only within its window                                           |
| [smee.io](https://github.com/probot/smee.io)   | Stores nothing; offline means lost                                                  |
| [webhook.site](https://docs.webhook.site/)     | Inspection tool; free URLs expire after 7 days or 100 requests                      |

Not verified: Stripe CLI and ngrok inspector behaviour (pages returned 404), Svix
hosted search, Convoy and Hook0 pricing for these features.

## 4. Where existing products miss a 3-person team

These are judgements, not measured findings.

- **They group by plumbing.** Connection and error code, not "who is affected". Hookdeck can _search_ for a customer; we found no product that _groups_ failures by customer.
- **Short free retention.** With 3 days, a Friday failure noticed on Monday is at the edge.
- **Self-hosting is a second system to run**, with its own database and queue.
- **They start at their own front door.** We found no gateway that pulls missed events from the provider. That is the exact failure in Riya's story.

The customer gap is real but narrow. A competitor could close it with one saved view.

## 5. Three directions

All three keep the required base: durable ingestion, fan-out, retries, attempt
history, replay, a playground and one alert. They differ in what Latch is _for_.

|                     | A. Triage queue                                  | B. Customer ledger                                                               | C. Outage recovery                                                     |
| ------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Riya's moment       | "Something is failing now"                       | "Customers are complaining. Who is affected?"                                    | "We're back up. Did we lose anything?"                                 |
| Core screen         | Needs you: open incidents and their actions      | Customers with incomplete events, each with a timeline                           | A time window per source: arrived, delivered, failed, missing          |
| Extra feature       | Affected customers on each incident              | "Recover this customer": replay their events oldest first, stopping at a failure | Reconcile with the provider: pull and redeliver what Latch never got   |
| Feels like          | A calm on-call inbox                             | A support desk                                                                   | An audit                                                               |
| Cut                 | Reconciliation (guide only), deep search         | Incident screen, most destination health, cross-provider extras                  | Customer matching, Shopify reconciliation, rich playground             |
| Main risk           | Reads as a smaller Hookdeck with one more column | Identity is often missing; a GitHub outage shows no customers                    | Needs provider API keys; reviewers cannot try it without real accounts |
| Fit in 12 h (guess) | Planned for                                      | Tight: ordered replay is new engine work                                         | At risk: two provider integrations plus their failure cases            |

What would tip each:

- **A** if the brief's screens and reliability matter more to graders than a distinctive idea.
- **B** if support conversations are the painful part. It is also the only one that gives any ordering help.
- **C** if "recover what was missed" is the heart of the brief. It is the most distinct and the least certain.

A cheap version of C (the copyable recovery guide already planned) can be added to A or B.

Other extra features considered and set aside: payload transformations (does not address
the problem), automatic circuit breaking (the in-flight cap covers the urgent part),
and provider-silence alerts (needs traffic baselines we will not have).

## 6. Free-tier limits and stack

| Part                                                                                   | Free limit                                                                                                                                                                        |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Workers](https://developers.cloudflare.com/workers/platform/limits/)                  | 100,000 requests/day; 10 ms CPU per request; 6 connections awaiting headers                                                                                                       |
| [D1](https://developers.cloudflare.com/d1/platform/pricing/)                           | 5M rows read and 100,000 written per day; 500 MB per database                                                                                                                     |
| [Queues](https://developers.cloudflare.com/queues/platform/pricing/)                   | 10,000 operations/day; 24 h retention                                                                                                                                             |
| [Cron](https://developers.cloudflare.com/workers/platform/limits/)                     | 5 triggers per account                                                                                                                                                            |
| [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) | SQLite only; 100,000 requests and 13,000 GB-s/day. [Awaiting a fetch is billed as duration](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) |

Workers, D1, Queues and Cron fit a demo under any direction. Whether Queues alone can
isolate destinations is open; the next experiment compares it with Durable Objects.

## 7. Product owner's view (given after this research)

Riya's most urgent moment: a customer says they paid and got nothing; she needs what
failed, who else is affected and how to resend safely. Feel: calm and plain, like an
incident log, with what needs her first.
