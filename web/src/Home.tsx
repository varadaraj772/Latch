/**
 * What needs her. A headline for the most serious problem, the apps that are fine,
 * then one card for each problem with the one thing to do about it.
 */
import { useEffect, useState, type ReactNode, type SubmitEvent } from "react";
import {
  api,
  type Destination,
  type Home,
  type Incident,
  type Outage,
  type Problem,
  type Subject,
} from "./api";
import { AlertHistory, CardAlert } from "./Alerts";
import { EventPages } from "./Events";
import {
  BackHome,
  Failed,
  Link,
  Loading,
  Pager,
  ReplayButton,
  count,
  navigate,
  time,
  useResource,
} from "./ui";
import {
  Circle,
  shortName,
  sourceName,
  type IconName,
  type Tone,
} from "./words";

export function HomeScreen({
  term,
  onDenied,
}: {
  term: string;
  onDenied: () => void;
}) {
  // Narrow screens only: on wide ones it is in the header.
  const lookup = <Lookup key={term} term={term} className="on-home" />;
  return term ? (
    <Found term={term} lookup={lookup} onDenied={onDenied} />
  ) : (
    <Overview lookup={lookup} onDenied={onDenied} />
  );
}

export function Lookup({
  term,
  className = "",
}: {
  term: string;
  className?: string;
}) {
  const [value, setValue] = useState(term);
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    navigate(
      value.trim() ? `/?customer=${encodeURIComponent(value.trim())}` : "/",
    );
  };
  return (
    <form
      className={`lookup ${className}`}
      role="search"
      onSubmit={submit}
      autoComplete="off"
    >
      <input
        aria-label="Customer email or ID"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Customer email or ID"
        autoCapitalize="none"
        autoCorrect="off"
        enterKeyHint="search"
      />
      {/* Enter finds; the button is for those who need one to press. */}
      <button className="button sr-unless-focused">Find</button>
    </form>
  );
}

