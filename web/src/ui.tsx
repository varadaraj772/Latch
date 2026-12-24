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
import { Circle } from "./words";

export function navigate(
  path: string,
  /** `replace` for changing filters: Back then leaves the screen, not the filter. */
  { replace = false, state }: { replace?: boolean; state?: object } = {},
) {
  if (replace) history.replaceState(state, "", path);
  else history.pushState(state, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
  if (!replace) scrollTo(0, 0);
}

export function Link({
  to,
  className,
  children,
  current,
  label,
}: {
  to: string;
  className?: string;
  children: ReactNode;
  current?: boolean;
  label?: string;
}) {
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a
      href={to}
      className={className}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      onClick={go}
    >
      {children}
    </a>
  );
}

/** In the same place on every screen below home: under the header, above the heading. */
export const BackHome = () => (
  <p className="back">
    <Link to="/">Back to home</Link>
  </p>
);

/** Loads a resource, and reloads it while the page is visible. Old data stays up if a refresh fails. */
export function useResource<T>(
  path: string,
  everyMs?: number,
  onDenied?: () => void,
  /** Paths of one group are pages of one thing: the last page stays up while the next loads. */
  group?: string,
) {
  const [state, setState] = useState<{
    path: string;
    group?: string;
    data?: T;
    error?: ApiError;
  }>({ path });
  const load = useCallback(async () => {
    try {
      const data = await api<T>(path);
      setState({ path, group, data });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.status === 401) onDenied?.();
      setState((old) => ({
        path,
        group,
        data: old.path === path ? old.data : undefined,
        error,
      }));
    }
  }, [path, onDenied, group]);

  useEffect(() => {
    void load();
    if (!everyMs) return;
    const timer = setInterval(
      () => document.visibilityState === "visible" && void load(),
      everyMs,
    );
    return () => clearInterval(timer);
  }, [load, everyMs]);

  const loading = state.path !== path;
  const kept = group !== undefined && state.group === group;
  return {
    data: !loading || kept ? state.data : undefined,
    error: loading ? undefined : state.error,
    loading,
    reload: () => void load(),
  };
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
      <Circle icon="alert" tone="amber" />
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
 * Two buttons under a list shown ten at a time. One that cannot be used is marked, not
 * disabled, so that keyboard focus is not thrown off it at either end of the list.
 */
export function Pager({
  shown,
  words: [back, on],
  onBack,
  onOn,
}: {
  shown: string;
  words: [string, string];
  onBack?: () => void;
  onOn?: () => void;
}) {
  return (
    <div className="pager">
      <p role="status">{shown}</p>
      <div>
        <button className="button" aria-disabled={!onBack} onClick={onBack}>
          {back}
        </button>
        <button className="button" aria-disabled={!onOn} onClick={onOn}>
          {on}
        </button>
      </div>
    </div>
  );
}

/**
 * A button that asks before acting. Focus starts on Cancel, Escape closes, and
 * the browser returns focus to the button.
 */
export function ConfirmButton({
  label,
  title,
  confirmLabel = label,
  busyLabel = confirmLabel,
  className,
  onOpen,
  onConfirm,
  danger,
  children,
  ariaLabel,
}: {
  /** When the visible words alone do not say what it acts on. */
  ariaLabel?: string;
  label: string;
  title: string;
  confirmLabel?: string;
  busyLabel?: string;
  className: string;
  onOpen?: () => void;
  onConfirm: () => Promise<void> | void;
  /** The confirm button is red: for actions that take something away. */
  danger?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const open = () => {
    onOpen?.();
    setError("");
    dialog.current?.showModal();
  };
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      dialog.current?.close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className={className} onClick={open} aria-label={ariaLabel}>
        {label}
      </button>
      <dialog ref={dialog} aria-label={title}>
        <h2>{title}</h2>
        {children}
        {error && (
          <p className="red" role="alert">
            {error}
          </p>
        )}
        <div className="choices">
          <button className="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            className={`button ${danger ? "danger" : "primary"}`}
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </dialog>
    </>
  );
}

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
  const [key, setKey] = useState("");
  return (
    <ConfirmButton
      label={label}
      title={title}
      busyLabel="Sending…"
      className={className}
      onOpen={() => setKey(crypto.randomUUID())}
      onConfirm={async () => {
        await api(path, { idempotencyKey: key });
        onDone();
      }}
    >
      <p>The history so far is kept.</p>
      <p>
        It carries the same webhook-id as before, so an app that already handled
        it can tell.
      </p>
      <p>
        Newer events may have arrived since. Your app should check the order as
        it is now before changing it.
      </p>
    </ConfirmButton>
  );
}
