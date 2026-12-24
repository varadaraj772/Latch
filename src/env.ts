import type { Destination } from "./destination";

export interface Env {
  DB: D1Database;
  DEST: DurableObjectNamespace<Destination>;
  SINK_URL: string;
  /** Where this app is reached, used for links in alerts. */
  PUBLIC_URL: string;
  /** Secret. Slack-compatible webhook; the sink stands in when unset. */
  ALERT_WEBHOOK_URL?: string;
  /** IANA zone for times in messages; UTC when unset. */
  DISPLAY_TIME_ZONE?: string;
  /** Secret. Required by every /api route. */
  ACCESS_KEY?: string;
  REQUEST_TIMEOUT_MS: string;
  /** Sample events the playground may send in one UTC day. */
  PLAYGROUND_DAILY_CAP: string;
  /** Secret. A restricted Stripe test key, or CLI sandbox key, that can read events. */
  STRIPE_API_KEY?: string;
  /** Source signing secrets are looked up by the name stored on the source. */
  [secretName: string]: unknown;
}
