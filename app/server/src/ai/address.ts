// The address rule (M4a-1, K-02). A source's address comes from a stranger,
// so before anything connects to it, the rule allows only http and https on
// the web ports, and refuses an address on this machine, on a private network,
// on a link-local network, or at the cloud's metadata server.
//
// Every decision uses what Node's own URL parser made of the address, never
// the raw string. The parser already folds the odd spellings (2130706433,
// 0x7f.1, 0177.0.0.1, full-width digits, percent-encoding) into one form, so
// a second parser can't read the same address differently. The block list is
// Node's net.BlockList with the ranges written out, and no package.

import { BlockList, isIP } from "node:net";
import { ALLOWED_PORTS, ALLOWED_SCHEMES } from "./limits.ts";

export type Resolved = { address: string; family: 4 | 6 };

/** Looks a name up and gives every address it answers with. It stops waiting when the signal fires. */
export type Resolve = (host: string, signal: AbortSignal) => Promise<Resolved[]>;

/** One of this machine's own network addresses, with its netmask. */
export type LocalAddress = { address: string; family: 4 | 6; netmask: string };

export type AddressCheck =
  | { ok: true; url: URL; host: string; literal: Resolved | null }
  | { ok: false; reason: "no_link" | "not_a_web_address" | "address_refused"; detail: string };

export type ResolvedCheck =
  | { ok: true; address: Resolved }
  | { ok: false; reason: "address_refused" | "dead_link_try" | "timeout" | "server_error"; detail: string };

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network", which also covers 0 and 0.0.0.0
  ["127.0.0.0", 8], // loopback
  ["10.0.0.0", 8], // private
  ["172.16.0.0", 12], // private
  ["192.168.0.0", 16], // private
  ["100.64.0.0", 10], // carrier-grade NAT, which covers Alibaba's metadata at 100.100.100.200
  ["169.254.0.0", 16], // link-local, which covers the metadata server at 169.254.169.254
  ["192.0.0.0", 24], // protocol assignments, which covers Oracle's metadata at 192.0.0.192
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // the old 6to4 relays
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, which covers 255.255.255.255
] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["::", 96], // the old IPv4-compatible form (::7f00:1), which BlockList doesn't map to IPv4
  // IPv4-mapped addresses (::ffff:0:0/96) need no rule of their own: BlockList
  // checks them against the IPv4 rules above. A rule for the whole range would
  // also match every IPv4 address, because BlockList maps in both directions.
  ["::ffff:0:0:0", 96], // IPv4-translated (SIIT), which BlockList doesn't map
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48], // local NAT64
  ["2001::", 32], // Teredo, which carries an IPv4 address inside it
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, which carries an IPv4 address inside it
  ["fc00::", 7], // unique local, which covers the metadata servers at fd20:ce::254 and fd00:ec2::254
  ["fe80::", 10], // link-local
  ["fec0::", 10], // the old site-local
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}

/** Names that always mean this machine or the cloud's metadata server. */
function isRefusedName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host === "metadata" || host.endsWith(".internal");
}

