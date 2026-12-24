/** Send made-up events, break the practice apps, and see what Latch does about it. */
import { useState } from "react";
import { ApiError, api, type Practice, type SampleSent } from "./api";
import { Failed, Link, Loading, count, time, useResource } from "./ui";
import { Circle, Status, sourceName } from "./words";

type App = Practice["apps"][number];
const PROVIDERS = ["stripe", "shopify", "github"] as const;
const AT_ONCE = 5;

interface Run {
  total: number;
  accepted: number;
  failed: number;
  seconds?: number;
  problem?: string;
  /** The day's sample events ran out part way. */
  limited?: boolean;
  only?: SampleSent;
}

const what: Record<string, string> = {
  stripe: "Stripe payment",
  shopify: "Shopify order",
  github: "GitHub push",
};

function Send({
  samples,
  onSent,
}: {
  samples?: Practice["samples"];
  onSent: () => void;
}) {
  const [run, setRun] = useState<Run>();
  const busy = !!run && run.seconds === undefined;

  const send = async (total: number) => {
    const started = Date.now();
    const state: Run = { total, accepted: 0, failed: 0 };
    setRun({ ...state });
    let next = 0;
    const worker = async () => {
      while (next < total) {
        // One event goes from a sender picked at random; many are shared out evenly.
        const n =
          total === 1 ? Math.floor(Math.random() * PROVIDERS.length) : next;
        next++;
        try {
          const sent = await api<SampleSent>("/playground/events", {
            provider: PROVIDERS[n % PROVIDERS.length]!,
          });
          state.accepted++;
          if (total === 1) state.only = sent;
        } catch (cause) {
          state.failed++;
          state.problem =
            cause instanceof Error ? cause.message : "It was not saved.";
          if (cause instanceof ApiError && cause.status === 429) {
            state.limited = true;
            next = total;
          }
        }
        setRun({ ...state });
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, total) }, worker));
    setRun({ ...state, seconds: (Date.now() - started) / 1000 });
    onSent();
  };

  const none = samples?.left === 0;

  return (
    <section className="panel step" aria-labelledby="send">
      <Circle tone="ink">2</Circle>
      <div className="body">
        <h2 id="send">Send events</h2>
        <p>Made-up payments, orders and code pushes, signed like real ones.</p>
        <div className="actions send">
          <button
            className="button primary"
            disabled={busy || none}
            onClick={() => void send(1)}
          >
            Send 1 event
          </button>
          <button
            className="button primary"
            disabled={busy || none}
            onClick={() => void send(100)}
          >
            Send 100 events
          </button>
        </div>
        <p className="result" role="status">
          {!run ? (
            none && (
              <Status icon="alert" tone="amber">
                Today’s {samples.cap} sample events are used up. You can send
                more after {time(samples.resets_at)}. Real webhooks are not
                affected.
              </Status>
            )
          ) : run.only ? (
            <>
              <Status icon="check" tone="green">
                Latch saved a {what[run.only.provider]} about {run.only.about}.
              </Status>{" "}
              <Link to={`/events/${run.only.id}`}>See what happened to it</Link>
            </>
          ) : busy ? (
            <Status icon="clock" tone="grey">
              Sending: Latch has saved {run.accepted} of {run.total}
            </Status>
          ) : run.limited ? (
            <Status icon="alert" tone="amber">
              Latch saved {run.accepted} of {run.total}. {run.problem}
            </Status>
          ) : run.failed ? (
            <Status icon="alert" tone="amber">
              Latch saved {run.accepted} of {run.total}.{" "}
              {count(run.failed, "was", "were")} not saved: {run.problem}
            </Status>
          ) : (
            <Status icon="check" tone="green">
              Saved all {run.accepted} in {run.seconds!.toFixed(1)} seconds.
            </Status>
          )}
        </p>
      </div>
    </section>
  );
}

const MODES = [
  { mode: "ok", label: "Works" },
  { mode: "fail", label: "Fails" },
  { mode: "slow", label: "Slow" },
] as const;

