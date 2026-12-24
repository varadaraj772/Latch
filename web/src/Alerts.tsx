/** The messages Latch sent to her alert channel: when, or why not, and exactly what they said. */
import { useEffect } from "react";
import type { AlertRecord, Message } from "./api";
import { Link, time } from "./ui";
import { Status } from "./words";

const BULLET = "• ";

/** The message as it was sent, except that its address becomes a link. */
function Words({ text }: { text: string }) {
  // Older messages have no bullets: their lines are shown as they are.
  const all = text.split("\n");
  const address = /^https?:\/\//.test(all.at(-1)!) ? all.pop()! : null;
  const facts = all.filter((line) => line.startsWith(BULLET));
  return (
    <div className="words">
      {all
        .filter((line) => !line.startsWith(BULLET))
        .map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      {facts.length > 0 && (
        <ul>
          {facts.map((line, i) => (
            <li key={i}>{line.slice(BULLET.length)}</li>
          ))}
        </ul>
      )}
      {address && <Link to={new URL(address).pathname}>Open in Latch</Link>}
    </div>
  );
}

function Sent({
  what,
  message,
  channel,
}: {
  what: string;
  message: Message;
  channel: boolean;
}) {
  const to = channel
    ? "your alert channel"
    : "a practice receiver, as no alert channel is set up";
  const { state, sent_at, reason, tries, max_tries, next_try_at, text } =
    message;
  return (
    <div className="message">
      {state === "sent" ? (
        <Status icon="check" tone="green">
          {what} sent {sent_at ? `at ${time(sent_at)} ` : ""}to {to}
        </Status>
      ) : state === "failed" ? (
        <Status icon="cross" tone="red">
          {what} failed: {reason}. Latch gave up after {max_tries} tries.
        </Status>
      ) : state === "skipped" ? (
        <Status icon="alert" tone="amber">
          {what} not needed: the problem was over before it could be sent
          {reason ? `, because ${reason}` : ""}.
        </Status>
      ) : (
        <Status icon="clock" tone="amber">
          {what} waiting
          {reason
            ? `: ${reason}. Latch tries again at ${time(next_try_at!)} (${tries} of ${max_tries} tries used).`
            : ". Latch sends it within a minute."}
        </Status>
      )}
      {text && <Words text={text} />}
    </div>
  );
}

function Messages({
  record,
  channel,
}: {
  record: AlertRecord;
  channel: boolean;
}) {
  return (
    <>
      <Sent what="Alert" message={record.alert} channel={channel} />
      {record.all_clear && (
        <Sent what="All-clear" message={record.all_clear} channel={channel} />
      )}
    </>
  );
}

const brief = ({ state, sent_at }: Message) =>
  state === "sent"
    ? `Alert sent${sent_at ? ` at ${time(sent_at)}` : ""}`
    : state === "waiting"
      ? "Alert waiting"
      : state === "failed"
        ? "Alert failed"
        : "Alert not needed";

/** On a problem's card. One line, with the wording folded away. */
export function CardAlert({
  record,
  channel,
}: {
  record: AlertRecord;
  channel: boolean;
}) {
  return (
    <details className="alert-fold">
      <summary>{brief(record.alert)}</summary>
      <Messages record={record} channel={channel} />
    </details>
  );
}

/** Every recent alert, including those for problems that are over. The alert's link opens it. */
export function AlertHistory({
  alerts,
  channel,
}: {
  alerts: AlertRecord[];
  channel: boolean;
}) {
  const linked = alerts.find(
    (a) =>
      location.pathname === `/incidents/${a.incident_id}` &&
      a.resolved_at !== null,
  )?.incident_id;
  useEffect(() => {
    if (linked) document.getElementById(`alert-${linked}`)?.scrollIntoView();
  }, [linked]);
  if (!alerts.length) return null;
  return (
    <details className="panel history" open={!!linked || undefined}>
      <summary>
        Alerts Latch has sent or tried to send ({alerts.length})
      </summary>
      <ul>
        {alerts.map((record) => (
          <li key={record.incident_id} id={`alert-${record.incident_id}`}>
            <b>{record.app}</b>
            <small>
              Problem noticed {time(record.opened_at)}.{" "}
              {record.resolved_at === null
                ? "Still open."
                : record.app_removed
                  ? `The app was removed at ${time(record.resolved_at)}.`
                  : `Over at ${time(record.resolved_at)}.`}
            </small>
            <Messages record={record} channel={channel} />
          </li>
        ))}
      </ul>
    </details>
  );
}
