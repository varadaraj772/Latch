/** What needs her, first. A lookup, one line per problem, then the detail of each. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type EventLine, type Home, type Incident, type Problem, type Subject } from "./api";
import { Failed, Link, Loading, ReplayButton, count, navigate, time, useResource } from "./ui";

function Lookup({ term }: { term: string }) {
  const [value, setValue] = useState(term);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    navigate(value.trim() ? `/?customer=${encodeURIComponent(value.trim())}` : "/");
  };
  return (
    <form className="lookup" role="search" onSubmit={submit}>
      <label htmlFor="customer" className="sr-only">Customer email or ID</label>
      <input id="customer" value={value} onChange={(e) => setValue(e.target.value)}
        placeholder="Customer email or ID" autoCapitalize="none" autoCorrect="off" enterKeyHint="search" />
      <button className="quiet">Find</button>
    </form>
  );
}

function Found({ term, onDenied }: { term: string; onDenied: () => void }) {
  const { data, error, reload } = useResource<{ events: EventLine[]; next: string | null }>(
    `/events?customer=${encodeURIComponent(term)}`, 15_000, onDenied);
  if (error && !data) return <Failed error={error} retry={reload} />;
  if (!data) return <Loading label="Looking up the customer" />;
  return (
    <>
      <h1 tabIndex={-1}>{term}</h1>
      {data.events.length === 0 ? (
        <p className="lede">
          No accepted event names this customer. Check the exact email or ID. If Latch may have been unreachable,
          follow the <a href="/recovery.html">recovery guide</a>.
        </p>
      ) : (
        <>
          <p className="lede">{count(data.events.length, "event")}{data.next ? ", the latest shown" : ""}, newest first.</p>
          <ul className="lines">
            {data.events.map((e) => (
              <li key={e.id}>
                <Link to={`/events/${e.id}`}>
                  <time>{time(e.received_at)}</time>
                  <span>
                    <b>{e.type}</b>
                    <small>{e.source}{e.not_received_by ? ` · not received by ${e.not_received_by}` : ""}</small>
                  </span>
                  <span className={`st ${!e.not_received_by ? "" : e.waiting ? "bad" : "dead"}`}>
                    {!e.not_received_by ? "Delivered" : e.waiting ? "Not yet" : "Gave up"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      <p><Link to="/">← What needs you</Link></p>
    </>
  );
}

/** "is answering 500", "is not answering". */
function symptom(p: Problem) {
  if (p.failure?.outcome === "http_error") return `is answering ${p.failure.status}`;
  if (p.failure?.outcome === "timeout") return "is not answering";
  return "cannot be reached";
}

interface Line { key: string; tone: "bad" | "warn"; who: string; what: string; action: string; to?: string; run?: () => void; href?: string }

/** One line per current problem, each with one action, so all of them fit a phone's first screen. */
function summaryLines(home: Home, reload: () => void): Line[] {
  return [
    ...home.problems.map((p): Line => ({
      key: p.id,
      tone: p.failing_since ? "bad" : "warn",
      who: p.name,
      what: p.failing_since
        ? `${p.failure?.outcome === "http_error" ? p.failure.status : p.failure?.outcome === "timeout" ? "No answer" : "Unreachable"} since ${time(p.failing_since)} · ${p.waiting} held`
        : p.needs_action ? `${count(p.needs_action, "event")} gave up` : `Recovering · ${p.waiting} still to send`,
      action: p.needs_action && !p.failing_since ? "Review" : "Who’s affected",
      href: `#incident-${p.id}`,
    })),
    ...home.paused.map((d): Line => ({
      key: d.id, tone: "warn", who: d.name, what: `Paused · ${d.waiting} waiting`, action: "Resume",
      run: () => void api(`/destinations/${d.id}/paused`, { paused: false }).then(reload),
    })),
    ...home.rejections.map((r): Line => ({
      key: r.source + r.reason, tone: "warn", who: r.source,
      what: `${count(r.count, "request")} refused: ${r.reason === "bad_signature" ? "wrong signature" : r.reason === "too_large" ? "too large" : "not text"}`,
      action: "How to fix", to: "/recovery.html#refused",
    })),
  ];
}

