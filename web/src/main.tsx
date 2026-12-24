import {
  StrictMode,
  useCallback,
  useEffect,
  useState,
  type SubmitEvent,
} from "react";
import { createRoot } from "react-dom/client";
import { api, forgetKey, saveKey, savedKey, takeKeyFromLink } from "./api";
import { EventScreen } from "./EventScreen";
import { HomeScreen } from "./Home";
import { Link } from "./ui";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-700.css";
import "./styles.css";

takeKeyFromLink();

function SignIn({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    saveKey(key.trim());
    try {
      await api("/home");
      onDone();
    } catch (cause) {
      forgetKey();
      setError(cause instanceof Error ? cause.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="signin">
      <div className="panel">
        <h1>Latch</h1>
        <p>
          Latch saves the webhooks your services send, delivers them to your
          apps, and tells you when one is not getting through.
        </p>
        <form onSubmit={(e) => void submit(e)}>
          <label htmlFor="key" className="sr-only">
          Access key
        </label>
        <input
          id="key"
          type="password"
          autoComplete="current-password"
          placeholder="Access key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button className="button primary" disabled={busy || !key.trim()}>
          {busy ? "Checking…" : "Open"}
        </button>
      </form>
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
        <p className="muted">
          Reviewing this? The access key is in the submission message.
        </p>
      </div>
    </main>
  );
}

function App() {
  const [signedIn, setSignedIn] = useState(!!savedKey());
  const [url, setUrl] = useState(location.pathname + location.search);
  useEffect(() => {
    const update = () => setUrl(location.pathname + location.search);
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  // Move focus to the new page's heading, so keyboard and screen-reader users follow along.
  useEffect(() => {
    document
      .querySelector<HTMLElement>("h1[tabindex]")
      ?.focus({ preventScroll: true });
  }, [url]);

  const signOut = useCallback(() => {
    forgetKey();
    setSignedIn(false);
  }, []);

  if (!signedIn) return <SignIn onDone={() => setSignedIn(true)} />;
  const { pathname, searchParams } = new URL(url, location.origin);
  const eventId = pathname.match(/^\/events\/([^/]+)$/)?.[1];
  return (
    <div className="page">
      <header>
        <Link to="/" className="brand">
          Latch
        </Link>
        <a href="/recovery.html">Recovery guide</a>
        </header>
      <main>
        {eventId ? (
          <EventScreen id={eventId} onDenied={signOut} />
        ) : (
          <HomeScreen
            term={searchParams.get("customer") ?? ""}
            onDenied={signOut}
          />
        )}
      </main>
      <footer>
        <button className="note-link" onClick={signOut}>
          Sign out
        </button>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
