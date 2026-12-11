// The reader (M4e-5, K-02; plans/decisions/010-runner-and-fetcher.md): the
// runner's side of the fetcher's POST /read. It is one interface, "read this
// link", with two versions, as the queue is (queue.ts):
//
//   cloudRunReader  deployed. It asks the metadata server for an identity
//                   token whose audience is the fetcher's address, and posts
//                   with it, because the fetcher is a private Cloud Run
//                   service and Cloud Run lets only the runner's account in.
//   localReader     `npm run dev` and tests. The same request to the dev
//                   fetcher on this machine, with no token.
//
// The reader answers and never throws. A fetcher that refuses, fails, doesn't
// answer in time, or answers something that isn't a reading answers
// `answered: false`, which the check counts as a source not read. Nothing
// here logs, so no link or text reaches a log.

import type { FetcherAnswer } from "../fetcher/server.ts";

/** What the fetcher answered for one link, or that it gave no usable answer. */
export type ReaderAnswer = { answered: true; answer: FetcherAnswer } | { answered: false };

export interface Reader {
  read(link: string): Promise<ReaderAnswer>;
}

/** The part of fetch the reader uses. The real one is the global fetch; tests hand in a fake. */
export type ReaderFetch = (
  url: string,
  init: { method: "GET" | "POST"; redirect: "error"; signal: AbortSignal; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; text(): Promise<string> }>;

/** Where `npm run dev` starts the fetcher (scripts/dev.mjs). */
export const LOCAL_FETCHER_URL = "http://127.0.0.1:3002";

/** How long one reading may take: the fetcher's own limit of 2 minutes a request, and a little more. */
export const READ_TIME_LIMIT_MS = 130_000;

/** The metadata server's identity token for the runner's own account (cloud.google.com/run/docs/authenticating/service-to-service). */
const IDENTITY_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/** How long the metadata server may take to give a token. */
const TOKEN_TIME_LIMIT_MS = 10_000;

const isText = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The fetcher's answer, when it has the shape POST /read gives. Anything else is null. */
function fetcherAnswer(json: unknown): FetcherAnswer | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const answer = json as Record<string, unknown>;
  const common = isText(answer.locator) && isText(answer.finalUrl) && isText(answer.contentType) && isCount(answer.bytes);
  if (answer.read === true && common && isCount(answer.status) && isText(answer.text) && isText(answer.sha256)) return answer as FetcherAnswer;
  if (answer.read === false && common && isText(answer.reason) && (answer.status === null || isCount(answer.status))) return answer as FetcherAnswer;
  return null;
}

/** A reader that posts to the fetcher at `fetcherUrl`, with a bearer token from `token` when it is given. */
function fetcherReader({ fetcherUrl, token, send }: { fetcherUrl: string; token?: () => Promise<string | null>; send: ReaderFetch }): Reader {
  const base = fetcherUrl.replace(/\/+$/, "");
  return {
    async read(link) {
      try {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (token) {
          const bearer = await token();
          if (bearer === null) return { answered: false };
          headers.authorization = `Bearer ${bearer}`;
        }
        const response = await send(`${base}/read`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(READ_TIME_LIMIT_MS),
          headers,
          body: JSON.stringify({ locator: link }),
        });
        if (response.status !== 200) return { answered: false };
        const answer = fetcherAnswer(JSON.parse(await response.text()));
        return answer ? { answered: true, answer } : { answered: false };
      } catch {
        // A network error, a timeout, or a body that isn't JSON.
        return { answered: false };
      }
    },
  };
}

/**
 * The deployed reader. `fetcherUrl` is AI_FETCHER_URL, the fetcher's bare address, which is also the token's audience,
 * because Cloud Run wants the audience to be the service's own address. The token is fetched for each source, with no
 * cache, as the queue fetches its own: a check reads at most 5 sources, so the extra local request costs nothing.
 */
export function cloudRunReader({ fetcherUrl, fetch: send = globalThis.fetch as unknown as ReaderFetch }: { fetcherUrl: string; fetch?: ReaderFetch }): Reader {
  const audience = fetcherUrl.replace(/\/+$/, "");
  const token = async (): Promise<string | null> => {
    const response = await send(`${IDENTITY_URL}?audience=${encodeURIComponent(audience)}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(TOKEN_TIME_LIMIT_MS),
      headers: { "metadata-flavor": "Google" },
    });
    if (response.status !== 200) return null;
    const text = (await response.text()).trim();
    return text === "" ? null : text;
  };
  return fetcherReader({ fetcherUrl: audience, token, send });
}

/** The local reader: the dev fetcher on this machine, or the one at `fetcherUrl`, with no token. */
export function localReader({ fetcherUrl = LOCAL_FETCHER_URL, fetch: send = globalThis.fetch as unknown as ReaderFetch }: { fetcherUrl?: string; fetch?: ReaderFetch } = {}): Reader {
  return fetcherReader({ fetcherUrl, send });
}
