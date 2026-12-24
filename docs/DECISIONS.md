# Decision log

Owner: product owner (PO). Proposals come from the AI engineering partner (AI).
"Accepted" means the PO agreed. "Proposed" means awaiting PO approval.

## Accepted (PO, 2026-12-24)

| # | Decision | Origin | Reason |
|---|---|---|---|
| D1 | Vite + React instead of Next.js | AI | 10 ms CPU on Workers Free; no SEO or server-rendering need |
| D2 | Hono for the Worker API | AI | Small router for one Worker |
| D3 | D1 is the source of truth; Queues only signal work | AI | Free queue retention is 24 h; delivery rows act as the outbox |
| D4 | Extra feature is affected customers | AI | The problem statement says the engineer cannot tell which customers were affected |

## Changes requested by the PO on review of the first plan (2026-12-24)

The first plan was not approved. The requirement in each row is the PO's and the
resolution is the AI's. Status of these is in the next section.

| # | PO requirement | Proposed resolution |
|---|---|---|
| C1 | Requirement 3 is not met without an alert: one Slack-compatible notification when an incident opens, sent once, not per failed delivery | One alert per incident, enforced by one open incident per destination. Opens on a 3rd failed attempt or a dead delivery. **Caveat for PO:** a crash between Slack accepting and Latch recording sends it twice |
| C2 | Home screen is "what needs you", replacing overview and incidents screens | "Needs you" home; incident detail is a drill-in |
| C3 | 3 visual directions before UI code; UI gets at least 3.5 h incl. phone, keyboard, loading and empty states | 0.5 h for directions plus 3.5 h build |
| C4 | Define customer matching: no ID, same person across Stripe and Shopify, GitHub | Exact normalised email only across providers; "Unidentified" bucket; repositories are not customers |
| C5 | What Riya can do per provider when Latch may have missed events; smallest useful version | Copyable recovery guide per source; no provider API keys or calls |
| C6 | State the ordering guarantee | No ordering guarantee; consumers check current state |
| C7 | Revised plan fits 12 h and states the cuts | Exactly 12.0 h with no slack; cuts and cut order in [PLAN.md](PLAN.md) |

## Approval of revision 2, with changes (PO, 2026-12-24)

Spike approved. C1-C7 accepted as amended below.

| # | Decision (PO) | Note |
|---|---|---|
| R1 | Keep the per-destination in-flight cap; test that a healthy destination is prompt while another hangs | Requirement 6 depends on it. Reverses proposed cut P1 |
| R2 | No incident on the third attempt. Open on a dead delivery, or no success and failing for 15 minutes; much shorter window on the fast preset | Replaces the trigger in C1. AI set the fast window to 60 s |
| R3 | A destination can be added and sources routed to it in the UI; adding a source is documented | Confirmed in PLAN section 9 |
| R4 | Stay at 12 h; cut heartbeat-gap detection and resolved-incident history | AI also cut subject/time event filters and folded the simulator step into the spike |
| R5 | Unencrypted destination secrets acceptable for the demo; never returned after creation; listed as a known problem | Accepts cut P4 |
| R6 | "Sent at least once" is the alert wording | Settles the caveat in C1 |

Cuts P2 (no source screen), P3 (retry presets) and P5 (no replay pacing) stand.

## Open

- Workers Free or Paid. AI recommends starting on Free.
- Reviewer access. AI recommends one access key supplied with the submission.
- Whether the assignment mandates any part of the original stack.
