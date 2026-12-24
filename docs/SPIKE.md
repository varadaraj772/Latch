# Deployment spike, 2026-12-24

The throwaway code was deleted after the spike; it is in git history. Deployed to a personal Cloudflare account (plan not checked), D1 region APAC, Wrangler 4.177.0.

## Result

A deployed Worker delivers to a separate sink Worker over public HTTP, from a request
handler and from a queue consumer, **only with `global_fetch_strictly_public`**.
Without the flag the same call returned HTTP 404 `error code: 1042`.

## Cases (request timeout 10 s; values as recorded in D1)

| Path    | Case        | Outcome    | HTTP | Request ms |
| ------- | ----------- | ---------- | ---- | ---------- |
| request | ok          | succeeded  | 200  | 52         |
| request | fail        | http_error | 500  | 53         |
| request | slow (4 s)  | succeeded  | 200  | 4071       |
| request | hang (15 s) | timeout    | none | 10001      |
| queue   | ok          | succeeded  | 200  | 59         |
| queue   | fail        | http_error | 500  | 59         |
| queue   | slow (4 s)  | succeeded  | 200  | 4068       |
| queue   | hang (15 s) | timeout    | none | 10000      |

Run IDs: request `355c241a-15a1-49c9-95ea-1fa8fbbcc520`, queue `2f744e30-0356-4b9b-8d0d-377cf5652061`.

## Platform logs (`wrangler tail`)

- Sink logged receipt of all four queue-path requests by `webhook-id`; `/hang` ended `canceled`, so the caller's abort reached it.
- Queue consumer, batch of 4: CPU 7 ms, wall 10,364 ms.
- The request-path run is evidenced by the sink's echoed response stored in D1; its invocation did not appear in the tail capture.

## Isolation probe (no in-flight cap yet; one run)

36 messages: 30 healthy, 6 hanging, `max_batch_size = 5`. Run `c5730e8f-b61b-40e2-9fc6-ec6dbe83e797`.
Time from enqueue to finished:

| Kind    | min    | median | p95    | max    |
| ------- | ------ | ------ | ------ | ------ |
| healthy | 2.4 s  | 27.3 s | 38.1 s | 38.1 s |
| hang    | 12.3 s | 37.3 s | 44.6 s | 48.1 s |

**The plan's target (95% of healthy deliveries within 5 s) is not met by this setup.**
Likely cause (inference, not verified): a batch is not finished until its slowest
delivery is, and consumer concurrency did not scale up during the burst.

## Not established

- Whether an in-flight cap fixes this. On its own it probably will not, because an
  admitted hanging delivery still holds its batch for 10 s.
- The CPU limit for queue consumers on Free, and which plan the account is on.
