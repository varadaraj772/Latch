# One real GitHub push, end to end

Recorded on 2026-12-24 from the deployed app, with the webhook on this repository (event: push, content type: application/json, SSL verification on). Names, email addresses, the payload, the signature and the ingest address are left out.

## What GitHub reports

From the webhook's delivery list (`gh api repos/{owner}/{repo}/hooks/{id}/deliveries`):

| Delivery ID                            | Event | Response | Duration |
| -------------------------------------- | ----- | -------- | -------- |
| `c71188fa-ff7e-11f1-833b-3e2c34319856` | push  | 202      | 0.67 s   |
| `9a9994c0-ff7e-11f1-8196-31731c5bb312` | ping  | 202      | 0.57 s   |

## What Latch saved

- Event type `push`, from GitHub, received 2026-12-24T09:45:40.428Z
- GitHub delivery ID `c71188fa-ff7e-11f1-833b-3e2c34319856` (matches the list above)
- Branch `refs/heads/main`, head commit `bd104a1`, repository read from the payload
- `x-github-event: push`, `content-type: application/json`, `x-hub-signature-256` present and accepted
- Body: 8192 bytes (not copied here)

## Delivery to the practice apps

| App            | Status    | Attempts | Answers | Took  |
| -------------- | --------- | -------- | ------- | ----- |
| Fulfilment app | succeeded | 1        | 200     | 12 ms |
| Shop app       | succeeded | 1        | 200     | 11 ms |

Each app was sent its own `webhook-id` (2 apps, 2 ids).

## Screens

- [The row in Events](events-row.png)
- [The event's page](event.png)

The GitHub events were deleted from Latch after this was recorded, so these screens can no longer be opened.
