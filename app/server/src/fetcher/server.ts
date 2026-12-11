// The fetcher service (M4e-3, K-02; plans/decisions/010-runner-and-fetcher.md;
// plans/ai-buildout.md §4 and §6). A small Fastify app with two routes and
// nothing else. POST /read takes one address and answers M4a's reading result:
// fetchSource and readSource as they are, on the network it is given
// (node-network.ts when it runs, a pretend one in tests).
//
// It keeps nothing and has no database. It has no token check of its own: it
// is a private Cloud Run service, and Cloud Run refuses a caller without the
// right to call it before the request reaches this code. Only the runner has
// that right in M4e.
//
// A page that isn't read gives back no text, so nothing unread ever reaches a
// model. Logs never hold an address or a page's text (§8).

import Fastify from "fastify";
import type { FastifyError, FastifyInstance } from "fastify";
import type { Clock } from "@steelman/shared";
import { fetchSource, FETCH_LIMITS, type Network } from "../ai/fetch-source.ts";
import type { NotReadReason } from "../ai/limits.ts";
import { PDF_TIME_LIMIT_MS, PdfError } from "../ai/pdf.ts";
import { readSource, type ReadResult } from "../ai/reading.ts";

/** A request body over this many bytes answers 400. */
export const MAX_BODY_BYTES = 4 * 1024;

/** A link over this many characters answers 400. */
export const MAX_LOCATOR_CHARS = 2_000;

/**
 * At most this many PDF children run at once in one fetcher. Each child's heap may grow to 256 MB
 * (PDF_CHILD_HEAP_MB), and the service is planned for 8 requests at a time on 1 GiB, so two children and the
 * fetcher's own memory stay under it. A PDF over the limit waits its turn.
 */
export const MAX_PDF_CHILDREN_AT_ONCE = 2;

/** What POST /read answers when the source was read. */
export type ReadAnswer = {
  read: true;
  /** The address asked for, as it was sent. */
  locator: string;
  /** The address the text came from, after any redirects. */
  finalUrl: string;
  status: number;
  contentType: string;
  /** Bytes taken from the wire. */
  bytes: number;
  tries: number;
  fetchMs: number;
  /** Characters of body text the reading rule judged, before the cut. */
  textChars: number;
  /** The saved text: at most 60,000 bytes of UTF-8. */
  text: string;
  textBytes: number;
  /** Whether the text was cut at 60,000 bytes. */
  cut: boolean;
  /** Whether the page itself was longer than the HTML reader looks at. */
  htmlCut: boolean;
  /** The SHA-256 of the saved text, in hexadecimal. */
  sha256: string;
};

/** What POST /read answers when the source wasn't read. It holds no text. */
export type NotReadAnswer = {
  read: false;
  locator: string;
  reason: NotReadReason;
  /** One sentence that says more, for the builder. */
  detail: string;
  finalUrl: string;
  /** The page's status when it answered, or null when it never answered with a page. */
  status: number | null;
  contentType: string;
  bytes: number;
  tries: number;
  fetchMs: number;
  textChars: number;
};

export type FetcherAnswer = ReadAnswer | NotReadAnswer;

export interface FetcherDependencies {
  network: Network;
  clock: Clock;
  /** Turns a PDF into text (ai/pdf.ts). Without it, a PDF is a kind the fetcher can't open. */
  pdfToText?: (body: Uint8Array) => Promise<string>;
  /** How long a PDF waits for its turn before it answers timeout. Tests shorten it. */
  pdfWaitMs?: number;
}

/** Lets at most `most` calls run at once. A call that waits longer than `waitMs` for its turn fails as a timeout. */
function atMostAtOnce(convert: (body: Uint8Array) => Promise<string>, most: number, waitMs: number): (body: Uint8Array) => Promise<string> {
  let running = 0;
  const waiting: (() => void)[] = [];
  const turn = () =>
    new Promise<void>((resolve, reject) => {
      if (running < most) {
        running += 1;
        return resolve();
      }
      const take = () => {
        clearTimeout(timer);
        running += 1;
        resolve();
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(take), 1);
        reject(new PdfError("timeout", `The PDF waited longer than ${waitMs} milliseconds for its turn, so it wasn't read.`));
      }, waitMs);
      waiting.push(take);
    });
  return async (body) => {
    await turn();
    try {
      return await convert(body);
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

function isReadRequest(body: unknown): body is { locator: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const locator = (body as { locator?: unknown }).locator;
  return typeof locator === "string" && locator.length <= MAX_LOCATOR_CHARS;
}

/** Builds the fetcher without starting it, so tests can call its routes and fetcher-main.ts can listen on a port. */
export function buildFetcher({ network, clock, pdfToText, pdfWaitMs = PDF_TIME_LIMIT_MS }: FetcherDependencies): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: MAX_BODY_BYTES });
  const convert = pdfToText ? atMostAtOnce(pdfToText, MAX_PDF_CHILDREN_AT_ONCE, pdfWaitMs) : undefined;

  // A body that is too big, isn't JSON, or can't be parsed answers 400, and so does any other refusal Fastify makes.
  app.setErrorHandler(async (error: FastifyError, _request, reply) => {
    if ((error.statusCode ?? 500) < 500) return reply.code(400).send({ reason: "invalid" });
    return reply.code(500).send({ reason: "failed" });
  });

  app.get("/health", () => ({ status: "ok" }));

  app.post("/read", async (request, reply) => {
    if (!isReadRequest(request.body)) return reply.code(400).send({ reason: "invalid" });
    const { locator } = request.body;
    const fetched = await fetchSource(locator, network, clock, FETCH_LIMITS);
    const common = { locator, finalUrl: fetched.finalUrl, contentType: fetched.contentType, bytes: fetched.bytes, tries: fetched.tries, fetchMs: fetched.fetchMs };
    const status = fetched.ok ? fetched.status : null;
    let result: ReadResult;
    try {
      result = await readSource(fetched, { pdfToText: convert });
    } catch (error) {
      // The PDF converter failed, was stopped at its time limit, or waited too long for its turn.
      const reason = error instanceof PdfError ? error.reason : "unsupported_kind";
      const detail = error instanceof PdfError ? error.message : "The source couldn't be turned into text.";
      return { read: false, reason, detail, status, textChars: 0, ...common } satisfies NotReadAnswer;
    }
    if (!result.read) {
      return { read: false, reason: result.reason, detail: result.detail, status, textChars: result.textChars, ...common, finalUrl: result.finalUrl, contentType: result.contentType } satisfies NotReadAnswer;
    }
    return {
      read: true,
      ...common,
      finalUrl: result.finalUrl,
      contentType: result.contentType,
      status: status ?? 200,
      textChars: result.textChars,
      text: result.text,
      textBytes: result.textBytes,
      cut: result.cut,
      htmlCut: result.htmlCut,
      sha256: result.sha256,
    } satisfies ReadAnswer;
  });

  return app;
}
