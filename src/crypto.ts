const encoder = new TextEncoder();

export type Encoding = "hex" | "base64";

function hmacKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function hmac(
  secret: string,
  data: string,
  encoding: Encoding,
): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      await hmacKey(secret),
      encoder.encode(data),
    ),
  );
  if (encoding === "base64") return btoa(String.fromCharCode(...bytes));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function decode(value: string, encoding: Encoding): Uint8Array | null {
  if (encoding === "hex") {
    if (!/^([0-9a-f]{2})+$/i.test(value)) return null;
    return Uint8Array.from(value.match(/../g)!, (pair) => parseInt(pair, 16));
  }
  try {
    return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Constant-time check of an HMAC-SHA256 signature. */
export async function verifyHmac(
  secret: string,
  data: string,
  signature: string,
  encoding: Encoding,
) {
  const bytes = decode(signature, encoding);
  if (!bytes) return false;
  return crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    bytes,
    encoder.encode(data),
  );
}
