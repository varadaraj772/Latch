/**
 * What /api returns. The server's queries are declared against these and the web
 * app imports them, so neither can change the shape without the other noticing.
 * Types only: the web build must not pull in Worker code.
 */

/** Delivery counts for an incident, or for one customer or repository within it. */
export interface Counts {
  affected: number;
  recovered: number;
  waiting: number;
  needs_action: number;
}

export interface Failure {
  outcome: string;
  status: number | null;
  body: string;
}

export interface Problem extends Counts {
  id: string;
  destination_id: string;
  name: string;
  failing_since: number | null;
  opened_at: number;
  alert_state: "pending" | "sent" | "failed";
  alerted_at: number | null;
  held_until: number | null;
  failure: Failure | null;
  by_source: {
    source: string;
    records: number;
    unidentified: number;
    repositories: number;
  }[];
  top: {
    source: string;
    kind: "customer";
    who: string;
    count: number;
    first: number;
  }[];
}

export interface Destination {
  id: string;
  name: string;
  kind: "http" | "simulator";
  paused: number;
  failing_since: number | null;
  waiting: number;
  last_delivered_at: number | null;
}

export interface Rejection {
  source: string;
  reason: string;
  count: number;
  latest: number;
}

export interface Source {
  name: string;
  provider: string;
  last_event_at: number | null;
}

/** One message to the alert channel: whether it got through, and exactly what it said. */
export interface Message {
  state: "sent" | "waiting" | "failed" | "skipped";
  sent_at: number | null;
  /** Why the last try failed, in words. Never the channel's address. */
  reason: string | null;
  tries: number;
  max_tries: number;
  next_try_at: number | null;
  /** Null until the first try: it is written as it is sent. */
  text: string | null;
}

export interface AlertRecord {
  incident_id: string;
  app: string;
  opened_at: number;
  resolved_at: number | null;
  app_removed: number;
  alert: Message;
  /** Sent when a problem ends, only if the alert itself got through. */
  all_clear: Message | null;
}

/** A time Latch may have been down, until she dismisses it. */
export interface Outage {
  id: string;
  started_at: number;
  ended_at: number;
  /** Null when Stripe has not been checked for this time. */
  stripe_checked_at: number | null;
  stripe_missing: number | null;
  /** 1 when there were more events than were looked through. */
  stripe_more: number;
  alert_state: "pending" | "sent" | "failed";
}

/** GET /api/home */
export interface Home {
  now: number;
  outages: Outage[];
  problems: Problem[];
  settling: Destination[];
  paused: Destination[];
  destinations: Destination[];
  rejections: Rejection[];
  sources: Source[];
  events_last_day: number | null;
  alerts: AlertRecord[];
  /** False when no alert channel is set up, so messages go to a practice receiver. */
  alert_channel: boolean;
}

export interface Subject extends Counts {
  source: string;
  kind: "customer" | "repository" | null;
  subject: string | null;
  email: string | null;
}

/** GET /api/incidents/:id */
export interface Incident {
  incident: Record<string, unknown>;
  counts: Counts;
  reasons: { reason: string; count: number; explanation: string }[];
  customers: Subject[];
  repositories: Subject[];
  unidentified: Subject[];
}

export interface EventLine {
  id: string;
  type: string;
  received_at: number;
  subject_kind: "customer" | "repository" | null;
  subject_id: string | null;
  subject_email: string | null;
  source: string;
  deliveries: number;
  dead: number;
  waiting: number;
  not_received_by: string | null;
}

/** GET /api/events */
export interface EventList {
  events: EventLine[];
  next: string | null;
  /** How many events match the filters, and how many of them are newer than this page. */
  total: number;
  newer: number;
  /** Every app, removed ones last, to filter by. */
  apps: { id: string; name: string; removed: number }[];
}

export interface Delivery {
  id: string;
  destination_id: string;
  destination_name: string;
  failing_since: number | null;
  paused: number;
  /** 1 once the app has been removed: nothing more can be sent to it. */
  app_removed: number;
  status: "pending" | "in_flight" | "succeeded" | "dead";
  attempt_count: number;
  next_attempt_at: number;
  dead_reason: string | null;
  replay_of: string | null;
  recovered_at: number | null;
  incident_id: string | null;
  created_at: number;
  completed_at: number | null;
}

export interface Attempt {
  delivery_id: string;
  number: number;
  started_at: number;
  finished_at: number | null;
  outcome: string | null;
  http_status: number | null;
  error: string | null;
  response_snippet: string | null;
}

/** GET /api/events/:id */
export interface EventDetail {
  event: {
    id: string;
    type: string;
    source: string;
    received_at: number;
    body: string;
    headers_json: string;
    provider_event_id: string | null;
    duplicate_count: number;
    subject_id: string | null;
    subject_email: string | null;
  };
  deliveries: Delivery[];
  attempts: Attempt[];
}

/** GET /api/playground: the practice apps, and what became of their events in the last hour. */
export interface Practice {
  apps: {
    id: string;
    name: string;
    mode: "ok" | "fail" | "slow" | "hang";
    paused: number;
    clock: "standard" | "fast";
    failing_since: number | null;
    /** Names of the sources whose events it gets, comma separated. */
    gets: string | null;
    received: number;
    waiting: number;
    not_sent: number;
  }[];
  /** Sample events allowed each day, how many are left, and when the count starts again. */
  samples: { cap: number; left: number; resets_at: number };
}

/** POST /api/playground/events */
export interface SampleSent {
  id: string;
  provider: "stripe" | "shopify" | "github";
  type: string;
  /** Who the made-up event is about. */
  about: string;
  /** How many apps it is being sent to. */
  apps: number;
}

/** GET /api/setup. No secrets. */
export interface Setup {
  /** Most apps, and most sources, that can be added. */
  limit: number;
  apps: {
    id: string;
    name: string;
    kind: "http" | "simulator";
    /** Without its query string; null for a practice app. */
    url: string | null;
    paused: number;
    /** Names of its sources, comma separated. */
    sources: string | null;
    /** Deliveries not yet made, and all it has ever had. */
    waiting: number;
    history: number;
  }[];
  sources: {
    id: string;
    name: string;
    provider: string;
    ingest_url: string;
    apps: string | null;
    /** Events saved from it, and deliveries of them not yet made. */
    events: number;
    waiting: number;
  }[];
}

/** POST /api/setup/apps and /sources: the only time a secret is sent. */
export interface Created {
  name: string;
  /** Null when she supplied the secret herself. */
  secret: string | null;
  ingest_url: string | null;
}

/** POST /api/stripe-check/preview: one page of Stripe's list. */
export interface StripePreview {
  listed: number;
  missing: { id: string; type: string; created: number }[];
  /** Pass as `after` for the next page; null at the end. */
  next: string | null;
}

/** POST /api/stripe-check/import: one page imported. */
export interface StripeImport {
  imported: number;
  had: number;
  next: string | null;
  /** Why it stopped early, or null. */
  stopped: string | null;
}
