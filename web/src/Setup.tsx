/** The apps Latch sends to and the services that send to it, and adding more of each. */
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { api, type Created, type Setup } from "./api";
import { ConfirmButton, Failed, Loading, count, useResource } from "./ui";
import { Circle, sourceName } from "./words";

const listed = (names: string | null) =>
  names?.split(",").map(sourceName).join(", ");

function Copy({
  value,
  what,
  bare,
}: {
  value: string;
  what: string;
  /** The button alone. */
  bare?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="copy">
      {!bare && <code>{value}</code>}
      <button
        type="button"
        className="button"
        onClick={() =>
          void navigator.clipboard.writeText(value).then(() => setCopied(true))
        }
      >
        {copied ? "Copied" : `Copy ${what}`}
      </button>
    </span>
  );
}

/** Shown straight after adding. Leaving the page loses the secret, on purpose. */
function Added({ created, onDone }: { created: Created; onDone: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="panel once" aria-labelledby="added">
      <h2 id="added" ref={heading} tabIndex={-1}>
        {created.name} was added
      </h2>
      {created.ingest_url && (
        <>
          <p>Give the service this address to send to:</p>
          <Copy value={created.ingest_url} what="address" />
        </>
      )}
      {created.secret ? (
        <>
          <p>
            <b>Copy the signing secret now. Latch will not show it again.</b>
          </p>
          <Copy value={created.secret} what="secret" />
          <p className="muted">
            {created.ingest_url ? (
              "The service signs each request body with it, using HMAC-SHA256."
            ) : (
              <>
                Your app can check that a request came from Latch:{" "}
                <code>webhook-signature</code> is <code>v1,</code> then the
                base64 HMAC-SHA256 of{" "}
                <code>webhook-id.webhook-timestamp.body</code> with this secret.
              </>
            )}
          </p>
        </>
      ) : (
        <p>It uses the secret you entered. Latch will not show it.</p>
      )}
      <button className="button primary" onClick={onDone}>
        I have copied what I need
      </button>
    </section>
  );
}

/** A folded form that reports the server's plain message when it is refused. */
function AddForm({
  label,
  path,
  fields,
  onAdded,
  children,
}: {
  label: string;
  path: string;
  fields: (form: FormData) => object;
  onAdded: (created: Created) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError("");
    try {
      onAdded(await api<Created>(path, fields(new FormData(form))));
      form.reset();
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "It was not added.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="button primary add-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {label}
      </button>
      <form className="add" hidden={!open} onSubmit={(e) => void submit(e)}>
        {children}
        {error && (
          <p className="red" role="alert">
            {error}
          </p>
        )}
        <button className="button primary" disabled={busy}>
          {busy ? "Adding…" : label}
        </button>
      </form>
    </>
  );
}

function Field({
  label,
  hint,
  name,
  ...input
}: {
  label: string;
  hint?: string;
  name: string;
  placeholder?: string;
  type?: string;
  required?: boolean;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        name={name}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        {...input}
      />
      {hint && <small>{hint}</small>}
    </label>
  );
}

function Choices({
  legend,
  name,
  options,
}: {
  legend: string;
  name: string;
  options: { id: string; name: string }[];
}) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.id} className="check">
          <input type="checkbox" name={name} value={o.id} />{" "}
          {sourceName(o.name)}
        </label>
      ))}
    </fieldset>
  );
}

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

