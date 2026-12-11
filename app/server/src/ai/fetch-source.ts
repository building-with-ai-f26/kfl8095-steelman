// Opening a source (M4a-1, K-02). The network is passed in, so this file has
// none of its own: tests hand it a pretend network, and node-network.ts is
// the real one.
//
// Each hop runs the address rule, looks the name up and checks every answer,
// and connects to exactly the address it checked. A redirect is a new hop, so
// the whole check runs again. One time limit covers a try from the lookup to
// the last byte, a body stops at the size limit, and a timeout, a server
// error, or a name that didn't resolve is tried once more.

import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from "node:zlib";
import type { Clock } from "@steelman/shared";
import { checkAddress, checkResolved, isAborted, isLocalNetwork, untilAborted, type LocalAddress, type Resolve, type Resolved } from "./address.ts";
import { FETCH_LIMITS, MAX_TRIES, type FetchLimits, type NotReadReason } from "./limits.ts";

export { FETCH_LIMITS };

export type RawResponse = {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
  /** Stops the body and closes the connection. */
  cancel(): void;
};

/** Sends a GET for the address to exactly the pinned address, keeping the name for the Host header and TLS. */
export type Connect = (url: URL, pinned: Resolved, signal: AbortSignal) => Promise<RawResponse>;

export type Network = { resolve: Resolve; connect: Connect; localAddresses: readonly LocalAddress[] };

type Common = { finalUrl: string; contentType: string; fetchMs: number; tries: number; bytes: number };

export type Fetched =
  | ({ ok: true; status: number; body: Uint8Array } & Common)
  | ({ ok: false; reason: NotReadReason; detail: string } & Common);

const READABLE_TYPES = ["text/html", "application/xhtml+xml", "text/plain", "application/pdf"];
const REDIRECTS = [301, 302, 303, 307, 308];

/** A try's outcome. "dead_link_try" is a name that didn't resolve. It is tried once more, and the last try decides, so a timeout and then a missing name is a dead link. */
type TryResult =
  | { ok: true; status: number; body: Uint8Array; finalUrl: string; contentType: string; bytes: number }
  | { ok: false; reason: NotReadReason | "dead_link_try"; detail: string; finalUrl: string; contentType: string; bytes: number };

/** The outcomes that get a second try (ai-buildout.md §4, "One retry"). */
const RETRIED: ReadonlySet<string> = new Set(["timeout", "server_error", "dead_link_try"]);