function SummaryLine({ line }: { line: Line }) {
  const content = (
    <>
      <i aria-hidden="true" />
      <span><b>{line.who}</b><small>{line.what}</small></span>
      <em>{line.action}</em>
    </>
  );
  const jump = () => document.getElementById(line.href!.slice(1))?.scrollIntoView({ behavior: "smooth" });
  return (
    <li className={line.tone}>
      {line.to ? <a href={line.to}>{content}</a>
        : <button onClick={line.run ?? jump}>{content}</button>}
    </li>
  );
}

function People({ incidentId, onDenied }: { incidentId: string; onDenied: () => void }) {
  const { data, error, reload } = useResource<Incident>(`/incidents/${incidentId}`, undefined, onDenied);
  if (error) return <Failed error={error} retry={reload} />;
  if (!data) return <Loading label="Loading affected customers" />;
  const row = (s: Subject) => (
    <li key={s.source + s.subject}>
      <Link to={`/?customer=${encodeURIComponent(s.email ?? s.subject!)}`}>
        <span>{s.email ?? s.subject}</span>
        <small>{s.source} · {s.needs_action ? `${s.needs_action} gave up` : s.waiting ? `${s.waiting} held` : "delivered"}</small>
      </Link>
    </li>
  );
  return (
    <>
      <ul className="names">{data.customers.map(row)}</ul>
      {data.repositories.length > 0 && (
        <><h3>Repositories</h3><ul className="names plain">{data.repositories.map((s) => (
          <li key={s.source + s.subject}><span>{s.subject}</span><small>{count(s.affected, "event")}</small></li>
        ))}</ul></>
      )}
    </>
  );
}

function Entry({ p, onChange, onDenied }: { p: Problem; onChange: () => void; onDenied: () => void }) {
  const linked = location.pathname === `/incidents/${p.id}`;
  const [all, setAll] = useState(linked);
  const section = useRef<HTMLElement>(null);
  // The alert links to /incidents/:id: open that entry.
  useEffect(() => {
    if (linked) section.current?.scrollIntoView();
  }, [linked]);
  const records = p.by_source.filter((s) => s.records).map((s) => `${count(s.records, "customer record")} in ${s.source}`);
  const unidentified = p.by_source.reduce((n, s) => n + s.unidentified, 0);
  if (unidentified) records.push(`${count(unidentified, "event")} with no customer identified`);
  const repositories = p.by_source.reduce((n, s) => n + s.repositories, 0);
  if (repositories) records.push(count(repositories, "repository", "repositories"));
  const total = p.by_source.reduce((n, s) => n + s.records, 0);

  return (
    <section className={`entry ${p.failing_since ? "bad" : "warn"}`} id={`incident-${p.id}`} ref={section}>
      <time>{time(p.failing_since ?? p.opened_at)}</time>
      <div>
        <h2>{p.failing_since ? `${p.name} ${symptom(p)}` : p.needs_action ? `${p.name} missed ${count(p.needs_action, "event")}` : `${p.name} is recovering`}</h2>
        {p.failure?.body && <pre className="said">{p.failure.body}</pre>}
        <p>
          {p.failing_since && p.waiting > 0 && <><b>{count(p.waiting, "delivery is", "deliveries are")} held</b> and will send by themselves when it recovers.{p.held_until ? ` The oldest is kept until ${time(p.held_until)}.` : ""} Fix the app; there is nothing to resend yet. </>}
          {p.needs_action > 0 && <><b>Latch stopped trying {count(p.needs_action, "delivery", "deliveries")}.</b> {p.failing_since ? "Replay them once the app is fixed." : "Check the app, then replay them."}</>}
        </p>
        {records.length > 0 && <p className="note">Affected: {records.join(", ")}.</p>}
        {!all && p.top.length > 0 && (
          <ul className="names">{p.top.map((t) => (
            <li key={t.source + t.who}>
              <Link to={`/?customer=${encodeURIComponent(t.who)}`}><span>{t.who}</span><small>{t.source} · {count(t.count, "event")}</small></Link>
            </li>
          ))}</ul>
        )}
        {all && <People incidentId={p.id} onDenied={onDenied} />}
        <div className="act">
          {p.needs_action > 0 && (
            <ReplayButton label={`Replay ${p.needs_action}`} title={`Replay ${count(p.needs_action, "delivery", "deliveries")} to ${p.name}?`}
              path={`/incidents/${p.id}/replay`} onDone={onChange} />
          )}
          {total > p.top.length && (
            <button className="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `All ${total} customer records`}</button>
          )}
        </div>
        <p className="note">
          {p.alert_state === "sent" ? `Alert sent ${p.alerted_at ? time(p.alerted_at) : ""}.`
            : p.alert_state === "failed" ? "The alert could not be sent. Check the webhook." : "Alert on its way."}
        </p>
      </div>
    </section>
  );
}

