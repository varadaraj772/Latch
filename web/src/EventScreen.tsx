/** One event: whether each app has it, what happened on every try, and what arrived. */
import type { Attempt, Delivery, EventDetail } from "./api";
import {
  BackHome,
  Failed,
  Link,
  Loading,
  ReplayButton,
  count,
  time,
  useResource,
} from "./ui";
import { Icon, Status, sourceName, type IconName, type Tone } from "./words";

function standing(
  d: Delivery,
  received: boolean,
): { icon: IconName; tone: Tone; text: string } {
  if (d.status === "succeeded")
    return {
      icon: "working",
      tone: "green",
      text: `Sent ${time(d.completed_at!)}`,
    };
  if (received)
    return {
      icon: "working",
      tone: "green",
      text:
        d.status === "dead"
          ? "It has it. A later send failed"
          : "It has it. Sending again",
    };
  if (d.status === "dead" && d.dead_reason === "app_removed")
    return {
      icon: "failing",
      tone: "red",
      text: "Not sent. The app was removed",
    };
  if (d.status === "dead") {
    return {
      icon: "failing",
      tone: "red",
      text:
        d.dead_reason === "held_too_long"
          ? "Not sent. It waited too long"
          : "Not sent. Latch stopped trying",
    };
  }
  if (d.paused)
    return {
      icon: "paused",
      tone: "amber",
      text: "Waiting: the app is paused",
    };
  if (d.status === "in_flight")
    return { icon: "waiting", tone: "grey", text: "Sending now" };
  if (d.failing_since)
    return {
      icon: "waiting",
      tone: "amber",
      text: "Waiting until the app works again",
    };
  return {
    icon: "waiting",
    tone: "amber",
    text: `Trying again at ${time(d.next_attempt_at)}`,
  };
}

function step(
  a: Attempt,
  app: string,
): { icon: IconName; tone: Tone; text: string } {
  if (a.outcome === "succeeded")
    return { icon: "working", tone: "green", text: `${app} received it` };
  if (a.outcome === null)
    return { icon: "waiting", tone: "grey", text: `Sending to ${app}` };
  if (a.outcome === "http_error")
    return {
      icon: "failing",
      tone: "red",
      text: `${app} returned an error (code ${a.http_status})`,
    };
  if (a.outcome === "timeout")
    return {
      icon: "failing",
      tone: "red",
      text: `${app} did not answer in time`,
    };
  if (a.outcome === "unknown")
    return {
      icon: "alert",
      tone: "amber",
      text: `No result recorded for ${app}. It may have arrived`,
    };
  return { icon: "failing", tone: "red", text: `${app} could not be reached` };
}

