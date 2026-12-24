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
import { EventsScreen } from "./Events";
import { HomeScreen } from "./Home";
import { RecoveryScreen } from "./Recovery";
import { SetupScreen } from "./Setup";
import { StripeCheckScreen } from "./StripeCheck";
import { TryScreen } from "./Try";
import { ConfirmButton, Link } from "./ui";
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

/** The same on every screen but sign-in. Sign out only for someone who is signed in. */
function Header({
  current,
  onSignOut,
}: {
  current: string;
  onSignOut?: () => void;
}) {
  return (
    <header>
      <Link to="/" className="brand">
        Latch
      </Link>
      <nav aria-label="Main">
        <Link to="/events" current={current === "/events"}>
          Events
        </Link>
        <Link to="/try" current={current === "/try"}>
          Try it
        </Link>
        <Link to="/setup" current={current === "/setup"}>
          Setup
        </Link>
        <Link to="/recovery" current={current === "/recovery"}>
          Recovery guide
        </Link>
      </nav>
      {onSignOut && (
        <span className="signout">
          <ConfirmButton
            label="Sign out"
            title="Sign out?"
            className="button"
            danger
            onConfirm={onSignOut}
          >
            <p>You’ll need the access key to get back in.</p>
          </ConfirmButton>
        </span>
      )}
    </header>
  );
}

/** "/recovery.html" is where the guide used to live; old links keep working. */
const isGuide = (pathname: string) =>
  pathname === "/recovery" || pathname === "/recovery.html";

function App() {
  const [signedIn, setSignedIn] = useState(!!savedKey());
  const [url, setUrl] = useState(location.pathname + location.search);
  useEffect(() => {
    const update = () => setUrl(location.pathname + location.search);
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  // Move focus to the new page's heading, so keyboard and screen-reader users follow along.
  // Changing only the part after # (the guide's provider) leaves focus where it is.
  // Changing a filter on the events list is the same page: focus stays on the filter.
  const page = url.startsWith("/events?") ? "/events" : url;
  useEffect(() => {
    document
      .querySelector<HTMLElement>("h1[tabindex]")
      ?.focus({ preventScroll: true });
  }, [page]);

  const signOut = useCallback(() => {
    forgetKey();
    setSignedIn(false);
  }, []);

  const { pathname, searchParams } = new URL(url, location.origin);
  // The guide is readable without the key: it may be needed when nothing else works.
  const guide = isGuide(pathname);
  if (!signedIn && !guide) return <SignIn onDone={() => setSignedIn(true)} />;
  const eventId = pathname.match(/^\/events\/([^/]+)$/)?.[1];
  return (
    <div className="page">
      <Header
        current={guide ? "/recovery" : pathname}
        onSignOut={signedIn ? signOut : undefined}
      />
      <main>
        {guide ? (
          <RecoveryScreen />
        ) : pathname === "/try" ? (
          <TryScreen onDenied={signOut} />
        ) : pathname === "/stripe-check" ? (
          <StripeCheckScreen onDenied={signOut} />
        ) : pathname === "/setup" ? (
          <SetupScreen onDenied={signOut} />
        ) : pathname === "/events" ? (
          <EventsScreen
            search={new URL(url, location.origin).search}
            onDenied={signOut}
          />
        ) : eventId ? (
          <EventScreen id={eventId} onDenied={signOut} />
        ) : (
          <HomeScreen
            term={searchParams.get("customer") ?? ""}
            onDenied={signOut}
          />
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
