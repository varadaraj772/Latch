# Destination isolation experiment, 2026-12-24

The spike code has since been deleted; it is in git history. Raw results with run IDs: [isolation-results.json](isolation-results.json).
Cloud resources were deleted afterwards.

## Test

One burst of 36 deliveries: 30 to a healthy receiver, 6 to one that hangs until the 10 s
timeout, interleaved. One attempt each, no retries. Time is from enqueue to result recorded.
Three rounds per design, interleaved. Ranges below are across rounds.

| Design                                     | Healthy median | Healthy p95   | Healthy within 5 s (of 30) | All 36 done |
| ------------------------------------------ | -------------- | ------------- | -------------------------- | ----------- |
| Spike baseline: one queue, batch 5         | 27.6-31.4 s    | 38.4-42.2 s   | 0, 4, 4                    | 48-52 s     |
| (a) Batch size 1, `max_concurrency = 50`   | 31.0-32.2 s    | 33.9-35.6 s   | 0, 0, 0                    | 43-45 s     |
| (b) Slow queue, destination not yet marked | 16.3-17.8 s    | 18.9-20.3 s   | 4, 4, 4                    | 39-41 s     |
| (b) Slow queue, destination already marked | 4.2-7.6 s      | 6.4-9.5 s     | 15, 0, 20                  | 14-17 s     |
| (c) Durable Object per destination, cap 3  | **0.5-0.7 s**  | **0.6-0.7 s** | **30, 30, 30**             | 20.4-20.5 s |

Target in the plan: 95% of healthy deliveries within 5 s. Only (c) met it.

## Cost per delivery attempt

Computed from published pricing, not read from account analytics.

| Design        | Queue operations (10,000/day free)             | Other                                                                                            |
| ------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Baseline, (a) | 3                                              | (a) runs one consumer invocation per message                                                     |
| (b)           | 3; 6 when a message is moved to the slow queue |                                                                                                  |
| (c)           | 0                                              | Durable Object: up to about 2 requests and 3 rows written (100,000/day free each), plus duration |

Duration is the limit to watch for (c): an object is billed while it waits on a request
(128 MB, [lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/),
[pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)). One object busy
all day is about 11,000 of the free 13,000 GB-s. A hung 10 s attempt costs about 1.3 GB-s
alone, about 0.43 when three overlap. Backoff keeps a dead destination idle most of the time.

## Reading the results

- (c) isolates by construction: each destination has its own object and its own cap.
- (a) did not help. `max_concurrency` is only a ceiling; our inference is that autoscaling
  did not react within a burst this short.
- (b) depends on already knowing the destination is slow, and was inconsistent even then.
- (c) finishes the hanging work later than warm (b) because it sends only 3 at a time. That is the cap.

## Not tested

- Queue designs with an in-flight cap added (only (c) had one).
- A sustained load of 100 events over 10 s, many destinations, or retries.
- Object restart or redeploy in mid-delivery, and alarm-based retry scheduling.

## Recommendation (awaiting PO decision)

Use one Durable Object per destination and **remove Queues**. D1 stays the source of truth.
The object holds only delivery IDs, enforces the cap, and uses its alarm to schedule retries.
The per-minute sweeper re-sends anything due that an object has lost.
