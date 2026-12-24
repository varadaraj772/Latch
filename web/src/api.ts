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
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${savedKey() ?? ""}`,
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Latch could not be reached. Check your connection.");
  }
  const data = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  if (!response.ok)
    throw new ApiError(
      response.status,
      data?.error ?? `Latch answered ${response.status}`,
    );
  return data as T;
}

export type {
  AlertRecord,
  Attempt,
  Created,
  Delivery,
  Destination,
  EventDetail,
  EventLine,
  EventList,
  Home,
  Incident,
  Message,
  Outage,
  Practice,
  Problem,
  SampleSent,
  StripeImport,
  StripePreview,
  Setup,
  Subject,
} from "../../src/api-types";
