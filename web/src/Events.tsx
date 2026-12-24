/** Every saved event, newest first, narrowed by what became of it and by app. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { ApiError, api, type EventLine, type EventList } from "./api";
import { Failed, Link, Loading, count, navigate } from "./ui";
import { Status, sourceName } from "./words";

const STATES = [
  { value: "", label: "Any" },
  { value: "not_sent", label: "Not sent" },
  { value: "waiting", label: "Waiting" },
  { value: "sent", label: "Sent" },
];

/** Where she was in the list, so coming back from an event returns there. */
let left: { query: string; pages: number; scroll: number } | undefined;

function eventState(e: EventLine) {
  if (!e.deliveries)
    return (
      <Status icon="alert" tone="grey">
        No app gets it
      </Status>
    );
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

export function EventRow({
  event: e,
  when,
  onOpen,
}: {
  event: EventLine;
  when: string;
  onOpen?: () => void;
}) {
  const open = (click: MouseEvent) => {
    if (click.metaKey || click.ctrlKey || click.shiftKey) return;
    click.preventDefault();
    onOpen?.();
    // Remembered in the history entry, for the way back.
    const back = location.pathname + location.search;
    navigate(`/events/${e.id}`, { state: { back } });
  };
  const who = e.subject_email ?? e.subject_id;
  return (
    <li>
      <a href={`/events/${e.id}`} onClick={open}>
        <span>
          <b>{e.type}</b>
          <small>
            {when} · {sourceName(e.source)}
            {who ? ` · ${who}` : ""}
          </small>
          {e.not_received_by && (
            <small>
              {e.not_received_by.split(",").join(" and ")} does not have it
            </small>
          )}
        </span>
        {eventState(e)}
      </a>
    </li>
  );
}

interface Loaded {
  query: string;
  events: EventLine[];
  next: string | null;
  apps: EventList["apps"];
  pages: number;
}

async function fetchPages(query: string, pages: number): Promise<Loaded> {
  const loaded: Loaded = { query, events: [], next: null, apps: [], pages: 0 };
  do {
    const before = loaded.next
      ? `&before=${encodeURIComponent(loaded.next)}`
      : "";
    const page = await api<EventList>(`/events?${query}${before}`);
    loaded.events.push(...page.events);
    loaded.next = page.next;
    loaded.apps = page.apps;
    loaded.pages++;
  } while (loaded.next && loaded.pages < pages);
  return loaded;
}

const day = (at: number) => {
  const date = new Date(at);
  if (date.toDateString() === new Date().toDateString()) return "Today";
  return date.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
};

const clock = (at: number) =>
  new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });

function byDay(events: EventLine[]) {
  const days: { day: string; events: EventLine[] }[] = [];
  for (const e of events) {
    const name = day(e.received_at);
    if (days.at(-1)?.day !== name) days.push({ day: name, events: [] });
    days.at(-1)!.events.push(e);
  }
  return days;
}

export function EventsScreen({
  search,
  onDenied,
}: {
  search: string;
  onDenied: () => void;
}) {
  const params = new URLSearchParams(search);
  const status = params.get("status") ?? "";
  const app = params.get("destination") ?? "";
  const query = new URLSearchParams({
    ...(status && { status }),
    ...(app && { destination: app }),
  }).toString();

  const [loaded, setLoaded] = useState<Loaded>();
  const [failure, setFailure] = useState<{ query: string; error: ApiError }>();
  const [busy, setBusy] = useState(false);
  const wanted = useRef(query);
  const scroll = useRef<number>(undefined);

  /** Runs a fetch, and drops its answer if the filters have changed meanwhile. */
  const run = useCallback(
    (fetching: () => Promise<Loaded>) =>
      fetching().then(
        (next) => {
          if (next.query !== wanted.current) return;
          setLoaded(next);
          setFailure(undefined);
        },
        (error: unknown) => {
          if (!(error instanceof ApiError)) throw error;
          if (error.status === 401) onDenied();
          setFailure({ query: wanted.current, error });
        },
      ),
    [onDenied],
  );

  /** The same, for a button: it is disabled while the answer is coming. */
  const press = async (fetching: () => Promise<Loaded>) => {
    setBusy(true);
    await run(fetching);
    setBusy(false);
  };

  useEffect(() => {
    wanted.current = query;
    const back = left?.query === query ? left : undefined;
    left = undefined;
    scroll.current = back?.scroll;
    void run(() => fetchPages(query, back?.pages ?? 1));
  }, [query, run]);

  useLayoutEffect(() => {
    if (loaded && scroll.current !== undefined) {
      scrollTo(0, scroll.current);
      scroll.current = undefined;
    }
  }, [loaded]);

  const current = loaded?.query === query ? loaded : undefined;
  const error = failure?.query === query ? failure.error : undefined;
  const filtered = !!query;

  const filter = (name: string, value: string) => {
    const next = new URLSearchParams(query);
    if (value) next.set(name, value);
    else next.delete(name);
    navigate(next.size ? `/events?${next}` : "/events", { replace: true });
  };
  const more = (from: Loaded) =>
    press(async () => {
      const page = await api<EventList>(
        `/events?${from.query}&before=${encodeURIComponent(from.next!)}`,
      );
      return {
        ...from,
        events: [...from.events, ...page.events],
        next: page.next,
        pages: from.pages + 1,
      };
    });
  const remember = () => {
    if (current) left = { query, pages: current.pages, scroll: scrollY };
  };

  return (
    <>
      <div className="headline">
        <h1 tabIndex={-1}>Events</h1>
        <p>Everything Latch has saved, newest first.</p>
      </div>
      <div className="filters">
        <label className="field">
          <span>Status</span>
          <select
            value={status}
            onChange={(e) => filter("status", e.target.value)}
          >
            {STATES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>App</span>
          <select
            value={app}
            onChange={(e) => filter("destination", e.target.value)}
          >
            <option value="">All apps</option>
            {loaded?.apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.removed ? " (removed)" : ""}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button"
          disabled={busy}
          onClick={() =>
            void press(() => fetchPages(query, current?.pages ?? 1))
          }
        >
          Refresh
        </button>
      </div>

      {error && (
        <Failed
          error={error}
          retry={() => void press(() => fetchPages(query, current?.pages ?? 1))}
          stale={!!current}
        />
      )}
      {!current && !error && <Loading label="Loading events" />}
      {current && current.events.length === 0 && (
        <p>
          {filtered ? (
            <>
              No events match. <Link to="/events">Show all events</Link>
            </>
          ) : (
            <>
              No events yet. <Link to="/try">Send some from Try it</Link>
            </>
          )}
        </p>
      )}
      {current && current.events.length > 0 && (
        <>
          <p className="muted shown" role="status">
            {current.next
              ? `Showing the newest ${current.events.length}. There are more.`
              : `Showing all ${count(current.events.length, "event")}.`}
          </p>
          {byDay(current.events).map((group) => (
            <section key={group.day}>
              <h2 className="day">{group.day}</h2>
              <ul className="panel rows">
                {group.events.map((e) => (
                  <EventRow
                    key={e.id}
                    event={e}
                    when={clock(e.received_at)}
                    onOpen={remember}
                  />
                ))}
              </ul>
            </section>
          ))}
          {current.next && (
            <button
              className="button more-events"
              disabled={busy}
              onClick={() => void more(current)}
            >
              {busy ? "Loading…" : "Show 50 more"}
            </button>
          )}
        </>
      )}
    </>
  );
}
