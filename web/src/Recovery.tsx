/**
 * How to get back what never reached Latch. Laptop: a provider list beside that
 * provider's steps. Phone: one collapsible section each. #stripe opens Stripe.
 */
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link } from "./ui";
import { Circle } from "./words";

interface Provider {
  id: string;
  name: string;
  steps: ReactNode[];
  docs?: { href: string; label: string };
}

const PROVIDERS: Provider[] = [
  {
    id: "stripe",
    name: "Stripe",
    steps: [
      <>
        <Link to="/stripe-check">Let Latch check Stripe for you</Link>. It lists
        what is missing and imports it.
      </>,
      <>
        Or find them yourself: list events with{" "}
        <code>delivery_success=false</code> for the hours you missed. Stripe
        keeps them for 30 days.
      </>,
      <>
        Send each one again:{" "}
        <code>
          stripe events resend &lt;event_id&gt;
          --webhook-endpoint=&lt;endpoint_id&gt;
        </code>
        , or press Resend in the Stripe Dashboard (15 days).
      </>,
      "Sending one twice is safe: Latch recognises it.",
    ],
    docs: {
      href: "https://docs.stripe.com/webhooks/process-undelivered-events",
      label: "Stripe’s instructions",
    },
  },
  {
    id: "shopify",
    name: "Shopify",
    steps: [
      "Open the delivery logs in the Shopify Dev Dashboard to see what failed. They go back 7 days.",
      "If Shopify removed your webhook subscription, add it again.",
      <>
        Shopify’s documentation offers no way to send a webhook again. Fetch the
        orders changed in that time, using <code>updated_at</code>. This data
        does not pass through Latch.
      </>,
    ],
    docs: {
      href: "https://shopify.dev/docs/apps/build/webhooks/troubleshoot",
      label: "Shopify’s instructions",
    },
  },
  {
    id: "github",
    name: "GitHub",
    steps: [
      "In the repository, open Settings, then Webhooks, then Recent deliveries. GitHub keeps 3 days and does not retry by itself.",
      "Choose each failed delivery and press Redeliver.",
      "Sending one twice is safe: Latch recognises it.",
    ],
    docs: {
      href: "https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks",
      label: "GitHub’s instructions",
    },
  },
  {
    id: "refused",
    name: "Requests Latch turned away",
    steps: [
      "Wrong signature: the secret in Latch differs from the one the sender uses. Make them match.",
      "Larger than 512 KB: Latch cannot accept it. Fetch the data from the sender instead.",
      "Then use the steps above for that sender.",
    ],
  },
];

const PHONE = "(max-width: 820px)";
function usePhone() {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(PHONE);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(PHONE).matches,
  );
}

/** The provider named after the #, if any. */
function useLinked() {
  const read = () => PROVIDERS.find((p) => `#${p.id}` === location.hash)?.id;
  const [linked, setLinked] = useState(read);
  useEffect(() => {
    const update = () => setLinked(read());
    addEventListener("hashchange", update);
    addEventListener("popstate", update);
    return () => {
      removeEventListener("hashchange", update);
      removeEventListener("popstate", update);
    };
  }, []);
  return linked;
}

function Steps({ provider }: { provider: Provider }) {
  return (
    <>
      <ol>
        {provider.steps.map((step, i) => (
          <li key={i}>
            <Circle tone="ink">{i + 1}</Circle>
            <div>{step}</div>
          </li>
        ))}
      </ol>
      {provider.docs && (
        <p>
          <a href={provider.docs.href}>{provider.docs.label}</a>
        </p>
      )}
    </>
  );
}

export function RecoveryScreen() {
  const phone = usePhone();
  const linked = useLinked();
  useEffect(() => {
    if (phone && linked) document.getElementById(linked)?.scrollIntoView();
  }, [phone, linked]);
  const selected = PROVIDERS.find((p) => p.id === linked) ?? PROVIDERS[0]!;

  return (
    <div className="guide">
      <div className="headline">
        <h1 tabIndex={-1}>Get missed events back</h1>
        <p>
          For events that never reached Latch; anything it saved, it can send
          again itself. Taken from each service’s documentation, not tried on a
          live account.
        </p>
      </div>
      {phone ? (
        PROVIDERS.map((p) => (
          <details
            className="panel"
            id={p.id}
            key={p.id}
            open={p.id === linked || undefined}
          >
            <summary>{p.name}</summary>
            <Steps provider={p} />
          </details>
        ))
      ) : (
        <div className="columns-2">
          <nav aria-label="Providers">
            <ul>
              {PROVIDERS.map((p) => (
                <li key={p.id}>
                  <a
                    href={`#${p.id}`}
                    aria-current={p === selected ? "true" : undefined}
                  >
                    {p.name}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <section className="panel" aria-labelledby="provider-name">
            <h2 id="provider-name">{selected.name}</h2>
            <Steps provider={selected} />
          </section>
        </div>
      )}
    </div>
  );
}
