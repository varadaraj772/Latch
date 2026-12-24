import { StrictMode, useCallback, useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { api, forgetKey, saveKey, savedKey, takeKeyFromLink } from "./api";
import { EventScreen } from "./EventScreen";
import { HomeScreen } from "./Home";
import { Link } from "./ui";
import "./styles.css";

takeKeyFromLink();

function SignIn({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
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
    <main>
      <h1>Latch</h1>
      <p className="lede">Enter the access key to see events and incidents.</p>
      <form className="lookup" onSubmit={submit}>
        <label htmlFor="key" className="sr-only">Access key</label>
        <input id="key" type="password" autoComplete="current-password" placeholder="Access key" value={key} onChange={(e) => setKey(e.target.value)} />
        <button className="primary" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Open"}</button>
      </form>
      {error && <p className="bad" role="alert">{error}</p>}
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
    document.querySelector<HTMLElement>("h1[tabindex]")?.focus({ preventScroll: true });
  }, [url]);

  const signOut = useCallback(() => {
    forgetKey();
    setSignedIn(false);
  }, []);

  if (!signedIn) return <SignIn onDone={() => setSignedIn(true)} />;
  const { pathname, searchParams } = new URL(url, location.origin);
  const eventId = pathname.match(/^\/events\/([^/]+)$/)?.[1];
  return (
    <>
      <header>
        <Link to="/" className="brand">Latch</Link>
        <a href="/recovery.html">Recovery guide</a>
        <button className="link" onClick={signOut}>Sign out</button>
      </header>
      <main>
        {eventId ? <EventScreen id={eventId} onDenied={signOut} />
          : <HomeScreen term={searchParams.get("customer") ?? ""} onDenied={signOut} />}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
