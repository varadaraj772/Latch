/** One event: what arrived, where it went, and what came back each time. */
import type { Attempt, Delivery, EventDetail } from "./api";
import { Failed, Link, Loading, ReplayButton, count, time, useResource } from "./ui";

function state(d: Delivery): { text: string; tone: "" | "bad" | "warn" } {
  if (d.status === "succeeded") return { text: `Delivered ${time(d.completed_at!)}`, tone: "" };
  if (d.status === "in_flight") return { text: "Sending now", tone: "" };
  if (d.status === "dead") {
    if (d.recovered_at) return { text: `Delivered by replay ${time(d.recovered_at)}`, tone: "" };
    return { text: d.dead_reason === "held_too_long" ? "Not delivered. Held too long" : "Not delivered. Retries used up", tone: "warn" };
  }
  if (d.paused) return { text: "Waiting: app is paused", tone: "warn" };
  if (d.failing_since) return { text: "Held until the app recovers", tone: "bad" };
  return { text: `Next try ${time(d.next_attempt_at)}`, tone: "" };
}

const outcome = (a: Attempt) =>
  a.outcome === null ? "Sending" : a.outcome === "succeeded" ? `Answered ${a.http_status}`
    : a.outcome === "http_error" ? `Failed with ${a.http_status}` : a.outcome === "timeout" ? "No answer"
    : a.outcome === "unknown" ? "Result unknown" : "Could not connect";

function pretty(body: string) {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

export function EventScreen({ id, onDenied }: { id: string; onDenied: () => void }) {
  const { data, error, reload } = useResource<EventDetail>(`/events/${encodeURIComponent(id)}`, 10_000, onDenied);
  if (error && !data) return <><Failed error={error} retry={reload} /><p><Link to="/">← What needs you</Link></p></>;
  if (!data) return <Loading label="Loading the event" />;

  const { event, deliveries, attempts } = data;
  const who = event.subject_email ?? event.subject_id;
  // The latest delivery to each app says where things stand now.
  const latest = [...new Map(deliveries.map((d) => [d.destination_id, d])).values()];
  // An app that has had it once has it, even while a re-send is still on its way.
  const received = new Set(deliveries.filter((d) => d.status === "succeeded").map((d) => d.destination_id));
  const missing = latest.filter((d) => !received.has(d.destination_id)).map((d) => d.destination_name);
  const headline = deliveries.length === 0 ? "No app subscribes to this source, so it was only recorded."
    : missing.length === 0 ? "Every app has received it." : `${missing.join(" and ")} ${missing.length === 1 ? "has" : "have"} not received it.`;
  const app = (deliveryId: string) => deliveries.find((d) => d.id === deliveryId)?.destination_name;
  const size = new Blob([event.body]).size;

  return (
    <>
      {error && <Failed error={error} retry={reload} stale />}
      <p className="back"><Link to="/">← What needs you</Link></p>
      <h1 tabIndex={-1}>{headline}</h1>
      <p className="lede mono">{event.type} · {event.source} · {time(event.received_at)}</p>
      {who && <p>About <Link to={`/?customer=${encodeURIComponent(who)}`}>{who}</Link></p>}

      <h3>Where it went</h3>
      <ul className="where">
        {latest.map((d) => {
          const s = state(d);
          return (
            <li key={d.id}>
              <span><b>{d.destination_name}</b><small className={s.tone}>{s.text}</small></span>
              {(d.status === "succeeded" || d.status === "dead") && (
                <ReplayButton className="quiet" label={d.status === "dead" && !d.recovered_at ? "Replay" : "Send again"}
                  title={`Send this event to ${d.destination_name} again?`} path={`/deliveries/${d.id}/replay`} onDone={reload} />
              )}
            </li>
          );
        })}
      </ul>

      <h3>What happened</h3>
      <section className="entry"><time>{time(event.received_at)}</time><div>
        <h2>Arrived from {event.source}</h2>
        <p className="note">Recorded before it was acknowledged{event.duplicate_count > 0 && `. The provider sent it ${count(event.duplicate_count, "more time", "more times")}`}.</p>
      </div></section>
      {attempts.map((a) => (
        <section key={a.delivery_id + a.number} className={`entry ${a.outcome === "succeeded" || a.outcome === null ? "" : "bad"}`}>
          <time>{time(a.started_at)}</time>
          <div>
            <h2>{app(a.delivery_id)}: {outcome(a)}</h2>
            <p className="note">Attempt {a.number}{a.finished_at ? ` · ${a.finished_at - a.started_at} ms` : ""}</p>
            {a.error && a.outcome !== "http_error" && <p className="note">{a.error}</p>}
            {a.response_snippet && <pre className="said">{a.response_snippet}</pre>}
          </div>
        </section>
      ))}

      <details>
        <summary>What arrived ({size < 1000 ? `${size} B` : `${(size / 1000).toFixed(1)} KB`})</summary>
        <pre className="payload">{pretty(event.body)}</pre>
      </details>
      <details>
        <summary>Headers and IDs</summary>
        <pre className="payload">{`Latch event ${event.id}\nProvider event ${event.provider_event_id ?? "none"}\n\n`}{Object.entries(JSON.parse(event.headers_json) as Record<string, string>).map(([k, v]) => `${k}: ${v}`).join("\n")}</pre>
      </details>
    </>
  );
}