function AllClear({ home }: { home: Home }) {
  const empty = home.sources.every((s) => !s.last_event_at);
  return (
    <>
      <h1 tabIndex={-1}>Nothing needs you.</h1>
      {empty ? (
        <p className="lede">No events yet. They appear here as soon as one arrives at an ingest address.</p>
      ) : (
        <p className="lede">{count(home.events_last_day ?? 0, "event")} in the last 24 hours. As of {time(home.now)}.</p>
      )}
      {!empty && (
        <>
          <h3>Apps</h3>
          <ul className="facts">{home.destinations.map((d) => (
            <li key={d.id}><span>{d.name}</span><small>{d.failing_since ? "retrying" : d.last_delivered_at ? `last delivered ${time(d.last_delivered_at)}` : "nothing sent yet"}</small></li>
          ))}</ul>
        </>
      )}
      <h3>Sources</h3>
      <ul className="facts">{home.sources.map((s) => (
        <li key={s.name}><span>{s.name}</span><small>{s.last_event_at ? `last event ${time(s.last_event_at)}` : "nothing yet"}</small></li>
      ))}</ul>
      <p className="note">Expected something that is not here? The <a href="/recovery.html">recovery guide</a> says how to get it back from each provider.</p>
    </>
  );
}

export function HomeScreen({ term, onDenied }: { term: string; onDenied: () => void }) {
  return (
    <>
      <Lookup key={term} term={term} />
      {term ? <Found term={term} onDenied={onDenied} /> : <Problems onDenied={onDenied} />}
    </>
  );
}

function Problems({ onDenied }: { onDenied: () => void }) {
  const { data, error, reload } = useResource<Home>("/home", 15_000, onDenied);
  if (error && !data) return <Failed error={error} retry={reload} />;
  if (!data) return <Loading label="Checking what needs you" />;
  const lines = summaryLines(data, reload);
  const settling = data.settling.length > 0 && (
    <p className="note settling">{data.settling.map((d) => `${d.name} is retrying since ${time(d.failing_since!)} (${d.waiting} waiting).`).join(" ")} Latch will tell you if it does not recover.</p>
  );
  return (
    <>
      {error && <Failed error={error} retry={reload} stale />}
      {lines.length === 0 ? <>{settling}<AllClear home={data} /></> : (
        <>
          <h1 tabIndex={-1}>{lines.length === 1 ? "1 thing needs you." : `${lines.length} things need you.`}</h1>
          <ul className="summary">{lines.map((line) => <SummaryLine key={line.key} line={line} />)}</ul>
          {settling}
          {data.problems.map((p) => <Entry key={p.id} p={p} onChange={reload} onDenied={onDenied} />)}
        </>
      )}
    </>
  );
}