function pretty(body: string) {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

export function EventScreen({
  id,
  onDenied,
}: {
  id: string;
  onDenied: () => void;
}) {
  const { data, error, reload } = useResource<EventDetail>(
    `/events/${encodeURIComponent(id)}`,
    3_000,
    onDenied,
  );
  // Back to the list she came from, filters and all.
  const from = (history.state as { back?: string } | null)?.back;
  const back = from?.startsWith("/events") ? (
    <p className="back">
      <Link to={from}>Back to events</Link>
    </p>
  ) : (
    <BackHome />
  );
  if (error && !data)
    return (
      <>
        {back}
        <Failed error={error} retry={reload} />
      </>
    );
  if (!data)
    return (
      <>
        {back}
        <Loading label="Loading the event" />
      </>
    );

  const { event, deliveries, attempts } = data;
  const who = event.subject_email ?? event.subject_id;
  // The latest delivery to each app says where things stand now; one success means it has it.
  const latest = [
    ...new Map(deliveries.map((d) => [d.destination_id, d])).values(),
  ];
  const received = new Set(
    deliveries
      .filter((d) => d.status === "succeeded")
      .map((d) => d.destination_id),
  );
  const missing = latest
    .filter((d) => !received.has(d.destination_id))
    .map((d) => d.destination_name);
  const headline =
    deliveries.length === 0
      ? "No app asks for these, so it was only saved"
      : missing.length === 0
        ? "Every app has this event"
        : `${missing.join(" and ")} ${missing.length === 1 ? "does" : "do"} not have this event`;
  // Nothing has gone wrong yet: it is simply still on its way.
  const onItsWay =
    missing.length > 0 &&
    latest.every(
      (d) =>
        received.has(d.destination_id) ||
        // A send that is under way has already been counted as a try.
        (!d.paused &&
          !d.failing_since &&
          ((d.status === "pending" && d.attempt_count === 0) ||
            (d.status === "in_flight" && d.attempt_count === 1))),
    );
  const app = (deliveryId: string) =>
    deliveries.find((d) => d.id === deliveryId)?.destination_name ?? "The app";
  const size = new Blob([event.body]).size;
  const headers = JSON.parse(event.headers_json) as Record<string, string>;
  const imported = headers["latch-imported-from"];
  const arrived =
    imported === "practice"
      ? "Imported in practice mode (made up)"
      : imported
        ? "Imported from Stripe’s event list"
        : `Arrived from ${sourceName(event.source)}`;

  return (
    <>
      {back}
      {error && <Failed error={error} retry={reload} stale />}
      <div className="headline">
        <h1 tabIndex={-1}>
          {onItsWay ? "Latch is sending this event" : headline}
        </h1>
        <p>
          {event.type} from {sourceName(event.source)}, arrived{" "}
          {time(event.received_at)}.
          {who && (
            <>
              {" "}
              About{" "}
              <Link to={`/?customer=${encodeURIComponent(who)}`}>{who}</Link>.
            </>
          )}
        </p>
      </div>

      {latest.length > 0 && (
        <ul className="panel rows apps">
          {latest.map((d) => {
            const s = standing(d, received.has(d.destination_id));
            return (
              <li key={d.id}>
                <span>
                  <b>{d.destination_name}</b>
                  <Status icon={s.icon} tone={s.tone}>
                    {s.text}
                  </Status>
                </span>
                {!d.app_removed &&
                  (d.status === "succeeded" || d.status === "dead") && (
                    <ReplayButton
                      className="button"
                      label="Send again"
                      title={`Send this event to ${d.destination_name} again?`}
                      path={`/deliveries/${d.id}/replay`}
                      onDone={reload}
                    />
                  )}
              </li>
            );
          })}
        </ul>
      )}

      <section className="panel">
        <h2>What happened</h2>
        <ol className="timeline">
          <li className="grey">
            <Icon name="working" />
            <div>
              <b>{arrived}</b>
              <small>
                {time(event.received_at)}
                {!imported && " · saved before Latch replied"}
                {event.duplicate_count > 0 &&
                  ` · sent ${count(event.duplicate_count, "more time", "more times")} by ${sourceName(event.source)}`}
              </small>
            </div>
          </li>
          {attempts.map((a) => {
            const s = step(a, app(a.delivery_id));
            const reply = [
              a.outcome !== "http_error" && a.error,
              a.response_snippet,
            ]
              .filter(Boolean)
              .join("\n");
            return (
              <li key={a.delivery_id + a.number} className={s.tone}>
                <Icon name={s.icon} />
                <div>
                  <b>{s.text}</b>
                  <small>
                    {time(a.started_at)} · try {a.number}
                    {a.finished_at
                      ? ` · took ${a.finished_at - a.started_at} ms`
                      : ""}
                  </small>
                  {reply && (
                    <details>
                      <summary>What came back</summary>
                      <pre>{reply}</pre>
                    </details>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      <section className="panel folds">
        <details>
          <summary>
            What arrived (
            {size < 1000 ? `${size} bytes` : `${(size / 1000).toFixed(1)} KB`})
          </summary>
          <pre>{pretty(event.body)}</pre>
        </details>
        <details>
          <summary>Technical details</summary>
          <pre>
            {`Latch ID: ${event.id}\n${sourceName(event.source)} ID: ${event.provider_event_id ?? "none"}\n\n`}
            {Object.entries(headers)
              .map(([k, v]) => `${k}: ${v}`)
              .join("\n")}
          </pre>
        </details>
      </section>
    </>
  );
}
