// A pretend network for the source-reading tests (M4a-1). Names resolve to
// the addresses a test chooses, and every connection answers with a reply
// the test wrote, so nothing here touches a real network.

import { isIP } from "node:net";
import type { Clock } from "@steelman/shared";
import type { LocalAddress, Resolve, Resolved } from "../../src/ai/address.ts";
import type { Connect, Network, RawResponse } from "../../src/ai/fetch-source.ts";

export type FakeReply = {
  status: number;
  headers?: Record<string, string>;
  chunks?: Uint8Array[];
  /** A body chunk that never arrives, after the chunks above. */
  hangBody?: boolean;
};

export type Recorded = { url: string; pinned: Resolved; reply: RawResponse & { cancelled: boolean } };

export function reply(status: number, body = "", headers: Record<string, string> = {}): FakeReply {
  return { status, headers: { "content-type": "text/html; charset=utf-8", ...headers }, chunks: body ? [new TextEncoder().encode(body)] : [] };
}

export function redirect(location: string, status = 302): FakeReply {
  return { status, headers: { location } };
}

function family(address: string): 4 | 6 {
  return isIP(address) === 6 ? 6 : 4;
}

/** Answers a name with fixed addresses, an error code, or never. */
export function fakeResolve(names: Record<string, string[] | string[][] | "ENOTFOUND" | "never">): Resolve & { calls: string[] } {
  const seen = new Map<string, number>();
  const calls: string[] = [];
  const resolve = Object.assign(async (host: string): Promise<Resolved[]> => {
    calls.push(host);
    const answer = names[host];
    if (answer === undefined || answer === "ENOTFOUND") {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    }
    if (answer === "never") return new Promise<Resolved[]>(() => {});
    // A list of lists answers differently on each call, as a rebinding name does.
    const count = seen.get(host) ?? 0;
    seen.set(host, count + 1);
    const list = Array.isArray(answer[0]) ? ((answer as string[][])[Math.min(count, answer.length - 1)] ?? []) : (answer as string[]);
    return list.map((address) => ({ address, family: family(address) }));
  }, { calls });
  return resolve;
}

export function fakeConnect(route: (url: URL, call: number) => FakeReply | "never"): Connect & { calls: Recorded[] } {
  const calls: Recorded[] = [];
  const connect = Object.assign(async (url: URL, pinned: Resolved): Promise<RawResponse> => {
    const answer = route(url, calls.length);
    if (answer === "never") return new Promise<RawResponse>(() => {});
    const chunks = answer.chunks ?? [];
    const raw: RawResponse & { cancelled: boolean } = {
      status: answer.status,
      headers: Object.fromEntries(Object.entries(answer.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      cancelled: false,
      cancel() {
        raw.cancelled = true;
      },
      body: {
        async *[Symbol.asyncIterator]() {
          for (const chunk of chunks) {
            if (raw.cancelled) return;
            yield chunk;
          }
          if (answer.hangBody) await new Promise(() => {});
        },
      },
    };
    calls.push({ url: url.href, pinned, reply: raw });
    return raw;
  }, { calls });
  return connect;
}

export function fakeNetwork(
  names: Parameters<typeof fakeResolve>[0],
  route: Parameters<typeof fakeConnect>[0],
  localAddresses: LocalAddress[] = [],
): Network & { resolve: ReturnType<typeof fakeResolve>; connect: ReturnType<typeof fakeConnect> } {
  return { resolve: fakeResolve(names), connect: fakeConnect(route), localAddresses };
}

/** A clock that moves forward a fixed step each time it's read. */
export function steppingClock(stepMs = 250): Clock {
  let t = Date.UTC(2026, 11, 10, 12, 0, 0);
  return {
    now() {
      const now = new Date(t);
      t += stepMs;
      return now;
    },
  };
}
