/** How each source proves who it is, names its events, and says who they are about. */
import { z } from "zod";
import { verifyHmac } from "./crypto";

export type Provider = "stripe" | "shopify" | "github" | "generic";

export const genericConfig = z.object({
  signatureHeader: z.string().min(1),
  encoding: z.enum(["hex", "base64"]),
  eventIdHeader: z.string().min(1).optional(),
  typeHeader: z.string().min(1).optional(),
});
export type GenericConfig = z.infer<typeof genericConfig>;

interface Subject {
  kind: "customer" | "repository";
  id: string | null;
  email: string | null;
}

export interface Described {
  providerEventId: string | null;
  type: string;
  subject: Subject | null;
}

const STRIPE_TOLERANCE_S = 300;

export async function verify(
  provider: Provider,
  config: GenericConfig | null,
  secret: string,
  headers: Headers,
  body: string,
  now: number,
): Promise<boolean> {
  switch (provider) {
    case "stripe": {
      const parts = (headers.get("stripe-signature") ?? "")
        .split(",")
        .map((p) => p.split("=", 2));
      const timestamp = parts.find(([k]) => k === "t")?.[1];
      if (
        !timestamp ||
        Math.abs(now / 1000 - Number(timestamp)) > STRIPE_TOLERANCE_S
      )
        return false;
      for (const [key, value] of parts) {
        if (
          key === "v1" &&
          value &&
          (await verifyHmac(secret, `${timestamp}.${body}`, value, "hex"))
        )
          return true;
      }
      return false;
    }
    case "shopify":
      return verifyHmac(
        secret,
        body,
        headers.get("x-shopify-hmac-sha256") ?? "",
        "base64",
      );
    case "github": {
      const [scheme, value] = (headers.get("x-hub-signature-256") ?? "").split(
        "=",
        2,
      );
      return (
        scheme === "sha256" && !!value && verifyHmac(secret, body, value, "hex")
      );
    }
    case "generic": {
      if (!config) return false;
      // Many services write the algorithm first, as GitHub does.
      return verifyHmac(
        secret,
        body,
        (headers.get(config.signatureHeader) ?? "").replace(/^sha256=/, ""),
        config.encoding,
      );
    }
  }
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === "object" ? (value as Json) : {};
const text = (value: unknown): string | null =>
  typeof value === "string" && value !== ""
    ? value
    : typeof value === "number"
      ? String(value)
      : null;
const email = (value: unknown) => text(value)?.trim().toLowerCase() || null;

function parse(body: string): Json {
  try {
    return object(JSON.parse(body));
  } catch {
    return {};
  }
}

function customer(id: string | null, address: string | null): Subject | null {
  return id || address ? { kind: "customer", id, email: address } : null;
}

export function describe(
  provider: Provider,
  config: GenericConfig | null,
  headers: Headers,
  body: string,
): Described {
  const json = parse(body);
  switch (provider) {
    case "stripe": {
      const target = object(object(json.data).object);
      const isCustomer = target.object === "customer";
      return {
        providerEventId: text(json.id),
        type: text(json.type) ?? "unknown",
        subject: customer(
          isCustomer
            ? text(target.id)
            : (text(target.customer) ?? text(object(target.customer).id)),
          email(
            isCustomer
              ? target.email
              : (target.customer_email ??
                  object(target.customer_details).email),
          ),
        ),
      };
    }
    case "shopify": {
      const topic = headers.get("x-shopify-topic") ?? "unknown";
      const buyer = object(json.customer);
      return {
        providerEventId: headers.get("x-shopify-webhook-id"),
        type: topic,
        subject: topic.startsWith("customers/")
          ? customer(text(json.id), email(json.email))
          : customer(text(buyer.id), email(json.email ?? buyer.email)),
      };
    }
    case "github": {
      const repository = text(object(json.repository).full_name);
      return {
        providerEventId: headers.get("x-github-delivery"),
        type: headers.get("x-github-event") ?? "unknown",
        subject: repository
          ? { kind: "repository", id: repository, email: null }
          : null,
      };
    }
    case "generic":
      return {
        providerEventId: config?.eventIdHeader
          ? headers.get(config.eventIdHeader)
          : null,
        type: (config?.typeHeader && headers.get(config.typeHeader)) || "event",
        subject: null,
      };
  }
}
