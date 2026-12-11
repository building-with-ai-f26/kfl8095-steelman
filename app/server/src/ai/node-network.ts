// The real network for reading sources (M4a-1, K-02). It is the only file in
// server/src/ai that touches the network or the operating system; the rules
// in fetch-source.ts are handed these three functions.
//
// Node's fetch can't be told which address to connect to, so checking a name
// and then calling fetch would look the name up twice, and the second answer
// could be 127.0.0.1. This uses node:http and node:https with a lookup that
// answers only the address already checked, and no shared connection pool.

import { promises as dns, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import type { LocalAddress, Resolve, Resolved } from "./address.ts";
import type { Connect, RawResponse } from "./fetch-source.ts";
import { USER_AGENT } from "./limits.ts";

/** Every address the name answers with, in the order the system gives them. The lookup can't be cancelled, so the caller stops waiting instead. */
export const nodeResolve: Resolve = async (host) => {
  const answers = await dns.lookup(host, { all: true, order: "verbatim" });
  return answers.map((answer: LookupAddress) => ({ address: answer.address, family: answer.family === 6 ? 6 : 4 }));
};

/** A lookup that only ever answers the pinned address, in both of the shapes Node asks for. */
function pinnedLookup(pinned: Resolved): LookupFunction {
  return ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options?.all) callback(null, [{ address: pinned.address, family: pinned.family }]);
    else callback(null, pinned.address, pinned.family);
  }) as LookupFunction;
}

export const nodeConnect: Connect = (url, pinned, signal) =>
  new Promise<RawResponse>((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method: "GET",
      agent: false,
      signal,
      lookup: pinnedLookup(pinned),
      headers: {
        "accept-encoding": "identity",
        accept: "text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9,*/*;q=0.1",
        "user-agent": USER_AGENT,
      },
    });
    request.on("error", reject);
    request.on("response", (response: IncomingMessage) => {
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: response,
        cancel() {
          response.destroy();
          request.destroy();
        },
      });
    });
    request.end();
  });

/** This machine's own addresses, so a source on its own network is refused. */
export function nodeLocalAddresses(): LocalAddress[] {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .map((entry) => ({ address: entry.address, family: entry.family === "IPv6" ? 6 : 4, netmask: entry.netmask }));
}
