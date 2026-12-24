/** The API as the screens see it. */
const KEY = "latch.key";

export const savedKey = () => localStorage.getItem(KEY);
export const saveKey = (key: string) => localStorage.setItem(KEY, key);
export const forgetKey = () => localStorage.removeItem(KEY);

/** A link ending in #key=... signs in. The fragment is never sent to the server. */
export function takeKeyFromLink() {
  const match = location.hash.match(/^#key=(.+)$/);
  if (!match) return;
  saveKey(decodeURIComponent(match[1]!));
  history.replaceState(null, "", location.pathname + location.search);
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${savedKey() ?? ""}`, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Latch could not be reached. Check your connection.");
  }
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) throw new ApiError(response.status, data?.error ?? `Latch answered ${response.status}`);
  return data as T;
}

export interface Failure { outcome: string; status: number | null; body: string }

export interface Problem {
  id: string;
  destination_id: string;
  name: string;
  failing_since: number | null;
  opened_at: number;
  alert_state: "pending" | "sent" | "failed";
  alerted_at: number | null;
  affected: number;
  recovered: number;
  waiting: number;
  needs_action: number;
  held_until: number | null;
  failure: Failure | null;
  by_source: { source: string; records: number; unidentified: number; repositories: number }[];
  top: { source: string; who: string; count: number }[];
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

export interface Home {
  now: number;
  problems: Problem[];
  settling: Destination[];
  paused: Destination[];
  destinations: Destination[];
  rejections: { source: string; reason: string; count: number; latest: number }[];
  sources: { name: string; provider: string; last_event_at: number | null }[];
  events_last_day: number | null;
}

export interface Subject { source: string; subject: string | null; email: string | null; affected: number; recovered: number; waiting: number; needs_action: number }

export interface Incident {
  reasons: { reason: string; count: number; explanation: string }[];
  customers: Subject[];
  repositories: Subject[];
  unidentified: Subject[];
}

export interface EventLine {
  id: string;
  type: string;
  received_at: number;
  source: string;
  subject_id: string | null;
  subject_email: string | null;
  dead: number;
  waiting: number;
  not_received_by: string | null;
}

export interface Delivery {
  id: string;
  destination_id: string;
  destination_name: string;
  failing_since: number | null;
  paused: number;
  status: "pending" | "in_flight" | "succeeded" | "dead";
  next_attempt_at: number;
  dead_reason: string | null;
  replay_of: string | null;
  recovered_at: number | null;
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

export interface EventDetail {
  event: {
    id: string; type: string; source: string; received_at: number; body: string; headers_json: string;
    provider_event_id: string | null; duplicate_count: number; subject_id: string | null; subject_email: string | null;
  };
  deliveries: Delivery[];
  attempts: Attempt[];
}
