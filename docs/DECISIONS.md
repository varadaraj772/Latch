# Decision log

PO = product owner (makes decisions). AI = engineering partner (researches and proposes).

**Order of work, as it happened (all 2026-12-24):** first assessment → PO review with six
changes → plan revision 2 → PO approval with changes → plan revision 3 → deployment spike →
research and three product directions. **Research came after the spike, not before.**
This log was put into its current form at that last step.

## Product direction: A, triage queue (PO, 2026-12-24)

| Options ([RESEARCH.md](RESEARCH.md) section 5)            | PO choice |
| --------------------------------------------------------- | --------- |
| A. Triage queue · B. Customer ledger · C. Outage recovery | **A**     |

The PO's view, which the choice rests on:

- **Riya's most urgent moment:** a customer says they paid and got nothing, and she needs to know what failed, who else is affected and how to safely resend.
- **Feel:** calm and plain, like an incident log. What needs her comes first.

## Decisions

"None presented" means no alternative was put forward at the time.

| #   | Decision                                     | Options                                                                                                 | PO chose                                                          | Proposed by             |
| --- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------- |
| D1  | Frontend                                     | Next.js (PO's starting proposal); Vite + React                                                          | Vite + React: 10 ms CPU on Workers Free, no server rendering need | AI                      |
| D2  | API router                                   | None presented                                                                                          | Hono                                                              | AI                      |
| D3  | System of record                             | Rely on the queue; D1 rows as outbox with Queues only signalling                                        | D1                                                                | AI                      |
| D4  | Extra feature                                | Incident Impact View (PO's proposal); affected customers                                                | Affected customers                                                | AI                      |
| C1  | Alerting                                     | No alert (AI's first plan); one per failed delivery (rejected in the request); one per incident         | One per incident                                                  | PO                      |
| C2  | Home screen                                  | Separate overview and incidents; one "what needs you" screen                                            | One screen                                                        | PO                      |
| C3  | UI time and process                          | 2.5 h, no visual step (AI); 3 visual directions then at least 3.5 h                                     | 3 directions, 3.5 h                                               | PO                      |
| C4  | Customer matching                            | Undefined (AI's first plan); exact email across providers, "Unidentified" bucket, repositories separate | Accepted as written                                               | PO asked, AI defined    |
| C5  | Missed events                                | Nothing (AI's first plan); recovery guide per source                                                    | Recovery guide                                                    | PO asked, AI defined    |
| C6  | Ordering                                     | Unstated (AI's first plan); no guarantee                                                                | No guarantee                                                      | PO asked, AI defined    |
| R1  | Per-destination in-flight cap                | Cut to save time (AI); keep and test                                                                    | Keep                                                              | PO                      |
| R2  | Incident trigger                             | 3rd failed attempt (AI); dead delivery, or failing with no success for 15 min                           | Latter; AI set 60 s for the fast preset                           | PO                      |
| R3  | Sources and destinations                     | Manage both in UI; destinations in UI, sources by command line                                          | Latter                                                            | AI, PO confirmed        |
| R4  | Schedule                                     | 13 h (AI suggested); hold at 12 h with cuts                                                             | 12 h                                                              | PO                      |
| R5  | Destination signing secrets                  | Encrypt at application level; store as is for the demo                                                  | Store as is, never return after creation, list as known problem   | AI, PO added conditions |
| R6  | Alert guarantee                              | At most once; at least once                                                                             | At least once                                                     | AI, PO accepted         |
| R7  | Source screen, retry settings, replay pacing | Build; cut                                                                                              | Cut: seeded sources, two presets, cap of 500                      | AI                      |
| R8  | The company's brief in the repo              | Track it; keep it out                                                                                   | Untracked and removed from the unpushed commit                    | PO                      |

## Where the PO overruled the AI

| AI position                                                             | PO decision                         | Effect                                             |
| ----------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------- |
| First plan had no alert                                                 | Persistent failures need one (C1)   | Added                                              |
| Separate overview and incidents screens                                 | One "needs you" screen (C2)         | Simpler and sharper                                |
| 2.5 h of UI, straight to code                                           | Visual directions first, 3.5 h (C3) | Cuts elsewhere                                     |
| First plan left customer matching, missed events and ordering undefined | Define all three (C4-C6)            | Added sections                                     |
| Cut the in-flight cap                                                   | Keep it (R1)                        | The spike later showed isolation is a real problem |
| Open incidents on the 3rd attempt                                       | Wait for dead or 15 minutes (R2)    | Fewer false alarms                                 |
| Allow 13 h                                                              | Stay at 12 (R4)                     | Further cuts                                       |
| Proceeded to build planning without research or product directions      | Do both before the scaffold         | This step                                          |

## AI errors

- Did not read `ASSIGNMENT.md` when it appeared, and committed it with `git add -A`. Removed from the commit before any push.
- Planned around one product direction without offering alternatives.
- The first engine let a hanging destination receive 5 requests before probe mode, not the 3 in the arithmetic given to the PO. A test caught it; the limit now shrinks with each failure.
- The sweep and expiry queries read every waiting row, which thousands of held deliveries would have pushed past D1's free read limit. Found when costing R13; fixed and now tested.
- Estimated 2,500 events a day before measuring; the measured figure is about 1,300.
- Installed a deprecated test package; switched to its renamed successor before writing tests.

## Cuts accepted to pay for research and the isolation test (PO, 2026-12-24)

| Cut                                                                        | Hours (estimate) | PO condition                                   |
| -------------------------------------------------------------------------- | ---------------- | ---------------------------------------------- |
| Recovery guide is a documentation page, not an in-app screen               | 0.5              | Linked from the app                            |
| No merging one person across Stripe and Shopify (reverses that part of C4) | 0.35             | The UI must not claim a count of unique people |
| Bulk replay only from an incident                                          | 0.25             |                                                |
| No manual incident close; destination name and preset fixed after creation | 0.15             |                                                |
| Events filtered by status and destination (the AI proposed status only)    | 0.1              | Destination filter added by PO                 |
| README and ARCHITECTURE reuse PLAN and RESEARCH text                       | 0.15             | See gap G7                                     |

## Open: gaps found when the company brief arrived

The brief was added after plan revision 3 and research. None changes direction A. All are
**undecided**; the resolutions are AI proposals.

| #   | Gap                                                                                                   | Proposed resolution                                                                   | Hours (guess) |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------- |
| G1  | No way to look up the complaining customer: subject filtering and payload search were both cut        | Exact lookup by customer email or ID on the Events screen                             | 0.25          |
| G2  | More services are coming, but a new source needs the command line, and a new provider needs code      | A generic HMAC source type, added in the UI (reopens R3 and R7)                       | 0.6           |
| G3  | With 1 h backoff cap, a destination back after 20 minutes can wait about 40 more                      | Cap at 10 min with 10 attempts; a success releases that destination's waiting retries | 0.2           |
| G4  | Reviewers must fail a receiver and bring it back; the plan does not say where that switch lives       | A behaviour switch on each simulator destination, applied when each request is sent   | 0.15          |
| G5  | The alert goes to the sink, which reviewers cannot read                                               | Show the alert text and send status on the incident                                   | 0.1           |
| G6  | Not scheduled: demo video, Paxel report, PROMPTS.md, publishing the repo, hours spent                 | Schedule them                                                                         | 1.0           |
| G7  | PRODUCT and ARCHITECTURE must be short and in the PO's own words; the accepted docs cut assumes reuse | AI drafts answers as notes, PO writes the two pages                                   | PO time       |
| G8  | Raw sessions must be submitted; they contain the brief's text and email addresses                     | Redact both when exporting                                                            | 0.2           |
| G9  | Long payloads and hundreds of events are not named in the screen plan                                 | Pagination and a collapsible payload view, inside the UI hours                        | 0             |

## Delivery design: one Durable Object per destination (PO, 2026-12-24)

| Options ([ISOLATION.md](ISOLATION.md))                                 | Healthy p95 while another destination hangs | PO choice                            |
| ---------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------ |
| (a) batch size 1 · (b) slow queue · (c) Durable Object per destination | 34-36 s · 6-20 s · 0.6-0.7 s                | **c**, replacing Queues (changes D3) |

G1-G9 above are **accepted**. G7: the PO writes PRODUCT and ARCHITECTURE from AI notes.

PO conditions:

| #   | Condition                                                                                                                                   | Resolution (AI)                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| R9  | Two or more hanging destinations must not exhaust the daily duration allowance                                                              | Probe mode plus a daily timed-out budget; arithmetic in PLAN section 4 |
| R10 | D1 stays the source of truth; a sweep recovers lost wake-ups and alarms; test that, a restart mid-delivery, and 100 events in 10 s deployed | Objects hold no delivery data; cron wakes destinations with due rows   |
| R11 | Exports redact secrets and personal data only; keep the brief                                                                               | Replaces the redaction of the brief proposed in G8                     |
| R12 | Time check after the delivery engine; ask before cutting tests for accepted events or the alert, or home and event screen polish            |                                                                        |

AI design choices made while applying these, open to challenge:

- Objects store no delivery IDs (ISOLATION.md had proposed that they would), so there is only one copy of the state.
- Probe mode changes when a delivery goes dead: held deliveries use no attempts and expire after 1 hour.
- Generic-source secrets live in D1, because a secret typed into the UI cannot become a Worker secret.

## Time check after the delivery engine (2026-12-24, 10:50)

About 1.25 h of wall clock since the project folder was created, including review.
Steps 1-4 were estimated at 6.45 h. About 10.75 h of the budget remains against 8.95 h of
estimated work. Not behind; no cuts proposed.

## Holding deliveries during an outage (PO, 2026-12-24)

| Options                                                                                        | PO choice                                    |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Give up on held deliveries after 1 hour (AI) · hold 24 hours and deliver when a probe succeeds | **Hold 24 hours** (R13, PO overruled the AI) |

R13 as worded covers never-attempted deliveries. The AI extended it, and says why: probes
rotate through waiting deliveries, so each would otherwise become "attempted" and die
under the old rules. So nothing expires before 24 hours while a destination is in probe
mode, and probes do not count against retry limits. **Open to challenge.**

The PO also directed that spare time goes to design, not new features.

## Visual direction (mockups in [design/](design/index.html))

| Options                                         | Ordered by                | PO choice                        |
| ----------------------------------------------- | ------------------------- | -------------------------------- |
| A. Logbook · B. Triage desk · C. Who is waiting | time · problem · customer | **A, with a three-line summary** |

PO conditions, carried over from the choice of product direction:

- The customer lookup is at the top of home.
- One clear action per line.
- All current problems are visible on a phone's first screen.
- The all-clear state is useful.

The summary was the AI's proposed fix for A's weakness on a phone.

## Alert wording and secrecy (PO, 2026-12-24)

- Store, return and log only an alert error's type, never its message (the AI found the risk; the PO asked for the fix and a test).
- The alert says what is failing and how, how many events, that Latch holds them and until when, and what to do. A short message follows when the incident resolves, if the first was delivered.
- Times in messages use one configured zone (`DISPLAY_TIME_ZONE`; AI set Asia/Kolkata).

## Open

- Workers Free or Paid. AI recommends starting on Free.
- Reviewer access. AI recommends one access key supplied with the submission.

## UI build notes (2026-12-24)

- **Plain CSS, not Tailwind.** The plan proposed Tailwind. The chosen mockup was already hand-written CSS, so it was ported as is: one file, no extra dependency. AI's call, open to overrule.
- **The page is public, the data is not.** The built app is static; every `/api` call needs the access key. A link ending in `#key=…` signs a phone in; the fragment is not sent to the server and is removed from the address bar.
- **Lookup results show on the home screen** until the events list screen exists.
- **AI error:** commit 9bafbec was made while one test was failing, because the commit command did not depend on the test result. The test's URL was wrong, not the code; fixed in 9578509. Commits now run only after typecheck and tests pass.

## First UI rejected; second direction (2026-12-24)

**PO rejected the first UI** (direction A, the logbook, built in b3cb3c8; [picture](design/first-ui-rejected.png)). Reasons, in the PO's words: "it repeats each problem, shows raw JSON and uses internal words I couldn't understand." This overrules the AI's build, and replaces the earlier choice of direction A.

**New direction: the PO's two sketches (phone and laptop), made in a separate Claude chat**, not in this coding session. A headline naming the most serious problem, a diagram of senders → Latch → apps, and one card per problem with the one thing to do.

What the AI changed from the sketches, because they used made-up data:

- The healthy Shop app was missing from the diagram; it is shown.
- "Kept until Friday 11:34" is the oldest event's time, so it says "The oldest is kept until".
- "Returned errors" is used only for error responses; timeouts and connection failures say so.
- Refused requests are counted over the last 24 hours, and the card says so.
- A footer says which apps are practice apps, since "(simulator)" was removed from their names.

Not changed, and worth knowing:

- The sketch states the worst problem three times (headline, diagram, card). It was followed; each has its own job.
- The arrows do not show which app gets which sender's events.
- "Working" means the last send succeeded. Latch does not health-check apps.
- "2 Stripe requests" means two requests to the Stripe address with a bad signature. Latch cannot prove Stripe sent them.

Also: the earlier "plain CSS, mockup A" note still holds for plain CSS; the look is now IBM Plex Sans (self-hosted) on grey with white panels, not the forest-green logbook.

## Recovery guide moved into the app (2026-12-24)

The PO asked why it was a separate `recovery.html`. **There was no real reason.** The AI first wrote it as a static file because it was only text, then kept it that way out of habit, turning it into a second build entry to share the styles. It is now a screen in the React app, so it has the same header as everything else.

One thing the old page did by accident was kept on purpose: the guide is **readable without signing in**, since it is generic provider instructions and may be wanted when something else is wrong. Signed-out visitors see the header without Sign out. `/recovery#stripe` opens a provider; old `/recovery.html` links still work.

## Diagram removed from home (2026-12-24)

**PO's call:** remove the senders → Latch → apps diagram, and put one line under the headline naming the apps that are working. This replaces the diagram from the sketches. With a made-up failing app, the first problem card moved up 134px on a laptop and 180px on a phone.

Added by the AI: when nothing needs attention, apps that are retrying or have never been sent anything get their own line, so that screen still names every app. Home no longer shows when each sender last sent, or each app's last delivery time.

## Sample cap and alerts in the app (2026-12-24)

- **500 sample events a day** (PO asked for a cap; the number is the AI's). By the earlier measurement, about 1,300 events a day at three apps fit the free plan's writes, so samples can use under half. Counted in D1 in one statement; resets at midnight UTC with the plan's own allowance. Real webhooks are not limited.
- **Alerts are shown** on the problem's card and in a folded list at the bottom of home, so they can be read after the app recovers. No separate incident screen. The exact stored text is shown; the AI reworded new messages to drop "holding" and "replay".

## Adding apps and sources (2026-12-24)

One screen, "Setup", for both. PO's asks: a generic signed source, unsafe app addresses blocked, secrets shown once. The AI's choices within that:

- **Addresses:** https on the standard port, a public domain name, no user name or password, not Latch itself. Cloudflare already refuses fetches to private addresses ([docs](https://developers.cloudflare.com/workers/runtime-apis/fetch/)); `global_fetch_strictly_public` is _not_ what does that. A public name that points somewhere private is left to the platform.
- **Sample events now go only to practice apps.** Before, samples were refused once any real app received that sender, which would have broken Try it.
- **Limits:** 10 apps and 10 sources, for the free plan's writes.
- **Pause and resume** are on the screen, as there is no delete.
- **Not built:** editing or removing an app or source.
- The address a source sends to stays visible (she needs it to set the service up); signing secrets do not.

## Removing apps and sources (2026-12-24)

PO's asks: a confirm dialog that says what happens, no silent loss of history, seeded practice apps and sources protected. The AI's choices:

- **Nothing that happened is deleted.** The row is marked removed, its routes are deleted and its secret wiped. It leaves the screens but stays named in events and alerts.
- **Removing an app:** waiting deliveries are marked "Not sent. The app was removed" and cannot be sent again. An open problem is closed with no all-clear, since nothing was delivered.
- **Removing a source:** its requests are turned away unsaved; deliveries already accepted are still sent.
- **Not built:** undo, or editing an app or source.

## Events list (2026-12-24)

Filters by status (Not sent, Waiting, Sent) and app, kept in the address so Back and links work. A status is about the event: "Sent" means every app has it; with an app chosen, it means that app has it. Fifty at a time with "Show 50 more", grouped by day; coming back from an event returns to the same place. It does not refresh by itself, so rows do not move while being read; there is a Refresh button. No total count, to save reads.

## webhook-id is stable across "Send again" (2026-12-24)

**AI error, found while the PO asked for proof.** `webhook-id` was the delivery's ID. Retries kept it, but "Send again" makes a new delivery, so it changed, while the plan told apps to deduplicate on it. It is now the first delivery's ID for that event and app. The dialog says the app can tell it is a repeat.

## Check Stripe for missed events (2026-12-24)

PO asked, with a two-hour limit. Checked against Stripe's docs: [List Events](https://docs.stripe.com/api/events/list) returns up to 100 a page, pages with `starting_after`, and goes back 30 days.

- **Missing means Latch has no event with that Stripe ID.** `delivery_success` is not used: it describes delivery to any endpoint, not to Latch.
- **The browser never supplies event data.** Import lists the page again on the server and saves what is missing, ten events per request to stay within the free plan's queries.
- **Stripe lists every event type on the account**, so she ticks which types to import.
- **Only a restricted test key** (`rk_test_`, or a Stripe CLI sandbox `rkcs_test_` added 2026-12-24; Events read; Worker secret `STRIPE_API_KEY`) is used; any other is ignored. Errors are worded from the status code, as Stripe's messages can quote the key.
- **Practice mode** differs only in where the list comes from. It delivers to practice apps only and counts against the sample limit.
- **Limits:** imported data is rendered with the API version from when the event was created, which may differ from her webhook's. Events Stripe failed to create are not listed. 1,000 events per check.

**Not verified against Stripe at first (PO's call):** the PO had no Stripe account, so the check was kept with practice mode and labelled as never run against Stripe.

**Later on 2026-12-24 the PO ran it against a Stripe CLI sandbox**, with events made by `stripe trigger`: 12 listed as missing, imported, and none missing on a second check. Not tested: a live account, or a window of more than one page (100 events). The sandbox key expires.

## Final screen design (2026-12-24)

I offered two home screens built around an outage timeline ([signal band](design/option-rejected-signal-band.png) and [run sheet](design/round2/b-runsheet-failing.html)). **PO overruled both.** Claude then drew the final mockups for every screen ([design/final](design/final/)) in a claude.ai chat, and the PO directed the changes through feedback: rounded cards, pill controls, Nunito Sans, a circular icon and one word for each state.

- **Lists are Newer/Older pages of ten**, replacing "Show 50 more". The list now counts what matches, so it can say "11 to 20 of 347"; that reverses the earlier "no total count, to save reads".
- **The affected list uses Previous/Next, not Newer/Older.** It is ordered by what needs her first, not by time.
- **The event list is one card without day headings**; a row that is not from today names its day.
- **Where a mockup left out something the app already did, it was kept**: warnings, the address of a source, "Can't be removed", the notice of what the Stripe check was tested on.

As built: home on [a laptop](design/final-home-laptop.png) and [a phone](design/final-home-phone.png), drawn from made-up responses to show two apps down; and [one event's page](design/final-event-page.png), from the live site.

## Outage detection (2026-12-24)

Added at the PO's request, after the features had been closed. The cron records a heartbeat; a gap over five minutes is saved as a window, alerted once, and shown on Home until dismissed.

- **It says "may be missing"**, never that something is lost or all is back. A late cron is not proof that receiving stopped.
- **Stripe is checked automatically only with a real key**, to count, never to import. Practice mode never runs by itself, and the link from the notice does not pre-select it.
- **Not covered:** receiving that fails while the cron still runs.

## Alert wording (2026-12-24)

PO asked for messages that can be scanned: a headline, a bullet for each fact and the link last, no "Latch:" prefix, singular and plural right. A line that does not apply is left out, and "may be missing" stays. An alert is "sent"; "delivered" is kept for events. In the app the address reads "Open in Latch". Messages already saved keep their old words.