export function isBlockedAddress(address: string, family: 4 | 6): boolean {
  return blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** The number of set bits in a netmask, such as 24 for 255.255.255.0 or 128 for ffff:…:ffff. */
function prefixLength(netmask: string, family: 4 | 6): number {
  const parts = family === 4 ? netmask.split(".").map((part) => Number(part)) : expandIPv6(netmask).map((part) => parseInt(part, 16));
  return parts.reduce((bits, part) => bits + ((part >>> 0) || 0).toString(2).replaceAll("0", "").length, 0);
}

/** The eight groups of an IPv6 address, with "::" written out as zeros. */
function expandIPv6(address: string): string[] {
  const [head = "", tail] = address.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const middle = tail === undefined ? [] : Array.from({ length: Math.max(0, 8 - front.length - back.length) }, () => "0");
  return [...front, ...middle, ...back];
}

/**
 * True when the address is one of this machine's own, or shares a network
 * with one: the interface's own subnet, read as at most a /64 for IPv6. A
 * laptop or a home router can have a public IPv6 address that no block list
 * covers.
 *
 * An IPv4 address is checked only against the IPv4 interfaces. Node's
 * BlockList maps IPv4 into the IPv6 range ::ffff:0:0/96, so an IPv6 subnet
 * that covers that range, such as ::1 read as a /64, would match every IPv4
 * address. An IPv6 address is checked against both, so an IPv4-mapped form of
 * a neighbour is still refused. Own addresses that the block list already
 * refuses, such as loopback and link-local, are left out.
 */
export function isLocalNetwork(address: string, family: 4 | 6, local: readonly LocalAddress[]): boolean {
  const mine = new BlockList();
  for (const own of local) {
    if (family === 4 && own.family === 6) continue;
    const kind = own.family === 4 ? "ipv4" : "ipv6";
    const ownAddress = own.address.split("%")[0]!;
    if (isIP(ownAddress) !== own.family || isBlockedAddress(ownAddress, own.family)) continue;
    mine.addAddress(ownAddress, kind);
    const prefix = own.family === 6 ? Math.max(prefixLength(own.netmask, 6), 64) : prefixLength(own.netmask, 4);
    // A netmask that would cover the whole internet says nothing about the neighbours.
    if (prefix >= 8) mine.addSubnet(ownAddress, prefix, kind);
  }
  return mine.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** Looks like "example.org/report": a web address someone forgot to give a scheme. */
function looksLikeBareAddress(locator: string): boolean {
  return /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(:\d+)?([/?#]\S*)?$/u.test(locator);
}

export function checkAddress(locator: string): AddressCheck {
  const text = locator.trim();
  if (!text.includes("://") && looksLikeBareAddress(text)) {
    return { ok: false, reason: "not_a_web_address", detail: "The address has no http or https at the start, so no scheme is guessed." };
  }
  if (!URL.canParse(text)) {
    return { ok: false, reason: "no_link", detail: "The source gives no link that can be opened." };
  }
  const url = new URL(text);
  if (!ALLOWED_SCHEMES.includes(url.protocol)) {
    return { ok: false, reason: "not_a_web_address", detail: `The address starts with ${url.protocol}, and only http and https addresses are opened.` };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "address_refused", detail: "The address carries a user name or password, so it isn't opened." };
  }
  if (!ALLOWED_PORTS.includes(url.port)) {
    return { ok: false, reason: "address_refused", detail: `The address asks for port ${url.port}, and only ports 80 and 443 are opened.` };
  }
  // Only the parser's hostname is used from here on.
  let host = url.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "") {
    return { ok: false, reason: "address_refused", detail: "The address has no host name." };
  }
  const family = isIP(host);
  if (family === 4 || family === 6) {
    if (isBlockedAddress(host, family)) {
      return { ok: false, reason: "address_refused", detail: "The address points at this machine, a private network, or a reserved range." };
    }
    return { ok: true, url, host, literal: { address: host, family } };
  }
  if (isRefusedName(host)) {
    return { ok: false, reason: "address_refused", detail: `The name ${host} always means this machine or the metadata server.` };
  }
  return { ok: true, url, host, literal: null };
}

class Aborted extends Error {}

/** Waits for a promise, or stops waiting when the signal fires. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Aborted());
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Aborted());
    signal.addEventListener("abort", stop, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    );
  });
}

export function isAborted(error: unknown, signal: AbortSignal): boolean {
  return error instanceof Aborted || signal.aborted;
}

/**
 * Looks the name up and checks every answer. One blocked or local answer
 * refuses the whole name, and the first answer is the one to connect to.
 */
export async function checkResolved(host: string, resolve: Resolve, signal: AbortSignal, local: readonly LocalAddress[]): Promise<ResolvedCheck> {
  let answers: Resolved[];
  try {
    answers = await untilAborted(resolve(host, signal), signal);
  } catch (error) {
    if (isAborted(error, signal)) return { ok: false, reason: "timeout", detail: "The name lookup took longer than the time limit." };
    const code = (error as { code?: unknown }).code;
    if (code === "ENOTFOUND" || code === "ENODATA") return { ok: false, reason: "dead_link_try", detail: `The name ${host} doesn't exist.` };
    return { ok: false, reason: "server_error", detail: `The name lookup failed with ${String(code ?? "an unknown error")}.` };
  }
  if (answers.length === 0) return { ok: false, reason: "dead_link_try", detail: `The name ${host} has no address.` };
  for (const answer of answers) {
    if (isBlockedAddress(answer.address, answer.family) || isLocalNetwork(answer.address, answer.family, local)) {
      return { ok: false, reason: "address_refused", detail: `The name ${host} points at this machine, a private network, or a reserved range.` };
    }
  }
  return { ok: true, address: answers[0]! };
}
