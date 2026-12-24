/** Every saved event, newest first, narrowed by what became of it and by app. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { EventLine, EventList } from "./api";
import {
  Failed,
  Link,
  Loading,
  Pager,
  count,
  navigate,
  time,
  useResource,
} from "./ui";
import {
  Circle,
  sourceName,
  typeName,
  type IconName,
  type Tone,
} from "./words";

const STATES = [
  { value: "", label: "Any" },
  { value: "not_sent", label: "Failed" },
  { value: "waiting", label: "Waiting" },
  { value: "sent", label: "Delivered" },
];

/** Where she was in a list, so coming back from an event returns there. */
let left: { query: string; cursors: string[]; scroll: number } | undefined;

function eventState(e: EventLine): {
  icon: IconName;
  tone: Tone;
  word: string;
} {
  if (!e.deliveries)
    return { icon: "alert", tone: "grey", word: "No app gets it" };
  if (!e.not_received_by)
    return { icon: "check", tone: "green", word: "Delivered" };
  return e.waiting
    ? { icon: "clock", tone: "amber", word: "Waiting" }
    : { icon: "cross", tone: "red", word: "Failed" };
}

/** Who or what an event is about, in the words the list shows. */
function about(e: EventLine) {
  if (e.subject_kind === "repository") return `${e.subject_id} repository`;
  return e.subject_email ?? e.subject_id ?? "No email on this event";
}

function EventRow({
  event: e,
  onOpen,
}: {
  event: EventLine;
  onOpen: () => void;
}) {
  const open = (click: MouseEvent) => {
    if (click.metaKey || click.ctrlKey || click.shiftKey) return;
    click.preventDefault();
    onOpen();
    // Remembered in the history entry, for the way back.
    const back = location.pathname + location.search;
    navigate(`/events/${e.id}`, { state: { back } });
  };
  const { icon, tone, word } = eventState(e);
  return (
    <li>
      <a href={`/events/${e.id}`} onClick={open}>
        <Circle icon={icon} tone={tone} />
        <span className="what">
          <b>{typeName(e.type)}</b>
          <small>{about(e)}</small>
          {e.not_received_by && (
            <small>
              {e.not_received_by.split(",").join(" and ")} does not have it
            </small>
          )}
        </span>
        <span className="when">
          <b className={tone}>{word}</b>
          <small>
            {sourceName(e.source)}, {time(e.received_at)}
          </small>
        </span>
      </a>
    </li>
  );
}

/**
 * A list of events, ten to a page. Each older page is asked for by the cursor the page
 * before it gave, and the cursors are kept, so Newer returns to the same ten.
 */
export function EventPages({
  query,
  everyMs,
  onDenied,
  empty,
  onData,
  refresh,
}: {
  query: string;
  everyMs?: number;
  onDenied: () => void;
  empty: ReactNode;
  onData?: (data: EventList) => void;
  /** Changing it asks for the page again. */
  refresh?: number;
}) {
  const [back] = useState(() => (left?.query === query ? left : undefined));
  const [stack, setStack] = useState({
    query,
    cursors: back?.cursors ?? [""],
  });
  const cursors = stack.query === query ? stack.cursors : [""];
  const before = cursors.at(-1)!;
  const { data, error, loading, reload } = useResource<EventList>(
    // The server ignores `again`: a new number only makes this a new request.
    `/events?${query}${before && `&before=${encodeURIComponent(before)}`}${refresh ? `&again=${refresh}` : ""}`,
    everyMs,
    onDenied,
    query,
  );

  useEffect(() => {
    left = undefined;
  }, []);
  useEffect(() => {
    if (data) onData?.(data);
  }, [data, onData]);
  const scroll = useRef(back?.scroll);
  useLayoutEffect(() => {
    if (data && scroll.current !== undefined) {
      scrollTo(0, scroll.current);
      scroll.current = undefined;
    }
  }, [data]);

  const go = (next: string[]) => {
    setStack({ query, cursors: next });
    scrollTo(0, 0);
  };

  return (
    <>
      {error && <Failed error={error} retry={reload} stale={!!data} />}
      {!data && !error && <Loading label="Loading events" />}
      {data && data.total === 0 && empty}
      {data && data.events.length > 0 && (
        <ul className="panel rows events" aria-busy={loading}>
          {data.events.map((e) => (
            <EventRow
              key={e.id}
              event={e}
              onOpen={() => {
                left = { query, cursors, scroll: scrollY };
              }}
            />
          ))}
        </ul>
      )}
      {(cursors.length > 1 || (data && data.total > 0)) && (
        <Pager
          shown={
            data && data.events.length
              ? `Showing ${data.newer + 1} to ${data.newer + data.events.length} of ${count(data.total, "event")}`
              : ""
          }
          words={["Newer", "Older"]}
          onBack={
            cursors.length > 1 && !loading
              ? () => go(cursors.slice(0, -1))
              : undefined
          }
          onOn={
            data?.next && !loading && !error
              ? () => go([...cursors, data.next!])
              : undefined
          }
        />
      )}
    </>
  );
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
  const [apps, setApps] = useState<EventList["apps"]>([]);
  const [refresh, setRefresh] = useState(0);
  const onData = useCallback((data: EventList) => setApps(data.apps), []);

  const filter = (name: string, value: string) => {
    const next = new URLSearchParams(query);
    if (value) next.set(name, value);
    else next.delete(name);
    navigate(next.size ? `/events?${next}` : "/events", { replace: true });
  };

  return (
    <>
      <div className="headline">
        <h1 tabIndex={-1}>Events</h1>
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
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.removed ? " (removed)" : ""}
              </option>
            ))}
          </select>
        </label>
        <button className="button" onClick={() => setRefresh((n) => n + 1)}>
          Refresh
        </button>
      </div>
      <EventPages
        query={query}
        onDenied={onDenied}
        onData={onData}
        refresh={refresh}
        empty={
          <p className="panel">
            {query ? (
              <>
                No events match. <Link to="/events">Show all events</Link>
              </>
            ) : (
              <>
                No events yet. <Link to="/try">Send some from Try it</Link>
              </>
            )}
          </p>
        }
      />
    </>
  );
}
