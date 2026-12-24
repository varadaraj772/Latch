/** Find the events Stripe made that Latch never got, and import them. */
import { useState, type SubmitEvent } from "react";
import { api, type StripeImport, type StripePreview } from "./api";
import { BackHome, ConfirmButton, Link, count, time, useResource } from "./ui";
import { Circle, Status, typeName } from "./words";

/** Enough for 1,000 events; more than that wants a narrower window. */
const MOST_PAGES = 10;

interface Asked {
  practice: boolean;
  from: number;
  to: number;
}
interface Found {
  asked: Asked;
  listed: number;
  missing: StripePreview["missing"];
}

/** The times named in the link from an outage notice, if this is one. */
function linked() {
  const query = new URLSearchParams(location.search);
  const from = Number(query.get("from"));
  const to = Number(query.get("to"));
  return from > 0 && to > from ? { from, to } : null;
}

/** For a date and time field, in the browser's own zone. */
const field = (at: number) =>
  new Date(at - new Date(at).getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);

const message = (cause: unknown) =>
  cause instanceof Error ? cause.message : "That did not work.";

export function StripeCheckScreen({ onDenied }: { onDenied: () => void }) {
  const status = useResource<{ keySet: boolean }>(
    "/stripe-check",
    undefined,
    onDenied,
  );
  const keySet = status.data?.keySet ?? false;
  const [outage] = useState(linked);
  // A real outage is never filled in with practice mode: she has to pick it.
  const [mode, setMode] = useState<"stripe" | "practice" | undefined>(
    outage ? "stripe" : undefined,
  );
  const practice = (mode ?? (keySet ? "stripe" : "practice")) === "practice";
  const [now] = useState(() => Date.now());
  const [from, setFrom] = useState(() =>
    field(outage?.from ?? now - 6 * 3_600_000),
  );
  /** Empty means up to now. */
  const [to, setTo] = useState(() => (outage ? field(outage.to + 59_999) : ""));

  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [found, setFound] = useState<Found>();
  const [unticked, setUnticked] = useState<string[]>([]);
  const [done, setDone] = useState("");

  const clear = () => {
    setFound(undefined);
    setDone("");
    setError("");
  };

  const check = async (e: SubmitEvent) => {
    e.preventDefault();
    clear();
    const asked = {
      practice,
      from: new Date(from).getTime(),
      to: to ? new Date(to).getTime() : Date.now(),
    };
    const result: Found = { asked, listed: 0, missing: [] };
    try {
      let after: string | null = null;
      let pages = 0;
      do {
        setBusy(`Checked ${count(result.listed, "event")} so far…`);
        const page: StripePreview = await api("/stripe-check/preview", {
          ...asked,
          ...(after && { after }),
        });
        result.listed += page.listed;
        result.missing.push(...page.missing);
        after = page.next;
      } while (after && ++pages < MOST_PAGES);
      if (after)
        setError(
          `Only the newest ${result.listed} were checked. Choose a shorter time to see the rest.`,
        );
      setUnticked([]);
      setFound(result);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy("");
    }
  };

  const types = [...new Set(found?.missing.map((m) => m.type))].sort();
  const chosen = found?.missing.filter((m) => !unticked.includes(m.type)) ?? [];

  const run = async () => {
    if (!found) return;
    const wanted = types.filter((t) => !unticked.includes(t));
    const total = chosen.length;
    let imported = 0;
    let had = 0;
    clear();
    try {
      let after: string | null = null;
      do {
        setBusy(`Imported ${imported} of ${total}…`);
        const page: StripeImport = await api("/stripe-check/import", {
          ...found.asked,
          types: wanted,
          ...(after && { after }),
        });
        imported += page.imported;
        had += page.had;
        after = page.next;
        if (page.stopped) setError(page.stopped);
      } while (after);
    } catch (cause) {
      setError(
        `${message(cause)} What was imported is saved; check again to finish.`,
      );
    } finally {
      setBusy("");
      setDone(
        `Imported ${count(imported, "event")}.${had ? ` Latch already had ${had}.` : ""}`,
      );
    }
  };

  return (
    <>
      <BackHome />
      <div className="headline">
        <h1 tabIndex={-1}>Check Stripe for missed events</h1>
        <p>Nothing is imported until you say so.</p>
        <p className="untested">
          Tested in a real Stripe command-line sandbox with events made by{" "}
          <code>stripe trigger</code>: it listed 12 missing events, imported
          them, and a second check found none missing. Not tested on a live
          account or a large time window. The sandbox key expires.
        </p>
      </div>

      <div className="two">
        <div>
          <form className="panel step" onSubmit={(e) => void check(e)}>
            <Circle tone="ink">1</Circle>
            <div className="body">
              <h2>Choose where and when</h2>
              <p className="muted">
                Latch compares Stripe’s list of events with what it has saved.
              </p>
              <fieldset onChange={clear}>
                <legend className="sr-only">Where to look</legend>
                <label className="check">
                  <input
                    type="radio"
                    name="mode"
                    checked={practice}
                    onChange={() => setMode("practice")}
                  />
                  <span>
                    Practice with made-up events, no Stripe account needed
                  </span>
                </label>
                <label className="check">
                  <input
                    type="radio"
                    name="mode"
                    checked={!practice}
                    disabled={!keySet}
                    onChange={() => setMode("stripe")}
                  />
                  <span>
                    Your Stripe test account
                    {status.data &&
                      !keySet &&
                      " (no key is set up on this server)"}
                  </span>
                </label>
              </fieldset>
              <div className="filters">
                <label className="field">
                  <span>From</span>
                  <input
                    type="datetime-local"
                    required
                    value={from}
                    min={field(now - 30 * 24 * 3_600_000)}
                    onChange={(e) => {
                      setFrom(e.target.value);
                      clear();
                    }}
                  />
                </label>
                <label className="field">
                  <span>Until (empty means now)</span>
                  <input
                    type="datetime-local"
                    value={to}
                    onChange={(e) => {
                      setTo(e.target.value);
                      clear();
                    }}
                  />
                </label>
              </div>
              <div className="actions">
                <button
                  className="button primary"
                  disabled={!!busy || (!practice && !keySet)}
                >
                  Check
                </button>
              </div>
            </div>
          </form>
          <p className="result" role="status">
            {busy || done}
          </p>
          {error && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
          {done && (
            <p>
              <Link to="/events">See them in Events</Link>
            </p>
          )}
        </div>

        <div>
          {found && (
            <section className="panel step" aria-labelledby="found">
              <Circle tone="ink">2</Circle>
              <div className="body">
                <h2 id="found">
                  {found.missing.length
                    ? `Latch is missing ${count(found.missing.length, "event")}`
                    : "Latch is not missing anything here"}
                </h2>
                {found.asked.practice && (
                  <Status icon="alert" tone="amber">
                    Practice: these events are made up
                  </Status>
                )}
                <p>
                  {found.asked.practice ? "The practice list" : "Stripe"} has{" "}
                  {count(found.listed, "event")} in this time. Latch already has{" "}
                  {found.listed - found.missing.length}.
                </p>
                {found.missing.length > 0 && (
                  <>
                    <fieldset>
                      <legend className="sr-only">Which kinds to import</legend>
                      {types.map((type) => (
                        <label key={type} className="check">
                          <input
                            type="checkbox"
                            checked={!unticked.includes(type)}
                            onChange={(e) =>
                              setUnticked(
                                e.target.checked
                                  ? unticked.filter((t) => t !== type)
                                  : [...unticked, type],
                              )
                            }
                          />
                          <span>
                            {typeName(type)} (
                            {
                              found.missing.filter((m) => m.type === type)
                                .length
                            }
                            )
                          </span>
                        </label>
                      ))}
                    </fieldset>
                    {!found.asked.practice && (
                      <p className="muted">
                        Stripe lists every kind of event on your account,
                        including kinds your webhook may not ask for. Their data
                        is as Stripe’s API version at the time wrote it.
                      </p>
                    )}
                    <details>
                      <summary>
                        See the {chosen.length > 50 ? "newest 50" : "list"}
                      </summary>
                      <ul className="missing">
                        {chosen.slice(0, 50).map((m) => (
                          <li key={m.id}>
                            <b>{typeName(m.type)}</b>
                            <small>
                              {time(m.created)}, {m.id}
                            </small>
                          </li>
                        ))}
                      </ul>
                    </details>
                    {chosen.length > 0 && (
                      <div className="actions">
                        <ConfirmButton
                          label={`Import ${count(chosen.length, "event")}`}
                          confirmLabel="Import"
                          title={`Import ${count(chosen.length, "event")}?`}
                          className="button primary"
                          onConfirm={() => {
                            void run();
                          }}
                        >
                          <p>
                            Latch saves {chosen.length === 1 ? "it" : "them"}{" "}
                            and delivers {chosen.length === 1 ? "it" : "them"}{" "}
                            to{" "}
                            {found.asked.practice
                              ? "the practice apps only"
                              : "the apps that get Stripe events"}
                            .
                          </p>
                          <p>
                            Newer events may have arrived since. Your app should
                            check the order as it is now before changing it.
                          </p>
                        </ConfirmButton>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
