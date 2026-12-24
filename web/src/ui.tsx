/** Shared pieces: routing, loading, formatting and the replay confirmation. */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { ApiError, api } from "./api";

export function navigate(path: string) {
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
  scrollTo(0, 0);
}

export function Link({
  to,
  className,
  children,
}: {
  to: string;
  className?: string;
  children: ReactNode;
}) {
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} className={className} onClick={go}>
      {children}
    </a>
  );
}

/** Loads a resource, and reloads it while the page is visible. Old data stays up if a refresh fails. */
export function useResource<T>(
  path: string,
  everyMs?: number,
  onDenied?: () => void,
) {
  const [state, setState] = useState<{
    path: string;
    data?: T;
    error?: ApiError;
  }>({ path });
  const load = useCallback(async () => {
    try {
      const data = await api<T>(path);
      setState({ path, data });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.status === 401) onDenied?.();
      setState((old) => ({
        path,
        data: old.path === path ? old.data : undefined,
        error,
      }));
    }
  }, [path, onDenied]);

  useEffect(() => {
    void load();
    if (!everyMs) return;
    const timer = setInterval(
      () => document.visibilityState === "visible" && void load(),
      everyMs,
    );
    return () => clearInterval(timer);
  }, [load, everyMs]);

  const current = state.path === path ? state : { path };
  return { data: current.data, error: current.error, reload: () => void load() };
}

export function Loading({ label }: { label: string }) {
  return (
    <div className="loading" role="status">
      <span className="sr-only">{label}</span>
      <i />
      <i />
      <i />
    </div>
  );
}

export function Failed({
  error,
  retry,
  stale,
}: {
  error: ApiError;
  retry: () => void;
  stale?: boolean;
}) {
  return (
    <div className="failed" role="alert">
      <p>
        {stale ? `This may be out of date. ${error.message}` : error.message}
      </p>
      <button className="button" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export function time(at: number) {
  const date = new Date(at);
  const clock = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return sameDay(date, new Date())
    ? clock
    : `${date.toLocaleDateString("en-GB", { weekday: "short" })} ${clock}`;
}

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/**
 * Confirms a replay. The idempotency key is made when the dialog opens, so pressing
 * the button twice, or retrying after a dropped connection, sends once.
 */
export function ReplayButton({
  label,
  title,
  path,
  className,
  onDone,
}: {
  label: string;
  title: string;
  path: string;
  className: string;
  onDone: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const open = () => {
    setKey(crypto.randomUUID());
    setError("");
    dialog.current?.showModal();
  };
  const confirm = async () => {
    setBusy(true);
    try {
      await api(path, { idempotencyKey: key });
      dialog.current?.close();
      onDone();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The replay did not start.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className={className} onClick={open}>
        {label}
      </button>
      <dialog ref={dialog} aria-label={title}>
        <h2>{title}</h2>
        <p>The history so far is kept.</p>
        <p>
          Newer events may have arrived since. Your app should check the order as it
          is now before changing it.
        </p>
        {error && (
          <p className="red" role="alert">
            {error}
          </p>
        )}
        <div className="choices">
          <button className="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="button primary" disabled={busy} onClick={() => void confirm()}>
            {busy ? "Sending…" : label}
          </button>
        </div>
      </dialog>
    </>
  );
}