function Headline({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="headline">
      <h1 tabIndex={-1}>{title}</h1>
      {children && <p>{children}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// What is wrong

type Rejection = Home["rejections"][number];
type Item =
  | {
      kind: "failing" | "missed" | "recovering";
      id: string;
      problem: Problem;
      paused: boolean;
    }
  | { kind: "paused"; id: string; app: Destination }
  | { kind: "refused"; id: string; rejection: Rejection };

/** Most serious first: failing now, then given up, refused, paused, and last what is mending. */
function problemsOf(home: Home): Item[] {
  const paused = new Set(home.paused.map((d) => d.id));
  const incidents = home.problems.map((problem): Item => ({
    kind: problem.failing_since
      ? "failing"
      : problem.needs_action
        ? "missed"
        : "recovering",
    id: `incident-${problem.id}`,
    problem,
    paused: paused.has(problem.destination_id),
  }));
  const announced = new Set(home.problems.map((p) => p.destination_id));
  const items: Item[] = [
    ...incidents,
    ...home.rejections.map((rejection): Item => ({
      kind: "refused",
      id: `refused-${rejection.source}-${rejection.reason}`,
      rejection,
    })),
    // An app with a card of its own is not listed again for being paused.
    ...home.paused
      .filter((d) => !announced.has(d.id))
      .map((app): Item => ({ kind: "paused", id: `paused-${app.id}`, app })),
  ];
  const rank = ["failing", "missed", "refused", "paused", "recovering"];
  const size = (i: Item) =>
    "problem" in i ? i.problem.waiting + i.problem.needs_action : 0;
  return items.sort(
    (a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind) || size(b) - size(a),
  );
}

function symptom(p: Problem) {
  if (p.failure?.outcome === "http_error")
    return `It is returning error ${p.failure.status}.`;
  if (p.failure?.outcome === "timeout") return "It is not answering in time.";
  return "Latch cannot reach it.";
}

function minutes(ms: number) {
  const n = Math.max(1, Math.round(ms / 60_000));
  if (n < 60) return count(n, "minute");
  if (n < 48 * 60) return count(Math.round(n / 60), "hour");
  return count(Math.round(n / 1440), "day");
}

function headline(
  home: Home,
  items: Item[],
): { title: string; text: ReactNode } {
  const first = items[0];
  if (!first) {
    if (home.outages.length) {
      return {
        title: "Latch may have been down",
        text: "Events sent to it then may be missing.",
      };
    }
    if (home.settling.length) {
      const d = home.settling[0]!;
      return {
        title: "Nothing needs you yet",
        text: `${d.name} has had errors since ${time(d.failing_since!)}. Latch is retrying, and will tell you if it goes on.`,
      };
    }
    if (home.sources.every((s) => !s.last_event_at)) {
      return {
        title: "Nothing has arrived yet",
        text: "Events show here as soon as one reaches Latch.",
      };
    }
    return {
      title: "Nothing needs you",
      text: `${count(home.events_last_day ?? 0, "event")} arrived in the last 24 hours. Checked at ${time(home.now)}.`,
    };
  }
  // Failing or paused: either way events are not reaching the app.
  const stuck = items.flatMap((i) =>
    i.kind === "failing"
      ? [{ name: i.problem.name, waiting: i.problem.waiting }]
      : i.kind === "paused"
        ? [{ name: i.app.name, waiting: i.app.waiting }]
        : [],
  );
  if (stuck.length > 1) {
    const held = stuck.filter((a) => a.waiting);
    return {
      title: `${stuck.length} apps are not getting events`,
      text: held.length
        ? `Saved and waiting: ${held.map((a) => `${a.waiting} for ${shortName(a.name)}`).join(", ")}.`
        : "What Latch accepted for them is still saved.",
    };
  }
  switch (first.kind) {
    case "failing": {
      const p = first.problem;
      return {
        title: `Your ${p.name} is not getting events`,
        text: p.waiting
          ? `${count(p.waiting, "event is", "events are")} saved and waiting for it.`
          : "Some events failed: Latch gave up on them. They are still saved.",
      };
    }
    case "missed":
      return {
        title: `Your ${first.problem.name} missed some events`,
        text: `${count(first.problem.needs_action, "event")} failed: Latch gave up. ${first.problem.needs_action === 1 ? "It is saved, and you can send it" : "They are saved, and you can send them"} again.`,
      };
    case "refused": {
      const r = first.rejection;
      const one = r.count === 1;
      return {
        title: one
          ? `A ${sourceName(r.source)} request was not saved`
          : `Some ${sourceName(r.source)} requests are not being saved`,
        text: `Latch turned ${one ? "it" : "them"} away, so it has no copy of ${one ? "it" : "them"}.`,
      };
    }
    case "paused":
      return {
        title: `Your ${first.app.name} is paused`,
        text: "Latch is saving its events and will deliver them when you resume.",
      };
    case "recovering":
      return {
        title: `Your ${first.problem.name} is working again`,
        text: "Latch is delivering what was waiting. There is nothing to do.",
      };
  }
}

// ---------------------------------------------------------------------------
// The apps with nothing to fix

const names = new Intl.ListFormat("en-GB", { type: "conjunction" });

/**
 * One line naming the apps that are working. When nothing needs her, the rest are listed too,
 * so that screen accounts for every app.
 */
function AppsNow({ home, items }: { home: Home; items: Item[] }) {
  const carded = new Set(
    items.flatMap((i) =>
      "problem" in i
        ? [i.problem.destination_id]
        : i.kind === "paused"
          ? [i.app.id]
          : [],
    ),
  );
  const apps = home.destinations.filter((d) => !carded.has(d.id) && !d.paused);
  const line = (
    group: Destination[],
    icon: IconName,
    tone: Tone,
    one: string,
    many: string,
  ) =>
    group.length > 0 && (
      <li className={`panel app-line ${tone}`}>
        <Circle icon={icon} tone={tone} />
        <b>
          {names.format(group.map((d) => d.name))}{" "}
          {group.length === 1 ? one : many}
        </b>
      </li>
    );
  const working = apps.filter((d) => !d.failing_since && d.last_delivered_at);
  const retrying = items.length ? [] : apps.filter((d) => d.failing_since);
  const unused = items.length
    ? []
    : apps.filter((d) => !d.failing_since && !d.last_delivered_at);
  if (!working.length && !retrying.length && !unused.length) return null;
  return (
    <ul className="apps-now">
      {line(working, "check", "green", "is working.", "are working.")}
      {line(
        retrying,
        "clock",
        "amber",
        "is being retried after errors.",
        "are being retried after errors.",
      )}
      {line(
        unused,
        "clock",
        "grey",
        "has had nothing delivered to it yet.",
        "have had nothing delivered to them yet.",
      )}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// One card per problem

const day = (at: number) => {
  const date = new Date(at);
  const clock = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (date.toDateString() === new Date().toDateString()) return clock;
  if (date.toDateString() === tomorrow.toDateString())
    return `tomorrow ${clock}`;
  return `${date.toLocaleDateString("en-GB", { weekday: "long" })} ${clock}`;
};

const lookupPath = (who: string) => `/?customer=${encodeURIComponent(who)}`;

/** Everyone, loaded only when asked for. */
function Everyone({
  incidentId,
  onDenied,
}: {
  incidentId: string;
  onDenied: () => void;
}) {
  const { data, error, reload } = useResource<Incident>(
    `/incidents/${incidentId}`,
    undefined,
    onDenied,
  );
  const [page, setPage] = useState(0);
  if (error) return <Failed error={error} retry={reload} />;
  if (!data) return <Loading label="Loading everyone affected" />;
  const status = (s: Subject) =>
    s.needs_action ? "failed" : s.waiting ? "waiting" : "delivered";
  const unnamed = data.unidentified.reduce((n, s) => n + s.affected, 0);
  const all = [...data.customers, ...data.repositories];
  // In the server's order: what needs her first, so these are not newer and older.
  const last = Math.max(0, Math.ceil(all.length / 10) - 1);
  const at = Math.min(page, last);
  const shown = all.slice(at * 10, at * 10 + 10);
  return (
    <>
      <ul className="people">
        {shown.map((s) => (
          <li key={s.source + s.subject}>
            <Link to={lookupPath(s.email ?? s.subject!)}>
              {s.email ?? s.subject}
            </Link>
            <small>
              {s.kind === "repository" ? "Repository" : sourceName(s.source)},{" "}
              {count(s.affected, "event")}, {status(s)}
            </small>
          </li>
        ))}
      </ul>
      {all.length > 10 && (
        <Pager
          shown={`Showing ${at * 10 + 1} to ${at * 10 + shown.length} of ${all.length} affected`}
          words={["Previous", "Next"]}
          onBack={at > 0 ? () => setPage(at - 1) : undefined}
          onOn={at < last ? () => setPage(at + 1) : undefined}
        />
      )}
      {unnamed > 0 && (
        <p className="muted">
          {count(unnamed, "event")} with no customer named.
        </p>
      )}
    </>
  );
}

/** A circle in the first column; the title and everything under it line up in the second. */
function Card({
  id,
  tone,
  icon,
  title,
  state,
  children,
}: {
  id: string;
  tone: "red" | "amber";
  icon: IconName;
  title: string;
  state: string;
  children: ReactNode;
}) {
  return (
    <section
      className="panel card"
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
    >
      <Circle icon={icon} tone={tone} />
      <div className="body">
        <div className="title">
          <h2 id={`${id}-title`}>{title}</h2>
          <p className={tone}>{state}</p>
        </div>
        {children}
      </div>
    </section>
  );
}

function ResumeButton({
  appId,
  onDone,
}: {
  appId: string;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const resume = async () => {
    setBusy(true);
    try {
      await api(`/destinations/${appId}/paused`, { paused: false });
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "It did not resume.");
      setBusy(false);
    }
  };
  return (
    <>
      <button
        className="button block"
        disabled={busy}
        onClick={() => void resume()}
      >
        {busy ? "Resuming…" : "Resume sending"}
      </button>
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function ProblemCard({
  item,
  now,
  alert,
  onChange,
  onDenied,
}: {
  item: Extract<Item, { problem: Problem }>;
  now: number;
  alert?: ReactNode;
  onChange: () => void;
  onDenied: () => void;
}) {
  const { problem: p, kind, paused, id } = item;
  const linked = location.pathname === `/incidents/${p.id}`;
  const [all, setAll] = useState(linked);
  // The alert links to /incidents/:id: open that card.
  useEffect(() => {
    if (linked) document.getElementById(id)?.scrollIntoView();
  }, [linked, id]);

  const one = p.waiting === 1;
  const title =
    kind === "recovering"
      ? `${p.name} is catching up`
      : `${kind === "missed" ? "Check" : "Fix"} the ${p.name}`;
  const state = paused
    ? "Paused"
    : kind === "recovering"
      ? "Working again"
      : kind === "missed"
        ? "Failed"
        : `Failing for ${minutes(now - p.failing_since!)}`;
  const older =
    p.needs_action === 1
      ? "1 older event; send it"
      : `${p.needs_action} older events; send those`;

  const records = p.by_source.reduce((n, s) => n + s.records, 0);
  const rest = [
    records - p.top.length > 0 &&
      `${records - p.top.length} more customer ${records - p.top.length === 1 ? "record" : "records"}`,
    ...[
      ["repositories", "code repository", "code repositories"],
      [
        "unidentified",
        "event with no customer named",
        "events with no customer named",
      ],
    ].map(([field, one, many]) => {
      const n = p.by_source.reduce(
        (sum, s) => sum + s[field as "repositories" | "unidentified"],
        0,
      );
      return n > 0 && count(n, one!, many);
    }),
  ].filter(Boolean) as string[];

  const everyone = p.by_source.reduce(
    (n, s) => n + s.records + s.repositories,
    0,
  );

  return (
    <Card
      id={id}
      tone={kind === "failing" ? "red" : "amber"}
      icon={kind === "recovering" ? "clock" : "alert"}
      title={title}
      state={state}
    >
      <p>
        {kind === "recovering" ? (
          `Nothing to do. Latch is delivering ${count(p.waiting, "event")} now.`
        ) : (
          <>
            {kind === "failing" && `${symptom(p)} `}
            {p.waiting > 0 ? (
              <>
                {count(p.waiting, "event is", "events are")} waiting and will{" "}
                {paused
                  ? `be delivered when you resume. It is paused, so fix it first.`
                  : `be delivered once it works.`}
                {p.held_until
                  ? ` ${one ? "It is" : "The oldest is"} kept until ${day(p.held_until)}.`
                  : ""}
                {p.needs_action > 0 &&
                  ` Latch gave up on ${older} again after the fix.`}
              </>
            ) : (
              `${count(p.needs_action, "event")} failed: Latch gave up. ${p.needs_action === 1 ? "It is saved: send it" : "They are saved: send them"} again after the fix.`
            )}
          </>
        )}
      </p>

      {all ? (
        <Everyone incidentId={p.id} onDenied={onDenied} />
      ) : (
        <>
          {p.top.length > 0 && (
            <ul className="well" aria-label="Who is affected">
              {p.top.map((t) => (
                <li key={t.source + t.who}>
                  <Link to={lookupPath(t.who)}>{t.who}</Link>
                  <span>
                    {sourceName(t.source)}, {count(t.count, "event")}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {rest.length > 0 && (
            <p className="muted">
              {p.top.length ? "Also " : "Affected: "}
              {rest.join(" and ")}
            </p>
          )}
        </>
      )}

      <div className="actions">
        {paused && <ResumeButton appId={p.destination_id} onDone={onChange} />}
        {p.needs_action > 0 && (
          <ReplayButton
            className="button primary"
            label={`Send ${p.needs_action} again`}
            title={`Send ${count(p.needs_action, "event")} to ${p.name} again?`}
            path={`/incidents/${p.id}/replay`}
            onDone={onChange}
          />
        )}
        {(rest.length > 0 || all) && (
          <button
            className={`button ${p.needs_action ? "" : "primary"}`}
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all
              ? "Show fewer"
              : everyone
                ? `See all ${everyone} affected`
                : "See what is affected"}
          </button>
        )}
        {alert}
      </div>
    </Card>
  );
}

function RefusedCard({ id, rejection }: { id: string; rejection: Rejection }) {
  const { source, reason, count: n } = rejection;
  const name = sourceName(source);
  const anchor = ["stripe", "shopify", "github"].includes(source)
    ? source
    : "refused";
  return (
    <Card
      id={id}
      tone="red"
      icon="cross"
      title={`${n} ${name} ${n === 1 ? "request" : "requests"} rejected`}
      state="Not saved"
    >
      <p>
        {reason === "bad_signature" ? (
          <>
            The signature did not match. Check the {name} secret, then{" "}
            {source === "shopify"
              ? "see how to get the data back."
              : `ask ${name} to send again.`}
          </>
        ) : reason === "too_large" ? (
          `${n === 1 ? "It was" : "They were"} larger than 512 KB, the most Latch accepts.`
        ) : n === 1 ? (
          "It was not readable text."
        ) : (
          "They were not readable text."
        )}
      </p>
      <p className="muted">
        In the last 24 hours, most recently at {time(rejection.latest)}.
      </p>
      <Link className="more" to={`/recovery#${anchor}`}>
        How to get {n === 1 ? "it" : "them"} back
      </Link>
    </Card>
  );
}

function PausedCard({
  id,
  app,
  onChange,
}: {
  id: string;
  app: Destination;
  onChange: () => void;
}) {
  return (
    <Card id={id} tone="amber" icon="pause" title={app.name} state="Paused">
      <p>
        {app.waiting
          ? `${count(app.waiting, "event is", "events are")} saved and waiting.`
          : "Nothing is waiting for it."}
      </p>
      <ResumeButton appId={app.id} onDone={onChange} />
    </Card>
  );
}

/** Says what may be missing and what to do. It never says everything is back. */
function OutageCard({
  outage: o,
  onChange,
}: {
  outage: Outage;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dismiss = async () => {
    setBusy(true);
    try {
      await api(`/outages/${o.id}/dismiss`, {});
      onChange();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "It was not dismissed.",
      );
      setBusy(false);
    }
  };
  const checkPath = `/stripe-check?from=${o.started_at}&to=${o.ended_at}`;
  const missing = o.stripe_missing;
  return (
    <Card
      id={`outage-${o.id}`}
      tone="amber"
      icon="alert"
      title="Events may be missing"
      state={`${time(o.started_at)} to ${time(o.ended_at)}`}
    >
      <p>
        Latch’s regular check did not run for{" "}
        {minutes(o.ended_at - o.started_at)}, so it may have been down.
      </p>
      {missing === null ? (
        <p>
          <b>Stripe has not been checked.</b>{" "}
          <Link to={checkPath}>Check Stripe for that time</Link>
        </p>
      ) : (
        <p>
          <b>
            {missing
              ? `Latch may be missing ${o.stripe_more ? "at least " : ""}${count(missing, "Stripe event")}.`
              : "Stripe listed nothing from then that Latch does not have."}
          </b>{" "}
          Checked at {time(o.stripe_checked_at!)}. Nothing has been imported.{" "}
          <Link to={checkPath}>
            {missing ? "Review and import" : "Check Stripe again"}
          </Link>
        </p>
      )}
      <p>
        GitHub and Shopify are not checked for you. See the steps for{" "}
        <Link to="/recovery#github">GitHub</Link> and{" "}
        <Link to="/recovery#shopify">Shopify</Link>.
      </p>
      {o.alert_state !== "sent" && (
        <p className="muted">
          {o.alert_state === "failed" ? "Alert failed." : "Alert waiting."}
        </p>
      )}
      <div className="actions">
        <button
          className="button"
          disabled={busy}
          onClick={() => void dismiss()}
        >
          {busy ? "Dismissing…" : "Dismiss"}
        </button>
      </div>
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

function Overview({
  lookup,
  onDenied,
}: {
  lookup: ReactNode;
  onDenied: () => void;
}) {
  const { data, error, reload } = useResource<Home>("/home", 15_000, onDenied);
  if (!data) {
    return (
      <>
        <Headline
          title={error ? "Latch could not load" : "Checking your apps"}
        />
        {lookup}
        {error ? (
          <Failed error={error} retry={reload} />
        ) : (
          <Loading label="Checking what needs you" />
        )}
      </>
    );
  }
  const items = problemsOf(data);
  const { title, text } = headline(data, items);
  const alertFor = (id: string) => {
    const record = data.alerts.find((a) => a.incident_id === id);
    return record && <CardAlert record={record} channel={data.alert_channel} />;
  };
  const card = (item: Item) =>
    item.kind === "refused" ? (
      <RefusedCard key={item.id} id={item.id} rejection={item.rejection} />
    ) : item.kind === "paused" ? (
      <PausedCard key={item.id} id={item.id} app={item.app} onChange={reload} />
    ) : (
      <ProblemCard
        key={item.id}
        item={item}
        now={data.now}
        alert={alertFor(item.problem.id)}
        onChange={reload}
        onDenied={onDenied}
      />
    );
  // Cards with people in them get the wide column; short ones sit beside it.
  const main = items.filter((i) => "problem" in i);
  const side = items
    .filter((i) => !("problem" in i))
    .sort(
      (a, b) => Number(a.kind === "refused") - Number(b.kind === "refused"),
    );
  const practice = data.destinations
    .filter((d) => d.kind === "simulator")
    .map((d) => shortName(d.name));

  const apps = <AppsNow home={data} items={items} />;

  return (
    <>
      <Headline title={title}>{text}</Headline>
      {lookup}
      {error && <Failed error={error} retry={reload} stale />}
      {data.outages.map((outage) => (
        <OutageCard key={outage.id} outage={outage} onChange={reload} />
      ))}
      {items.length > 0 ? (
        <div className={`cards ${main.length ? "split" : ""}`}>
          {main.length > 0 && <div>{main.map(card)}</div>}
          <div>
            {side.map(card)}
            {apps}
          </div>
        </div>
      ) : (
        <>
          {apps}
          <p className="muted">
            Expected something that is not here? The{" "}
            <Link to="/recovery">recovery guide</Link> says how to get it back.
          </p>
        </>
      )}
      <AlertHistory alerts={data.alerts} channel={data.alert_channel} />
      {practice.length > 0 && (
        <p className="muted practice">
          Practice apps run by Latch, with made-up data: {practice.join(", ")}.{" "}
          <Link to="/try">Send them events</Link>
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Looking someone up

function Found({
  term,
  lookup,
  onDenied,
}: {
  term: string;
  lookup: ReactNode;
  onDenied: () => void;
}) {
  return (
    <>
      <BackHome />
      <Headline title={term}>Events that name this customer.</Headline>
      {lookup}
      <EventPages
        key={term}
        query={`customer=${encodeURIComponent(term)}`}
        everyMs={15_000}
        onDenied={onDenied}
        empty={
          <p className="panel">
            No saved event names this customer. Check the exact email or ID. If
            Latch may not have received it, follow the{" "}
            <Link to="/recovery">recovery guide</Link>.
          </p>
        }
      />
    </>
  );
}
