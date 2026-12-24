/** One HTTP attempt. Never throws: every result, including a timeout, is data. */
import { hmac } from "./crypto";

export interface Outgoing {
  url: string;
  signingSecret: string;
  /** The first delivery of this event to this app, so repeats can be recognised. */
  messageId: string;
  eventId: string;
  attempt: number;
  type: string;
  contentType: string;
  body: string;
}

export interface Sent {
  outcome: "succeeded" | "http_error" | "timeout" | "network_error";
  status: number | null;
  error: string | null;
  snippet: string | null;
}

const SNIPPET_BYTES = 2048;

async function snippetOf(response: Response): Promise<string> {
  // Workers types the body as a stream of `any`; a response body is always bytes.
  const reader = (
    response.body as ReadableStream<Uint8Array> | null
  )?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  while (size < SNIPPET_BYTES) {
    const { done, value } = await reader.read();
    if (done) return text;
    size += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text.slice(0, SNIPPET_BYTES);
}

export async function send(
  out: Outgoing,
  timeoutMs: number,
  now = Date.now(),
): Promise<Sent> {
  const timestamp = Math.floor(now / 1000);
  const signature = await hmac(
    out.signingSecret,
    `${out.messageId}.${timestamp}.${out.body}`,
    "base64",
  );
  let status: number | null = null;
  try {
    const response = await fetch(out.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": out.contentType,
        "webhook-id": out.messageId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": `v1,${signature}`,
        "latch-event-id": out.eventId,
        "latch-event-type": out.type,
        "latch-attempt": String(out.attempt),
      },
      body: out.body,
    });
    status = response.status;
    const snippet = await snippetOf(response);
    return response.ok
      ? { outcome: "succeeded", status, error: null, snippet }
      : {
          outcome: "http_error",
          status,
          error: `The destination answered ${status}`,
          snippet,
        };
  } catch (cause) {
    const timedOut = cause instanceof Error && cause.name === "TimeoutError";
    return {
      outcome: timedOut ? "timeout" : "network_error",
      status,
      error: timedOut
        ? `No answer within ${timeoutMs / 1000} s`
        : String(cause).slice(0, 300),
      snippet: null,
    };
  }
}
