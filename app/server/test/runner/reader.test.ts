import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { buildFetcher } from "../../src/fetcher/server.ts";
import { cloudRunReader, localReader, LOCAL_FETCHER_URL } from "../../src/runner/reader.ts";
import type { ReaderFetch } from "../../src/runner/reader.ts";
import { readFetcherUrl } from "../../src/runner/settings.ts";
import { fakeNetwork, reply, steppingClock } from "../ai/fake-network.ts";

// The runner's side of the fetcher (M4e-5, K-02; plans/decisions/
// 010-runner-and-fetcher.md). The reader is one interface with two versions,
// as the queue is. Deployed, it asks the metadata server for an identity token
// whose audience is the fetcher's address, and posts to the fetcher's
// POST /read with it, so Cloud Run lets the runner through. Locally, it posts
// the same request to the dev fetcher with no token. A fetcher that refuses or
// doesn't answer is a source not read, and the reader never throws.
//
// Every request here goes to a fake fetch. One test runs the real route in
// this process through buildFetcher, on M4a's pretend network.

const FETCHER = "https://steelman-fetcher-abc123-uc.a.run.app";
const TOKEN = "header.payload.signature";
const LINK = "https://news.example/story";
const READ_ANSWER = {
  read: true,
  locator: LINK,
  finalUrl: LINK,
  status: 200,
  contentType: "text/html",
  bytes: 10,
  tries: 1,
  fetchMs: 3,
  textChars: 10,
  text: "Some text.",
  textBytes: 10,
  cut: false,
  htmlCut: false,
  sha256: "0".repeat(64),
};

type Sent = { url: string; method: string; headers: Record<string, string>; body?: string | undefined };

/** A fake fetch that answers from a list of replies in order, and remembers what was sent. */
function fakeFetch(replies: ({ status: number; body: string } | "throw")[]): ReaderFetch & { sent: Sent[] } {
  const sent: Sent[] = [];
  const send = async (url: string, init: Parameters<ReaderFetch>[1]) => {
    sent.push({ url, method: init.method, headers: init.headers, body: init.body });
    const next = replies[sent.length - 1];
    if (next === undefined || next === "throw") throw new TypeError("fetch failed");
    return { status: next.status, text: async () => next.body };
  };
  return Object.assign(send, { sent });
}

describe("the deployed reader", () => {
  test("M4e-5, K-02: it asks the metadata server for an identity token whose audience is the fetcher's address, and posts the link with that bearer token", async () => {
    const send = fakeFetch([
      { status: 200, body: TOKEN },
      { status: 200, body: JSON.stringify(READ_ANSWER) },
    ]);

    const answer = await cloudRunReader({ fetcherUrl: `${FETCHER}/`, fetch: send }).read(LINK);

    expect(answer).toEqual({ answered: true, answer: READ_ANSWER });
    const [token, post] = send.sent;
    const asked = new URL(token!.url);
    expect(`${asked.origin}${asked.pathname}`).toBe("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity");
    expect(asked.searchParams.get("audience")).toBe(FETCHER);
    expect(token).toMatchObject({ method: "GET", headers: { "metadata-flavor": "Google" } });
    expect(post).toEqual({ url: `${FETCHER}/read`, method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ locator: LINK }) });
  });

  test("M4e-5, K-02: a metadata server that refuses means the source isn't read, and the fetcher isn't asked", async () => {
    const send = fakeFetch([{ status: 404, body: "" }]);
    expect(await cloudRunReader({ fetcherUrl: FETCHER, fetch: send }).read(LINK)).toEqual({ answered: false });
    expect(send.sent).toHaveLength(1);
  });

  test("M4e-5, K-02: a fetcher that refuses, fails, doesn't answer, or answers something else means the source isn't read, with no throw", async () => {
    const cases: ({ status: number; body: string } | "throw")[] = [
      { status: 403, body: "Forbidden" },
      { status: 500, body: JSON.stringify({ reason: "failed" }) },
      { status: 400, body: JSON.stringify({ reason: "invalid" }) },
      "throw",
      { status: 200, body: "not json" },
      { status: 200, body: JSON.stringify({ read: true, text: 5 }) },
      { status: 200, body: JSON.stringify({ read: false }) },
    ];
    for (const fetcher of cases) {
      const send = fakeFetch([{ status: 200, body: TOKEN }, fetcher]);
      expect(await cloudRunReader({ fetcherUrl: FETCHER, fetch: send }).read(LINK)).toEqual({ answered: false });
    }
  });
});

describe("the local reader", () => {
  test("M4e-5, K-02: it posts the same request to the dev fetcher with no token and asks no metadata server", async () => {
    const send = fakeFetch([{ status: 200, body: JSON.stringify(READ_ANSWER) }]);

    expect(await localReader({ fetch: send }).read(LINK)).toEqual({ answered: true, answer: READ_ANSWER });
    expect(LOCAL_FETCHER_URL).toBe("http://127.0.0.1:3002");
    expect(send.sent).toEqual([{ url: `${LOCAL_FETCHER_URL}/read`, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ locator: LINK }) }]);
  });

  test("M4e-5, K-02: against the real fetcher's route in this process, a page comes back read with its text and a 404 comes back as a dead link", async () => {
    const article = readFileSync(new URL("../ai/fixtures/pages/article.html", import.meta.url), "utf8");
    const net = fakeNetwork({ "news.example": ["93.184.215.14"] }, (url) => (url.pathname === "/gone" ? reply(404, "Not found") : reply(200, article)));
    const fetcher = buildFetcher({ network: net, clock: steppingClock() });
    const send: ReaderFetch = async (url, init) => {
      const response = await fetcher.inject({ method: init.method, url: new URL(url).pathname, headers: init.headers, ...(init.body === undefined ? {} : { payload: init.body }) });
      return { status: response.statusCode, text: async () => response.body };
    };
    const reader = localReader({ fetch: send });

    const page = await reader.read(LINK);
    const gone = await reader.read("https://news.example/gone");
    await fetcher.close();

    expect(page).toMatchObject({ answered: true, answer: { read: true, locator: LINK, finalUrl: LINK, status: 200 } });
    if (page.answered && page.answer.read) expect(page.answer.text.length).toBeGreaterThan(600);
    expect(gone).toMatchObject({ answered: true, answer: { read: false, reason: "dead_link", status: null } });
  });
});

describe("AI_FETCHER_URL", () => {
  test("M4e-5, K-02: a deployed runner needs it, and the sentence names it", () => {
    expect(readFetcherUrl(undefined, { deployed: true })).toEqual({
      ok: false,
      sentence: "AI_FETCHER_URL isn't set, and a deployed runner needs it to reach the fetcher that reads sources, so the runner doesn't start.",
    });
    expect(readFetcherUrl("  ", { deployed: true })).toMatchObject({ ok: false });
  });

  test("M4e-5, K-02: a runner that isn't deployed may leave it unset, and then reads through the dev fetcher", () => {
    expect(readFetcherUrl(undefined, { deployed: false })).toEqual({ ok: true, value: undefined });
  });

  test("M4e-5, K-02: it must be a bare web address, and a trailing slash is dropped", () => {
    expect(readFetcherUrl(`${FETCHER}/`, { deployed: true })).toEqual({ ok: true, value: FETCHER });
    for (const wrong of [`${FETCHER}/read`, "steelman-fetcher", "ftp://fetcher.example"]) {
      expect(readFetcherUrl(wrong, { deployed: true })).toEqual({ ok: false, sentence: "AI_FETCHER_URL must be the fetcher's bare web address with no path, so the runner doesn't start." });
    }
  });
});