/** What to expect next, in a sentence. */
function note(app: App) {
  if (app.paused) return "Latch is keeping its events until you resume.";
  if (app.mode === "fail") {
    const after = app.clock === "fast" ? "1 minute" : "15 minutes";
    if (app.failing_since)
      return `It is failing. Home shows the problem after ${after}.`;
    return `Send an event to see it fail. Home shows the problem after ${after}.`;
  }
  if (app.mode === "slow" || app.mode === "hang")
    return "It takes 4 seconds to answer. The other apps do not wait for it.";
  if (app.failing_since && app.waiting)
    return "It works again. Latch is delivering what was waiting.";
  return "It answers straight away.";
}

function AppCard({ app, onChange }: { app: App; onChange: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const change = async (path: string, body: object) => {
    setBusy(true);
    setError("");
    try {
      await api(path, body);
      onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };
  const gets = app.gets?.split(",").map(sourceName).join(", ");

  return (
    <li className="well">
      <h3>{app.name}</h3>
      <p className="muted">
        {gets ? `Gets events from ${gets}` : "Gets no events"}
      </p>
      <fieldset disabled={busy}>
        <legend className="sr-only">What {app.name} does with an event</legend>
        <div className="segments">
          {MODES.map(({ mode, label }) => (
            <button
              key={mode}
              className="segment"
              aria-pressed={app.mode === mode}
              onClick={() =>
                void change(`/destinations/${app.id}/behaviour`, { mode })
              }
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      {app.paused ? (
        <>
          <Status icon="pause" tone="amber">
            Paused
          </Status>
          <button
            className="button block"
            disabled={busy}
            onClick={() =>
              void change(`/destinations/${app.id}/paused`, { paused: false })
            }
          >
            Resume sending
          </button>
        </>
      ) : null}
      <p>{note(app)}</p>
      <dl>
        <div>
          <dt>Delivered</dt>
          <dd>{app.received}</dd>
        </div>
        <div className={app.waiting ? "amber" : ""}>
          <dt>Waiting</dt>
          <dd>{app.waiting}</dd>
        </div>
        <div className={app.not_sent ? "red" : ""}>
          <dt>Failed</dt>
          <dd>{app.not_sent}</dd>
        </div>
      </dl>
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

export function TryScreen({ onDenied }: { onDenied: () => void }) {
  const { data, error, reload } = useResource<Practice>(
    "/playground",
    3_000,
    onDenied,
  );
  return (
    <>
      <div className="headline">
        <h1 tabIndex={-1}>Try it</h1>
        <p>
          Send made-up events and break the practice apps. No server needed.
        </p>
      </div>
      <section className="panel step" aria-labelledby="break">
        <Circle tone="ink">1</Circle>
        <div className="body">
          <h2 id="break">Choose how each practice app behaves</h2>
          {error && <Failed error={error} retry={reload} stale={!!data} />}
          {!data && !error && <Loading label="Loading the practice apps" />}
          {data && (
            <ul className="practice-apps">
              {data.apps.map((app) => (
                <AppCard key={app.id} app={app} onChange={reload} />
              ))}
            </ul>
          )}
          <p className="muted">Counts are for the last hour.</p>
        </div>
      </section>
      <Send samples={data?.samples} onSent={reload} />
      <section className="panel step" aria-labelledby="look">
        <Circle tone="ink">3</Circle>
        <div className="body">
          <h2 id="look">See what Latch tells you</h2>
          <p>Home names the failing app, who is affected and what to do.</p>
          <p>
            Set the failing app back to “Works” to watch the waiting events
            deliver.
          </p>
          <p className="muted">
            A practice app you break here runs on a short clock: Latch reports
            the problem after 1 minute (15 for a real app) and gives up after 5
            minutes (24 hours). Once it works again, Latch tries at once. For a
            real app it notices within 5 minutes.
          </p>
          <p>
            <Link className="button" to="/">
              Go to home
            </Link>
          </p>
        </div>
      </section>
    </>
  );
}