function PauseButton({
  app,
  onDone,
}: {
  app: Setup["apps"][number];
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/destinations/${app.id}/paused`, { paused: !app.paused });
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        className="button"
        disabled={busy}
        onClick={() => void set()}
        aria-label={`${app.paused ? "Resume" : "Pause"} ${app.name}`}
      >
        {app.paused ? "Resume" : "Pause"}
      </button>
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

type App = Setup["apps"][number];
type Source = Setup["sources"][number];

const and = new Intl.ListFormat("en-GB", { type: "conjunction" });

function RemoveApp({
  app,
  data,
  onDone,
  reload,
}: {
  app: App;
  data: Setup;
  onDone: () => void;
  reload: () => void;
}) {
  // Sources that send to this app alone would be left with nowhere to go.
  const orphaned = data.sources
    .filter((s) => s.apps === app.name)
    .map((s) => sourceName(s.name));
  return (
    <ConfirmButton
      label="Remove"
      title={`Remove ${app.name}?`}
      confirmLabel="Remove app"
      busyLabel="Removing…"
      className="button quiet-danger"
      danger
      ariaLabel={`Remove ${app.name}`}
      onOpen={reload}
      onConfirm={async () => {
        await api(`/setup/apps/${app.id}/remove`, {});
        onDone();
      }}
    >
      <p>Latch stops delivering to it, and you cannot undo this.</p>
      <p>
        {app.waiting ? (
          <>
            <b>
              {count(app.waiting, "event is", "events are")} waiting and will
              not be delivered.
            </b>{" "}
            {app.waiting === 1 ? "It stays" : "They stay"} in the history,
            marked “Failed. The app was removed”.
          </>
        ) : (
          "Nothing is waiting for it."
        )}
      </p>
      <p>
        {app.history
          ? `Its history of ${count(app.history, "delivery", "deliveries")} is kept.`
          : "It has no delivery history yet."}
      </p>
      {orphaned.length > 0 && (
        <p>
          <b>
            Events from {and.format(orphaned)} will then be saved but sent
            nowhere.
          </b>
        </p>
      )}
    </ConfirmButton>
  );
}

function RemoveSource({
  source,
  onDone,
  reload,
}: {
  source: Source;
  onDone: () => void;
  reload: () => void;
}) {
  const name = sourceName(source.name);
  return (
    <ConfirmButton
      label="Remove"
      title={`Remove ${name}?`}
      confirmLabel="Remove source"
      busyLabel="Removing…"
      className="button quiet-danger"
      danger
      ariaLabel={`Remove ${name}`}
      onOpen={reload}
      onConfirm={async () => {
        await api(`/setup/sources/${source.id}/remove`, {});
        onDone();
      }}
    >
      <p>
        <b>
          Latch turns away anything it sends from now on, and does not save it.
        </b>{" "}
        You cannot undo this.
      </p>
      <p>
        {source.events
          ? `Its ${count(source.events, "saved event")} and ${source.events === 1 ? "its" : "their"} history are kept.`
          : "No events have arrived from it."}
      </p>
      {source.waiting > 0 && (
        <p>
          {count(source.waiting, "delivery", "deliveries")} still waiting will
          still be delivered.
        </p>
      )}
    </ConfirmButton>
  );
}

export function SetupScreen({ onDenied }: { onDenied: () => void }) {
  const { data, error, reload } = useResource<Setup>(
    "/setup",
    undefined,
    onDenied,
  );
  const [created, setCreated] = useState<Created>();
  const [removed, setRemoved] = useState("");
  const gone = (name: string) => () => {
    setRemoved(`${name} was removed.`);
    reload();
  };
  const added = (next: Created) => {
    setCreated(next);
    reload();
  };
  return (
    <>
      <div className="headline">
        <h1 tabIndex={-1}>Apps and sources</h1>
      </div>
      {error && <Failed error={error} retry={reload} stale={!!data} />}
      {!data && !error && <Loading label="Loading your apps and sources" />}
      <p className="removed" role="status">
        {removed}
      </p>
      {created && (
        <Added
          key={created.name}
          created={created}
          onDone={() => setCreated(undefined)}
        />
      )}
      {data && (
        <div className="two">
          <section className="panel card-list" aria-labelledby="apps">
            <h2 id="apps">Apps</h2>
            <AddForm
              label="Add app"
              path="/setup/apps"
              onAdded={added}
              fields={(f) => ({
                name: text(f, "name"),
                url: text(f, "url"),
                sourceIds: f.getAll("sourceIds"),
              })}
            >
              <Field
                label="Name"
                name="name"
                placeholder="Analytics app"
                required
              />
              <Field
                label="Address Latch sends to"
                name="url"
                type="url"
                placeholder="https://example.com/webhooks"
                required
              />
              <Choices
                legend="It gets events from"
                name="sourceIds"
                options={data.sources}
              />
              <p className="muted">
                Sample events from Try it are never delivered to your apps.
              </p>
            </AddForm>
            <p className="muted">Where Latch sends events.</p>
            <ul className="rows">
              {data.apps.map((app) => (
                <li key={app.id}>
                  <Circle
                    icon={app.paused ? "pause" : "check"}
                    tone={app.paused ? "amber" : "green"}
                  />
                  <span className="what">
                    <b>{app.name}</b>
                    <small>{app.url ?? "Practice app run by Latch"}</small>
                    <small>
                      {app.sources
                        ? `Gets events from ${listed(app.sources)}`
                        : "Gets no events"}
                    </small>
                    {!!app.paused && <small className="amber">Paused</small>}
                    {app.kind !== "http" && <small>Can’t be removed</small>}
                  </span>
                  <div className="row-actions">
                    <PauseButton app={app} onDone={reload} />
                    {app.kind === "http" && (
                      <RemoveApp
                        app={app}
                        data={data}
                        reload={reload}
                        onDone={gone(app.name)}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <section className="panel card-list" aria-labelledby="sources">
            <h2 id="sources">Sources</h2>
            <AddForm
              label="Add source"
              path="/setup/sources"
              onAdded={added}
              fields={(f) => ({
                name: text(f, "name"),
                signatureHeader: text(f, "signatureHeader"),
                encoding: text(f, "encoding"),
                eventIdHeader: text(f, "eventIdHeader"),
                typeHeader: text(f, "typeHeader"),
                secret: text(f, "secret"),
                appIds: f.getAll("appIds"),
              })}
            >
              <p className="muted">
                For a service other than Stripe, Shopify or GitHub that signs
                each request body with HMAC-SHA256. Its documentation names the
                headers.
              </p>
              <Field label="Name" name="name" placeholder="Courier" required />
              <Field
                label="Header that carries the signature"
                name="signatureHeader"
                placeholder="X-Signature"
                required
              />
              <label className="field">
                <span>The signature is written in</span>
                <select name="encoding">
                  <option value="hex">hex (0-9 and a-f)</option>
                  <option value="base64">base64</option>
                </select>
              </label>
              <Field
                label="Header with the event’s ID (optional)"
                name="eventIdHeader"
                hint="Without it, an event sent twice is saved twice."
              />
              <Field
                label="Header with the event’s type (optional)"
                name="typeHeader"
              />
              <Field
                label="Signing secret (optional)"
                name="secret"
                type="password"
                hint="Paste the service’s secret, or leave empty and Latch makes one."
              />
              <Choices
                legend="Send its events to"
                name="appIds"
                options={data.apps}
              />
            </AddForm>
            <p className="muted">Services that send events to Latch.</p>
            <ul className="rows">
              {data.sources.map((source) => (
                <li key={source.id}>
                  <Circle icon="arrived" tone="grey" />
                  <span className="what">
                    <b>{sourceName(source.name)}</b>
                    {source.apps ? (
                      <small>Goes to {listed(source.apps)}</small>
                    ) : (
                      <small className="amber">
                        Goes nowhere: its events are saved, not delivered
                      </small>
                    )}
                    {source.provider !== "generic" && (
                      <small>Can’t be removed</small>
                    )}
                    <details>
                      <summary>Show address</summary>
                      <code>{source.ingest_url}</code>
                    </details>
                  </span>
                  <div className="row-actions">
                    <Copy value={source.ingest_url} what="address" bare />
                    {source.provider === "generic" && (
                      <RemoveSource
                        source={source}
                        reload={reload}
                        onDone={gone(sourceName(source.name))}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </>
  );
}
