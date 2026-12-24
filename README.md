# Latch

Saves the webhooks your services send, delivers them to your apps, and tells you
when one is not getting through.

Setup steps and environment variables are not written yet.

## Known problems

- **"Check Stripe for missed events" has not been run against a real Stripe
  account.** It follows Stripe's documented
  [List Events API](https://docs.stripe.com/api/events/list) and is tested only
  against a stand-in and in practice mode. Imported data may also differ from
  what a webhook would have carried, because API versions can differ.
- Apps and sources cannot be edited, only removed and added again.
- A request made just after a deploy has occasionally failed to get through. The
  cause is not established. Running the action again works.
- Destination and source secrets added in the app are stored unencrypted in D1.
  They are never returned after creation.
- Delivery is at least once, so apps should skip a `webhook-id` they have seen.
  Alerts can repeat too.
- Order of delivery is not guaranteed.
- Sending many events again is not paced.
- Latch cannot detect its own downtime.
- An app that answers slowly but successfully is not limited.
- The free plan allows about 1,300 events a day with three apps.
- Not tested on a real phone or with a screen reader.
