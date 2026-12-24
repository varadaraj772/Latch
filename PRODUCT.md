# Latch

## Why I built Latch

The original problem was pretty straightforward. A team of three lost webhook events during a 20-minute outage. Once things were back up, they couldn't easily tell what was missed, which customers were affected, or how to recover those events safely.

I kept thinking about this from the customer's side. Someone pays for a service, but nothing happens. They contact support, and now the team has to figure out whether it was just that one customer or whether other people were affected too. More importantly, they need to know what failed and whether they can send it again without creating duplicate work.

That's what I wanted Latch to help with. Not just another place to look at failed requests, but somewhere a developer can understand what happened and decide what to do next.

## What already exists and where Latch fits

Webhook providers handle retries differently. Stripe retries for up to three days in live mode, Shopify makes eight attempts over four hours, and GitHub doesn't automatically retry failed deliveries.

I looked at Hookdeck as the closest existing product. According to its documentation, it supports grouping failures by connection and error, searching for customers, and provides three days of retention on its free plan. I haven't independently tested all of these features.

Latch approaches the problem from the affected application and customer side. Rather than making someone inspect individual failures, it tries to show who's affected and what needs attention.

I also added a Stripe event recovery check. This was something I wanted to explore because recovering missed events could save quite a bit of manual work. I only tested this against a Stripe sandbox, so I wouldn't claim it's production-proven yet.

## What I chose to build

I explored three directions: a delivery triage queue, a customer-focused event ledger, and an outage recovery tool.

I chose the triage queue as the main product because it felt like the most immediately useful thing. When something breaks, the developer needs to know what failed and what needs attention. The other two directions were interesting, but I didn't want to make the initial product too broad.

The customer-focused view was the main additional feature I chose to keep. I picked it over a standalone outage recovery experience because knowing which customers are affected makes the failure much easier to prioritise. Recovery guidance and the Stripe check came around that core experience.

I deliberately left out things like payload transformations, provider inactivity alerts, deep payload search, a separate retry settings screen, paced replay and additional secret encryption work.

## Design decisions

I wanted the interface to be calm and fairly straightforward. Someone opening Latch because something broke shouldn't have to spend time understanding the dashboard itself.

The first designs had repeated information, raw JSON and too much internal terminology. I wasn't happy with them. I also tried two different outage timeline layouts, but neither really helped communicate what needed attention.

The final design uses rounded cards, one main action per problem, circular icons and simple states: Delivered, Waiting and Failed. I went with Nunito Sans for the typography.

After reviewing the designs, I removed badges and status dots, fixed text alignment, replaced "Show more" with pagination and changed the logo because it looked too much like a navigation link. Claude drew the final mockups, and I directed the changes through feedback and iterations.

## What's next and what's not solved

The next things I'd like to work on are a backup receiver for when Latch itself goes down, GitHub redelivery, editing applications and sources, and proper accessibility testing. I haven't tested with a screen reader or on a real phone.

There's also an important limitation that I don't want to hide: **Latch only protects events it has accepted.** If Latch itself is unavailable before receiving an event, it depends on the provider retrying that event. If the provider doesn't retry, Latch can't get it back on its own. For Stripe, the missed events check can import it. For GitHub, someone has to press Redeliver in GitHub.

The goals are fairly simple. I want teams to know about failed deliveries before customers report them, identify affected customers within a minute, and avoid having accepted events silently disappear without anyone knowing.
