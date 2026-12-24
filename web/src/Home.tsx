/**
 * What needs her. A headline for the most serious problem, the apps that are fine,
 * then one card for each problem with the one thing to do about it.
 */
import { useEffect, useState, type ReactNode, type SubmitEvent } from "react";
import {
  api,
  type Destination,
  type EventLine,
  type EventList,
  type Home,
  type Incident,
  type Problem,
  type Subject,
} from "./api";
import { AlertHistory, CardAlert } from "./Alerts";
import {
  BackHome,
  Failed,
  Link,
  Loading,
  ReplayButton,
  count,
  navigate,
  time,
  useResource,
} from "./ui";
import {
  Icon,
  Status,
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
  const lookup = <Lookup key={term} term={term} />;
  return term ? (
    <Found term={term} lookup={lookup} onDenied={onDenied} />
  ) : (
    <Overview lookup={lookup} onDenied={onDenied} />
  );
}

function Lookup({ term }: { term: string }) {
  const [value, setValue] = useState(term);
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    navigate(
      value.trim() ? `/?customer=${encodeURIComponent(value.trim())}` : "/",
    );
  };
  return (
    <form className="lookup" role="search" onSubmit={submit}>
      <label htmlFor="customer" className="sr-only">
        Customer email or ID
      </label>
      <input
        id="customer"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Customer email or ID"
        autoCapitalize="none"
        autoCorrect="off"
        enterKeyHint="search"
      />
      <button className="button">Find</button>
    </form>
  );
}

