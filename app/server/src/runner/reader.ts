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
//
// It doesn't trust the size of what comes back either. It reads a body only
// up to a cap, and refuses an answer whose text is over the fetcher's own
// limit or whose addresses or content type are longer than any honest one.

import { MAX_TEXT_BYTES } from "../ai/limits.ts";
import type { FetcherAnswer } from "../fetcher/server.ts";

/** What the fetcher answered for one link, or that it gave no usable answer. */
export type ReaderAnswer = { answered: true; answer: FetcherAnswer } | { answered: false };

export interface Reader {
  read(link: string): Promise<ReaderAnswer>;
}

/**
 * The same reader for one draft, which also says whether it was down: something was asked of it, and it answered for
 * nothing. That is Steelman's own outage. A page it answered for and couldn't read is the page's ending, not the reader's.
 */
export function watchedReader(reader: Reader): Reader & { down(): boolean } {
  let asked = 0;
  let answered = 0;
  return {
    async read(link) {
      asked++;
      const reading = await reader.read(link);
      if (reading.answered) answered++;
      return reading;
    },
    down: () => asked > 0 && answered === 0,
  };
}

/** The part of fetch the reader uses. The real one is the global fetch; tests hand in a fake, such as a `new Response(…)`. */
export type ReaderFetch = (
  url: string,
  init: { method: "GET" | "POST"; redirect: "error"; signal: AbortSignal; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; body: ReadableStream<Uint8Array> | null }>;

/**
 * The most of the fetcher's answer the reader reads. The fetcher's largest honest answer is its text, at most 60,000
 * bytes (MAX_TEXT_BYTES), which JSON may write as up to 6 bytes a byte (a control character becomes \u0000), so
 * 360,000 bytes; its final address, at most 16 KiB, since Node takes no longer header; the link, at most 2,000
 * characters; and a content type, a sentence, and some numbers. That is under 400,000 bytes, so 512 KiB is a little
 * above it.
 */
export const MAX_ANSWER_BYTES = 512 * 1024;

/** The longest final address or link an answer may hold: Node's limit on a header, which a redirect's Location is. */
export const MAX_ADDRESS_CHARS = 16 * 1024;

/** The longest content type an answer may hold. A real one is a few dozen characters. */
export const MAX_CONTENT_TYPE_CHARS = 1_024;

/** The most of the metadata server's answer read for a token. An identity token is about a kilobyte. */
const MAX_TOKEN_BYTES = 16 * 1024;

/** Where `npm run dev` starts the fetcher (scripts/dev.mjs). */
export const LOCAL_FETCHER_URL = "http://127.0.0.1:3002";

/** How long one reading may take: the fetcher's own limit of 2 minutes a request, and a little more. */
export const READ_TIME_LIMIT_MS = 130_000;

/** The metadata server's identity token for the runner's own account (cloud.google.com/run/docs/authenticating/service-to-service). */
const IDENTITY_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/** How long the metadata server may take to give a token. */
export const TOKEN_TIME_LIMIT_MS = 10_000;

const isText = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * A body read up to `maxBytes`, as text, or null when it is longer, or there is none. Past the cap the rest is
 * cancelled, not read.
 */
async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<string | null> {
  if (body === null) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    bytes += next.value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks, bytes).toString("utf8");
}

/** The fetcher's answer, when it has the shape POST /read gives and sizes an honest fetcher gives. Anything else is null. */
function fetcherAnswer(json: unknown): FetcherAnswer | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const answer = json as Record<string, unknown>;
  const common = isText(answer.locator) && isText(answer.finalUrl) && isText(answer.contentType) && isCount(answer.bytes);
  if (!common) return null;
  if ((answer.locator as string).length > MAX_ADDRESS_CHARS || (answer.finalUrl as string).length > MAX_ADDRESS_CHARS || (answer.contentType as string).length > MAX_CONTENT_TYPE_CHARS) return null;
  if (answer.read === true && isCount(answer.status) && isText(answer.text) && isText(answer.sha256)) {
    return Buffer.byteLength(answer.text, "utf8") > MAX_TEXT_BYTES ? null : (answer as FetcherAnswer);
  }
  if (answer.read === false && isText(answer.reason) && (answer.status === null || isCount(answer.status))) return answer as FetcherAnswer;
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
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => {});
          return { answered: false };
        }
        const body = await readCapped(response.body, MAX_ANSWER_BYTES);
        if (body === null) return { answered: false };
        const answer = fetcherAnswer(JSON.parse(body));
        return answer ? { answered: true, answer } : { answered: false };
      } catch {
        // A network error, a timeout, or a body that isn't JSON or is too long.
        return { answered: false };
      }
    },
  };
}

/**
 * The deployed reader. `fetcherUrl` is AI_FETCHER_URL, the fetcher's bare address, which is also the token's audience,
 * because Cloud Run wants the audience to be the service's own address. The token is fetched for each source, with no
 * cache, as the queue fetches its own: a check reads at most 10 sources, so the extra local request costs nothing.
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
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const text = (await readCapped(response.body, MAX_TOKEN_BYTES))?.trim() ?? "";
    return text === "" ? null : text;
  };
  return fetcherReader({ fetcherUrl: audience, token, send });
}

/** The local reader: the dev fetcher on this machine, or the one at `fetcherUrl`, with no token. */
export function localReader({ fetcherUrl = LOCAL_FETCHER_URL, fetch: send = globalThis.fetch as unknown as ReaderFetch }: { fetcherUrl?: string; fetch?: ReaderFetch } = {}): Reader {
  return fetcherReader({ fetcherUrl, send });
}
