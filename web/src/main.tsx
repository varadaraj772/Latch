import {
  StrictMode,
  useCallback,
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
} from "react";
import { createRoot } from "react-dom/client";
import { api, forgetKey, saveKey, savedKey, takeKeyFromLink } from "./api";
import { EventScreen } from "./EventScreen";
import { EventsScreen } from "./Events";
import { HomeScreen, Lookup } from "./Home";
import { RecoveryScreen } from "./Recovery";
import { SetupScreen } from "./Setup";
import { StripeCheckScreen } from "./StripeCheck";
import { TryScreen } from "./Try";
import { ConfirmButton, Link } from "./ui";
import { Circle, Icon, type IconName } from "./words";
import "@fontsource/nunito-sans/latin-400.css";
import "@fontsource/nunito-sans/latin-600.css";
import "@fontsource/nunito-sans/latin-700.css";
import "@fontsource/nunito-sans/latin-800.css";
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
        <h1 className="brand">
          <Circle icon="lock" tone="ink" />
          Latch
        </h1>
        <p>
          Saves the webhooks your services send, delivers them to your apps, and
          tells you when one is not getting through.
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

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: "/events", label: "Events", icon: "list" },
  { to: "/try", label: "Try it", icon: "play" },
  { to: "/setup", label: "Setup", icon: "sliders" },
  { to: "/recovery", label: "Recovery guide", icon: "undo" },
];

/**
 * The same on every screen but sign-in. Lookup and Sign out only for someone signed in.
 * On a narrow screen everything but the logo folds into Menu.
 */
function Header({
  current,
  url,
  term,
  onSignOut,
}: {
  current: string;
  url: string;
  term: string;
  onSignOut?: () => void;
}) {
  // Remembering where it was opened closes it by itself on the next screen.
  const [openAt, setOpenAt] = useState<string>();
  const open = openAt === url;
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <header
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        setOpenAt(undefined);
        toggle.current?.focus();
      }}
    >
      <Link to="/" className="brand" label="Latch home">
        <Circle icon="lock" tone="ink" />
        Latch
      </Link>
      <button
        ref={toggle}
        className="button menu-button"
        aria-expanded={open}
        aria-controls="menu"
        onClick={() => setOpenAt(open ? undefined : url)}
      >
        Menu
      </button>
      <div id="menu" className={open ? "menu open" : "menu"}>
        <nav
          aria-label="Main"
          onClick={(e) => {
            if ((e.target as Element).closest("a")) setOpenAt(undefined);
          }}
        >
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} current={current === n.to}>
              <Icon name={n.icon} />
              {n.label}
            </Link>
          ))}
        </nav>
        {onSignOut && (
          <>
            <Lookup key={term} term={term} />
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
          </>
        )}
      </div>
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
  const term = searchParams.get("customer") ?? "";
  // Which item of the nav the screen belongs under; home has none.
  const section =
    guide || pathname === "/stripe-check"
      ? "/recovery"
      : eventId
        ? "/events"
        : pathname;
  const home = section === "/" || pathname.startsWith("/incidents/");
  return (
    <div className={home ? "page home" : "page"}>
      <Header
        current={section}
        url={url}
        term={term}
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
          <HomeScreen term={term} onDenied={signOut} />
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
