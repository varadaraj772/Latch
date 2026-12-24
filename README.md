# Latch

Saves the webhooks your services send, delivers them to your apps, and tells you
when one is not getting through.

Setup steps and environment variables are not written yet.

## Real webhooks

Tested once with a real GitHub webhook (a push to this repository), accepted,
delivered to both practice apps and shown in Events:
[evidence](evidence/github-push/README.md). Stripe and Shopify have only been
tested with requests signed the way their documentation describes.

## Known problems

- **"Check Stripe for missed events" has not been run against a real Stripe
  account.** It follows Stripe's documented
  [List Events API](https://docs.stripe.com/api/events/list) and is tested only
  against a stand-in and in practice mode. Imported data may also differ from
  what a webhook would have carried, because API versions can differ.
- A GitHub webhook has to use the content type `application/json`. A
  form-encoded one is accepted and forwarded as sent, but Latch cannot read the
  repository from it.
- Apps and sources cannot be edited, only removed and added again.
- A request made just after a deploy has occasionally failed to get through, and
  a page loaded seconds after one once showed without its styles. Old and new
  files being served side by side would explain it; that is not proven. Reload.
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