function header(headers: RawResponse["headers"], name: string): string {
  const value = headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function mediaType(contentType: string): string {
  return (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

export async function fetchSource(locator: string, net: Network, clock: Clock, limits: FetchLimits = FETCH_LIMITS): Promise<Fetched> {
  const started = clock.now().getTime();
  let result: TryResult | undefined;
  let tries = 0;
  while (tries < MAX_TRIES) {
    tries += 1;
    result = await oneTry(locator, net, limits);
    if (result.ok || !RETRIED.has(result.reason)) break;
  }
  const fetchMs = clock.now().getTime() - started;
  const last = result!;
  if (last.ok) return { ...last, fetchMs, tries };
  const reason = last.reason === "dead_link_try" ? "dead_link" : last.reason;
  return { ...last, reason, fetchMs, tries };
}

async function oneTry(locator: string, net: Network, limits: FetchLimits): Promise<TryResult> {
  const signal = AbortSignal.timeout(limits.timeLimitMs);
  let current = locator;
  let contentType = "";
  for (let hop = 0; ; hop += 1) {
    const fail = (reason: NotReadReason | "dead_link_try", detail: string, bytes = 0): TryResult => ({ ok: false, reason, detail, finalUrl: current, contentType, bytes });

    const address = checkAddress(current);
    if (!address.ok) return fail(address.reason, address.detail);
    current = address.url.href;

    let pinned: Resolved;
    if (address.literal) {
      // Node skips the lookup for an address written as numbers, so it's checked here.
      if (isLocalNetwork(address.literal.address, address.literal.family, net.localAddresses)) {
        return fail("address_refused", "The address is on this machine's own network.");
      }
      pinned = address.literal;
    } else {
      const resolved = await checkResolved(address.host, net.resolve, signal, net.localAddresses);
      if (!resolved.ok) return fail(resolved.reason, resolved.detail);
      pinned = resolved.address;
    }

    let response: RawResponse;
    try {
      response = await untilAborted(net.connect(address.url, pinned, signal), signal);
    } catch (error) {
      if (isAborted(error, signal)) return fail("timeout", "The source took longer than the time limit to answer.");
      return fail("server_error", `The connection failed: ${error instanceof Error ? error.message : String(error)}.`);
    }

    const { status, headers } = response;
    contentType = header(headers, "content-type");
    const location = header(headers, "location");
    if (REDIRECTS.includes(status) && location !== "") {
      response.cancel();
      if (hop >= limits.maxRedirects) return fail("too_many_redirects", `The source redirected more than ${limits.maxRedirects} times.`);
      if (!URL.canParse(location, current)) return fail("http_error", "The source redirected to an address that can't be read.");
      current = new URL(location, current).href;
      continue;
    }

    // Everything below ends this try, so the body is either read or closed.
    const stop = (reason: NotReadReason | "dead_link_try", detail: string) => {
      response.cancel();
      return fail(reason, detail);
    };
    if (header(headers, "cf-mitigated").toLowerCase() === "challenge") return stop("blocked", "The site answered with a challenge for automated readers.");
    if (status === 404 || status === 410) return stop("dead_link", `The source answered ${status}, so the page is gone.`);
    if (status === 401 || status === 403 || status === 429) return stop("blocked", `The source answered ${status}, so it turned the reader away.`);
    if (status >= 500) return stop("server_error", `The source answered ${status}, which is an error on its side.`);
    if (status < 200 || status >= 300) return stop("http_error", `The source answered ${status}, which isn't a page.`);

    const type = mediaType(contentType);
    const maybePdf = type === "" || type === "application/octet-stream";
    if (!READABLE_TYPES.includes(type) && !maybePdf) return stop("unsupported_kind", `The source is ${type}, which can't be turned into text.`);

    const encoding = header(headers, "content-encoding").trim().toLowerCase();
    if (!["", "identity", "gzip", "x-gzip", "deflate", "br"].includes(encoding)) {
      return stop("unsupported_kind", `The source sent a compressed body in ${encoding}, which this reader can't unpack.`);
    }

    const length = Number(header(headers, "content-length"));
    if (Number.isFinite(length) && length > limits.maxBytes) {
      return stop("too_big", `The source says it is ${length} bytes, which is over the limit of ${limits.maxBytes}.`);
    }

    // The body, counted as it arrives and cut at exactly the limit.
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    const reader = response.body[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await untilAborted(reader.next(), signal);
        if (next.done) break;
        const room = limits.maxBytes - bytes;
        if (next.value.length > room) {
          chunks.push(next.value.subarray(0, room));
          bytes += room;
          response.cancel();
          return fail("too_big", `The source is over the limit of ${limits.maxBytes} bytes.`, bytes);
        }
        chunks.push(next.value);
        bytes += next.value.length;
      }
    } catch (error) {
      response.cancel();
      if (isAborted(error, signal)) return fail("timeout", "The source took longer than the time limit to send its page.", bytes);
      return fail("server_error", `The connection broke while the page arrived: ${error instanceof Error ? error.message : String(error)}.`, bytes);
    }
    let body: Uint8Array = Buffer.concat(chunks, bytes);

    if (encoding !== "" && encoding !== "identity") {
      const unpacked = unpack(body, encoding, limits.maxBytes);
      if (!unpacked.ok) return fail(unpacked.reason, unpacked.detail, bytes);
      body = unpacked.body;
    }

    if (maybePdf) {
      if (!startsWithPdf(body)) return fail("unsupported_kind", "The source doesn't say what kind of file it is, and it isn't a PDF.", bytes);
      contentType = "application/pdf";
    }
    return { ok: true, status, body, finalUrl: current, contentType, bytes };
  }
}

function startsWithPdf(body: Uint8Array): boolean {
  return Buffer.from(body.subarray(0, 5)).toString("latin1") === "%PDF-";
}

/** Unpacks a compressed body, stopping at the size limit so a small bomb can't fill memory. */
function unpack(body: Uint8Array, encoding: string, maxBytes: number): { ok: true; body: Uint8Array } | { ok: false; reason: NotReadReason; detail: string } {
  const options = { maxOutputLength: maxBytes };
  try {
    if (encoding === "br") return { ok: true, body: brotliDecompressSync(body, options) };
    if (encoding === "deflate") {
      try {
        return { ok: true, body: inflateSync(body, options) };
      } catch (error) {
        if (isTooLarge(error)) throw error;
        // Some servers send deflate without its header.
        return { ok: true, body: inflateRawSync(body, options) };
      }
    }
    return { ok: true, body: gunzipSync(body, options) };
  } catch (error) {
    if (isTooLarge(error)) return { ok: false, reason: "too_big", detail: `The compressed body unpacks to more than the limit of ${maxBytes} bytes.` };
    return { ok: false, reason: "unsupported_kind", detail: `The compressed body in ${encoding} couldn't be unpacked.` };
  }
}

function isTooLarge(error: unknown): boolean {
  return error instanceof RangeError || (error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE";
}
