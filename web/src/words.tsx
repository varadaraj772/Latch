/** The words and icons every screen shares, so the same thing always looks and reads the same. */
import type { ReactNode } from "react";

const paths = {
  failing: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" />
    </>
  ),
  paused: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M9.7 8.5v7M14.3 8.5v7" />
    </>
  ),
  working: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M7.8 12.3l2.9 2.9 5.5-6" />
    </>
  ),
  waiting: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 7v5.3l3.5 2" />
    </>
  ),
  refused: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V8a4 4 0 018 0v2.5" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5L2.5 20h19L12 3.5z" />
      <path d="M12 10v4.5M12 17.2v.1" />
    </>
  ),
};
export type IconName = keyof typeof paths;
export type Tone = "red" | "amber" | "green" | "grey";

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
    <Icon name={icon} />
    <span>{children}</span>
  </span>
);

const PROVIDERS: Record<string, string> = {
  stripe: "Stripe",
  shopify: "Shopify",
  github: "GitHub",
};
export const sourceName = (name: string) => PROVIDERS[name] ?? name;

/** "Fulfilment app" reads as "Fulfilment" where space is tight. */
export const shortName = (name: string) => name.replace(/ app$/i, "");