function Headline({
  title,
  children,
  after,
}: {
  title: string;
  children?: ReactNode;
  after?: ReactNode;
}) {
  return (
    <div className="headline">
      <h1 tabIndex={-1}>{title}</h1>
      {children && <p>{children}</p>}
      {after}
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

/** Fits "It … since 11:18". */
function symptom(p: Problem) {
  if (p.failure?.outcome === "http_error") return "has returned errors";
  if (p.failure?.outcome === "timeout") return "has not answered in time";
  return "could not be reached";
}

function headline(
  home: Home,
  items: Item[],
): { title: string; text: ReactNode } {
  const first = items[0];
  if (!first) {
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
  const failing = items.filter((i) => i.kind === "failing");
  switch (first.kind) {
    case "failing": {
      const p = first.problem;
      const others = failing.length - 1;
      return {
        title: others
          ? `Your ${p.name} and ${count(others, "other app")} are failing`
          : `Your ${p.name} is failing`,
        text: `${others ? shortName(p.name) : "It"} ${symptom(p)} since ${time(p.failing_since!)}.${p.waiting ? " Events Latch accepted are saved and will be sent when it works again." : " Latch has stopped trying some events. They are still saved."}`,
      };
    }
    case "missed":
      return {
        title: `Your ${first.problem.name} missed some events`,
        text: `Latch stopped trying to send ${count(first.problem.needs_action, "event")}. They are saved, and you can send them again.`,
      };
    case "refused": {
      const r = first.rejection;
      return {
        title: `Some ${sourceName(r.source)} requests are not being saved`,
        text: "Latch turned them away, so it has no copy of them.",
      };
    }
    case "paused":
      return {
        title: `Your ${first.app.name} is paused`,
        text: "Latch is saving its events and will send them when you resume.",
      };
    case "recovering":
      return {
        title: `Your ${first.problem.name} is working again`,
        text: "Latch is sending what it saved. There is nothing to do.",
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
      <li>
        <Status icon={icon} tone={tone}>
          {names.format(group.map((d) => d.name))}{" "}
          {group.length === 1 ? one : many}
        </Status>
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
      {line(
        working,
        "working",
        "green",
        "is working as normal.",
        "are working as normal.",
      )}
      {line(
        retrying,
        "waiting",
        "amber",
        "is being retried after errors.",
        "are being retried after errors.",
      )}
      {line(
        unused,
        "waiting",
        "grey",
        "has had nothing sent to it yet.",
        "have had nothing sent to them yet.",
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
  return date.toDateString() === new Date().toDateString()
    ? clock
    : `${date.toLocaleDateString("en-GB", { weekday: "long" })} ${clock}`;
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
  if (error) return <Failed error={error} retry={reload} />;
  if (!data) return <Loading label="Loading everyone affected" />;
  const status = (s: Subject) =>
    s.needs_action ? "not sent" : s.waiting ? "waiting" : "sent";
  const unnamed = data.unidentified.reduce((n, s) => n + s.affected, 0);
  return (
    <>
      <ul className="people">
        {data.customers.map((s) => (
          <li key={s.source + s.subject}>
            <Link to={lookupPath(s.email ?? s.subject!)}>
              {s.email ?? s.subject}
            </Link>
            <small>
              {sourceName(s.source)} · {count(s.affected, "event")} ·{" "}
              {status(s)}
            </small>
          </li>
        ))}
        {data.repositories.map((s) => (
          <li key={s.source + s.subject}>
            <Link to={lookupPath(s.subject!)}>{s.subject}</Link>
            <small>
              Code repository · {count(s.affected, "event")} · {status(s)}
            </small>
          </li>
        ))}
      </ul>
      {unnamed > 0 && (
        <p className="muted">
          {count(unnamed, "event")} with no customer named.
        </p>
      )}
    </>
  );
}

function Card({
  id,
  tone,
  icon,
  title,
  children,
}: {
  id: string;
  tone: "red" | "amber";
  icon: IconName;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`panel card ${tone}`}
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
    >
      <h2 id={`${id}-title`}>
        <Icon name={icon} />
        {title}
      </h2>
      {children}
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
  alert,
  onChange,
  onDenied,
}: {
  item: Extract<Item, { problem: Problem }>;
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

  const name = shortName(p.name);
  const waiting = count(p.waiting, "delivery", "deliveries");
  const stopped = count(p.needs_action, "delivery", "deliveries");
  const title =
    kind === "recovering"
      ? `${waiting} to ${name} ${p.waiting === 1 ? "is" : "are"} being sent`
      : p.waiting
        ? `${waiting} to ${name} ${p.waiting === 1 ? "is" : "are"} waiting`
        : `${stopped} to ${name} did not arrive`;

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

  return (
    <Card
      id={id}
      tone={kind === "failing" ? "red" : "amber"}
      icon={kind === "recovering" ? "waiting" : "alert"}
      title={title}
    >
      <p>
        {kind === "recovering" ? (
          <>Nothing to do. Latch is sending them now.</>
        ) : paused ? (
          <>
            <b>Do this:</b> fix the {p.name}, then resume sending. It is paused.
          </>
        ) : p.waiting ? (
          <>
            <b>Do this:</b> fix the {p.name}. Latch then sends them for you.
            {p.held_until
              ? ` The oldest is kept until ${day(p.held_until)}.`
              : ""}
          </>
        ) : (
          <>
            <b>Do this:</b> {kind === "failing" ? "fix" : "check"} the {p.name},
            then send them again.
          </>
        )}
        {p.waiting > 0 &&
          p.needs_action > 0 &&
          ` Latch has stopped trying ${p.needs_action} older ones; send those again after the fix.`}
      </p>

      {all ? (
        <Everyone incidentId={p.id} onDenied={onDenied} />
      ) : (
        <>
          {p.top.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th scope="col">Who is affected</th>
                  <th scope="col">From</th>
                  <th scope="col">Events</th>
                </tr>
              </thead>
              <tbody>
                {p.top.map((t) => (
                  <tr key={t.source + t.who}>
                    <td>
                      <Link to={lookupPath(t.who)}>{t.who}</Link>
                    </td>
                    <td>{sourceName(t.source)}</td>
                    <td>
                      {t.count}
                      <span className="narrow">
                        {" "}
                        {t.count === 1 ? "event" : "events"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
            className="button primary block"
            label={`Send ${p.needs_action} again`}
            title={`Send ${count(p.needs_action, "event")} to ${p.name} again?`}
            path={`/incidents/${p.id}/replay`}
            onDone={onChange}
          />
        )}
        {(rest.length > 0 || all) && (
          <button
            className={`button block ${p.needs_action ? "" : "primary"}`}
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? "Show fewer" : "See everyone affected"}
          </button>
        )}
      </div>
      {alert}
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
      tone="amber"
      icon="refused"
      title={`${n} ${name} ${n === 1 ? "request was" : "requests were"} not saved`}
    >
      <p>
        {reason === "bad_signature" ? (
          <>
            The signature was wrong. Check the {name} secret, then{" "}
            {source === "shopify"
              ? "see how to get the data back."
              : `ask ${name} to send again.`}
          </>
        ) : reason === "too_large" ? (
          "They were larger than 512 KB, the most Latch accepts."
        ) : (
          "They were not readable text."
        )}
      </p>
      <p className="muted">
        In the last 24 hours, most recently at {time(rejection.latest)}.
      </p>
      <Link className="more" to={`/recovery#${anchor}`}>
        Show me how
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
    <Card id={id} tone="amber" icon="paused" title={`${app.name} is paused`}>
      <p>
        {app.waiting
          ? `${count(app.waiting, "event is", "events are")} saved and waiting.`
          : "Nothing is waiting for it."}
      </p>
      <ResumeButton appId={app.id} onDone={onChange} />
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

  return (
    <>
      <Headline title={title} after={<AppsNow home={data} items={items} />}>
        {text}
      </Headline>
      {lookup}
      {error && <Failed error={error} retry={reload} stale />}
      {items.length > 0 && (
        <div className={`cards ${main.length && side.length ? "split" : ""}`}>
          {main.length > 0 && <div>{main.map(card)}</div>}
          {side.length > 0 && <div>{side.map(card)}</div>}
        </div>
      )}
      {items.length === 0 && (
        <p className="muted">
          Expected something that is not here? The{" "}
          <Link to="/recovery">recovery guide</Link> says how to get it back.
        </p>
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

function eventState(e: EventLine) {
  if (!e.not_received_by)
    return (
      <Status icon="working" tone="green">
        Sent
      </Status>
    );
  return e.waiting ? (
    <Status icon="waiting" tone="amber">
      Waiting
    </Status>
  ) : (
    <Status icon="failing" tone="red">
      Not sent
    </Status>
  );
}

function Found({
  term,
  lookup,
  onDenied,
}: {
  term: string;
  lookup: ReactNode;
  onDenied: () => void;
}) {
  const { data, error, reload } = useResource<EventList>(
    `/events?customer=${encodeURIComponent(term)}`,
    15_000,
    onDenied,
  );
  return (
    <>
      <BackHome />
      <Headline title={term}>
        {data &&
          (data.events.length === 0
            ? "No saved event names this customer. Check the exact email or ID."
            : `${count(data.events.length, "event")}${data.next ? ", the latest shown" : ""}, newest first.`)}
      </Headline>
      {lookup}
      {error && <Failed error={error} retry={reload} stale={!!data} />}
      {!data && !error && <Loading label="Looking up the customer" />}
      {data && data.events.length === 0 && (
        <p>
          If Latch may not have received it, follow the{" "}
          <Link to="/recovery">recovery guide</Link>.
        </p>
      )}
      {data && data.events.length > 0 && (
        <ul className="panel rows">
          {data.events.map((e) => (
            <li key={e.id}>
              <Link to={`/events/${e.id}`}>
                <span>
                  <b>{e.type}</b>
                  <small>
                    {sourceName(e.source)} · {time(e.received_at)}
                    {e.not_received_by
                      ? ` · ${e.not_received_by} does not have it`
                      : ""}
                  </small>
                </span>
                {eventState(e)}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
