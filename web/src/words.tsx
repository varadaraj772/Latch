/** The words and icons every screen shares, so the same thing always looks and reads the same. */
import type { ReactNode } from "react";

const paths = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  cross: <path d="M6 6l12 12M18 6L6 18" />,
  pause: <path d="M9 6v12M15 6v12" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5M12 18v.01" />
    </>
  ),
  arrived: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="3" />
      <path d="M8 11V8a4 4 0 0 1 8 0" />
    </>
  ),
  list: <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
  play: <path d="M8 5l11 7-11 7z" />,
  sliders: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  undo: <path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4" />,
};
export type IconName = keyof typeof paths;
export type Tone = "red" | "amber" | "green" | "grey" | "ink";

/** Decorative: every use sits beside text that says the same thing. */
export const Icon = ({ name }: { name: IconName }) => (
  <svg
    className="icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {paths[name]}
  </svg>
);

/** A round tinted icon, or a step number. */
export const Circle = ({
  icon,
  tone,
  children,
}: {
  icon?: IconName;
  tone: Tone;
  children?: ReactNode;
}) => (
  <span className={`circle ${tone}`} aria-hidden={icon ? true : undefined}>
    {icon ? <Icon name={icon} /> : children}
  </span>
);

export const Status = ({
  icon,
  tone,
  children,
}: {
  icon: IconName;
  tone: Tone;
  children: ReactNode;
}) => (
  <span className={`status ${tone}`}>
    <Circle icon={icon} tone={tone} />
    <span>{children}</span>
  </span>
);

const PROVIDERS: Record<string, string> = {
  stripe: "Stripe",
  shopify: "Shopify",
  github: "GitHub",
};
export const sourceName = (name: string) => PROVIDERS[name] ?? name;

const TYPES: Record<string, string> = {
  "payment_intent.succeeded": "Payment succeeded",
  "payment_intent.payment_failed": "Payment failed",
  "charge.succeeded": "Charge succeeded",
  "charge.refunded": "Charge refunded",
  "charge.updated": "Charge updated",
  "payment_intent.created": "Payment created",
  "refund.created": "Refund created",
  "invoice.paid": "Invoice paid",
  "customer.created": "Customer created",
  "customer.updated": "Customer updated",
  "checkout.session.completed": "Checkout completed",
  "orders/create": "Order created",
  "orders/paid": "Order paid",
  "orders/cancelled": "Order cancelled",
  push: "Code pushed",
  ping: "Test ping",
};
/** Plain words for the kinds Latch knows; any other is shown as its sender wrote it. */
export const typeName = (type: string) => TYPES[type] ?? type;

/** "Fulfilment app" reads as "Fulfilment" where space is tight. */
export const shortName = (name: string) => name.replace(/ app$/i, "");
