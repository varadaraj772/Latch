/**
 * Which addresses an app may have. The platform already refuses private and loopback
 * addresses when sending (developers.cloudflare.com/workers/runtime-apis/fetch/); this
 * turns them away when typed, with a reason, and also stops loops back into Latch.
 */
const PRIVATE_NAMES =
  /(^|\.)(localhost|local|localdomain|internal|lan|home\.arpa)$/;

/** Why the address cannot be used, or null if it can. */
export function unsafeUrl(value: string, ownHosts: string[]): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a full address, such as https://shop.example.com/webhooks";
  }
  if (url.protocol !== "https:") return "The address must start with https://";
  if (url.username || url.password)
    return "Take the user name and password out of the address";
  if (url.port)
    return "Take the port number out of the address: only the standard https port is used";
  const host = url.hostname.replace(/\.+$/, "");
  // URL rewrites every spelling of an IPv4 address (127.1, 0x7f000001) to four numbers.
  if (host.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(host))
    return "Use a domain name, not an IP address";
  if (!host.includes(".") || PRIVATE_NAMES.test(host))
    return "That name only works inside a private network. Use a public one";
  if (ownHosts.includes(host))
    return "That is Latch’s own address, so events would go round in a loop";
  return null;
}
