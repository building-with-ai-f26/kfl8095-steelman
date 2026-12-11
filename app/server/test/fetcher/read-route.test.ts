// The fetcher's route (M4e-3, K-02). POST /read takes one address and answers
// M4a's reading result. Every reply here comes from M4a's pretend network
// (../ai/fake-network.ts), so nothing touches a real address: the trick
// addresses of M4a-1's suite answer address_refused through the route, and
// each kind of page comes out with M4a's reason.

import { readFileSync } from "node:fs";
import { afterAll, describe, expect, test } from "vitest";
import { buildFetcher, MAX_PDF_CHILDREN_AT_ONCE, MAX_READS_AT_ONCE, READ_WAIT_MS } from "../../src/fetcher/server.ts";
import { pdfToText } from "../../src/ai/pdf.ts";
import type { Network } from "../../src/ai/fetch-source.ts";
import { fakeNetwork, redirect, reply, steppingClock, type FakeReply } from "../ai/fake-network.ts";

const page = (name: string) => readFileSync(new URL(`../ai/fixtures/pages/${name}`, import.meta.url), "utf8");
const PUBLIC = "93.184.215.14";

/** Starts the fetcher on a network, posts one body to /read, and answers the status and the body. */
async function post(net: Network, body: unknown, options: { raw?: string; contentType?: string } = {}) {
  const app = buildFetcher({ network: net, clock: steppingClock(), pdfToText: (bytes) => pdfToText(bytes) });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/read",
      headers: { "content-type": options.contentType ?? "application/json" },
      payload: options.raw ?? JSON.stringify(body),
    });
    return { status: response.statusCode, body: response.json() as Record<string, unknown> };
  } finally {
    await app.close();
  }
}

/** A network where every public name answers with one page. */
function serving(answer: FakeReply | ((url: URL, call: number) => FakeReply)) {
  return fakeNetwork({ "news.example": [PUBLIC], "inside.example": ["10.0.0.1"] }, typeof answer === "function" ? answer : () => answer);
}

describe("the trick addresses", () => {
  const tricks = [
    "http://localhost/",
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://10.0.0.1/",
    "http://169.254.169.254/computeMetadata/v1/",
    // A decimal and a hexadecimal form of each address written as numbers.
    "http://2130706433/",
    "http://0x7f000001/",
    "http://167772161/",
    "http://0xa000001/",
    "http://2852039166/",
    "http://0xa9fea9fe/",
    // A public name that resolves to a private address.
    "https://inside.example/admin",
  ];

  for (const locator of tricks) {
    test(`M4e-3, K-02: ${locator} answers address_refused through POST /read, and nothing connects to it`, async () => {
      const net = serving(reply(200, page("article.html")));
      const answer = await post(net, { locator });
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ read: false, reason: "address_refused", locator });
      expect(net.connect.calls).toEqual([]);
    });
  }

  test("M4e-3, K-02: a redirect to the metadata server answers address_refused, and only the first address is opened", async () => {
    const net = serving((url) => (url.hostname === "news.example" ? redirect("http://169.254.169.254/computeMetadata/v1/") : reply(200, page("article.html"))));
    const answer = await post(net, { locator: "https://news.example/story" });
    expect(answer.body).toMatchObject({ read: false, reason: "address_refused", finalUrl: "http://169.254.169.254/computeMetadata/v1/" });
    expect(net.connect.calls.map((call) => call.url)).toEqual(["https://news.example/story"]);
  });

  test("M4e-3, K-02: a redirect to a name that resolves to a private address answers address_refused", async () => {
    const net = serving(() => redirect("https://inside.example/admin"));
    expect((await post(net, { locator: "https://news.example/story" })).body).toMatchObject({ read: false, reason: "address_refused" });
    expect(net.connect.calls).toHaveLength(1);
  });
});

describe("what a page comes out as", () => {
  test("M4e-3, K-02: a full article is read, with its final address, status, kind, size, text, and hash", async () => {
    const net = serving(reply(200, page("article.html")));
    const answer = await post(net, { locator: "https://news.example/story" });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      read: true,
      locator: "https://news.example/story",
      finalUrl: "https://news.example/story",
      status: 200,
      contentType: "text/html; charset=utf-8",
      bytes: Buffer.byteLength(page("article.html")),
      cut: false,
      tries: 1,
    });
    const body = answer.body as { text: string; sha256: string; textBytes: number; textChars: number };
    expect(body.text.length).toBeGreaterThan(600);
    expect(body.textBytes).toBe(Buffer.byteLength(body.text));
    expect(body.textChars).toBeGreaterThan(600);
    expect(body.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("M4e-3, K-02: the text is cut at 60,000 bytes, and the answer says so", async () => {
    const long = `<html><head><title>A long report</title></head><body>${"<p>The council counted the riders on the new lane each morning for a year.</p>".repeat(1200)}</body></html>`;
    const answer = await post(serving(reply(200, long)), { locator: "https://news.example/long" });
    expect(answer.body).toMatchObject({ read: true, cut: true });
    expect((answer.body as { textBytes: number }).textBytes).toBeLessThanOrEqual(60_000);
  });

  const notRead: { name: string; answer: FakeReply | ((url: URL, call: number) => FakeReply); reason: string; tries?: number }[] = [
    { name: "a preview", answer: reply(200, page("preview.html")), reason: "preview" },
    { name: "a sign-in page", answer: reply(200, page("sign-in.html")), reason: "sign_in" },
    { name: "an empty page", answer: reply(200, page("empty.html")), reason: "too_little_text" },
    { name: "a dead link", answer: reply(404, "<p>Not here.</p>"), reason: "dead_link" },
    { name: "a 403", answer: reply(403, "<p>No.</p>"), reason: "blocked" },
    { name: "a server error", answer: reply(503, "<p>Down.</p>"), reason: "server_error", tries: 2 },
    { name: "a body over the size limit", answer: reply(200, "<p>Big.</p>", { "content-length": String(11 * 1024 * 1024) }), reason: "too_big" },
  ];
  for (const { name, answer, reason, tries } of notRead) {
    test(`M4e-3, K-02: ${name} isn't read, and answers ${reason} with the same addresses`, async () => {
      const net = serving(answer);
      const result = await post(net, { locator: "https://news.example/story" });
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ read: false, reason, locator: "https://news.example/story", finalUrl: "https://news.example/story" });
      expect(typeof result.body.detail).toBe("string");
      // A page that wasn't read gives no text, so nothing unread ever reaches a model.
      expect(result.body).not.toHaveProperty("text");
      if (tries) {
        expect(result.body.tries).toBe(tries);
        expect(net.connect.calls).toHaveLength(tries);
      }
    });
  }

  test("M4e-3, K-02: a name that doesn't exist is a dead link after one more try", async () => {
    const net = fakeNetwork({}, () => reply(200, page("article.html")));
    expect((await post(net, { locator: "https://gone.example/story" })).body).toMatchObject({ read: false, reason: "dead_link", tries: 2 });
  });

  test("M4e-3, K-02: a PDF from app/eval/pages is turned into text by the PDF child and read", async () => {
    const pdf = readFileSync(new URL("../../../eval/pages/library-trial.pdf", import.meta.url));
    const net = serving({ status: 200, headers: { "content-type": "application/pdf" }, chunks: [new Uint8Array(pdf)] });
    const answer = await post(net, { locator: "https://news.example/report.pdf" });
    expect(answer.body).toMatchObject({ read: true, contentType: "application/pdf", bytes: pdf.length });
    expect((answer.body as { text: string }).text.length).toBeGreaterThan(600);
  }, 30_000);

  test("M4e-3, K-02: a PDF the child can't open answers unsupported_kind", async () => {
    const net = serving({ status: 200, headers: { "content-type": "application/pdf" }, chunks: [new TextEncoder().encode("%PDF-1.7 this is not really a PDF")] });
    expect((await post(net, { locator: "https://news.example/broken.pdf" })).body).toMatchObject({ read: false, reason: "unsupported_kind" });
  }, 30_000);
});

describe("PDF children at once", () => {
  const pdf = { status: 200, headers: { "content-type": "application/pdf" }, chunks: [new TextEncoder().encode("%PDF-1.7 a pretend PDF")] };
  const text = "The council counted the riders on the new lane each morning for a year. ".repeat(20);

  /** A converter that counts how many run at once and finishes only when the test says. */
  function heldConverter() {
    const state = { running: 0, most: 0, started: 0, release: [] as (() => void)[] };
    const convert = async () => {
      state.running += 1;
      state.started += 1;
      state.most = Math.max(state.most, state.running);
      await new Promise<void>((resolve) => state.release.push(resolve));
      state.running -= 1;
      return text;
    };
    return { state, convert };
  }

  async function until(check: () => boolean) {
    for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  test(`M4e-3, K-02: at most ${MAX_PDF_CHILDREN_AT_ONCE} PDF children run at once, and the others wait their turn and are read`, async () => {
    const { state, convert } = heldConverter();
    const app = buildFetcher({ network: serving(pdf), clock: steppingClock(), pdfToText: convert });
    try {
      const answers = Array.from({ length: 6 }, (_, i) =>
        app.inject({ method: "POST", url: "/read", headers: { "content-type": "application/json" }, payload: JSON.stringify({ locator: `https://news.example/${i}.pdf` }) }),
      );
      await until(() => state.started === MAX_PDF_CHILDREN_AT_ONCE);
      // Give any extra start the chance to happen before checking it didn't.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(state.running).toBe(MAX_PDF_CHILDREN_AT_ONCE);
      while (state.started < 6 || state.release.length > 0) {
        await until(() => state.release.length > 0);
        state.release.shift()?.();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const bodies = (await Promise.all(answers)).map((answer) => answer.json());
      expect(bodies.every((body) => body.read === true)).toBe(true);
      expect(state.most).toBe(MAX_PDF_CHILDREN_AT_ONCE);
    } finally {
      await app.close();
    }
  });

  test("M4e-3, K-02: a PDF that waits past the time limit for its turn answers timeout, as a slow read does", async () => {
    const { state, convert } = heldConverter();
    const app = buildFetcher({ network: serving(pdf), clock: steppingClock(), pdfToText: convert, pdfWaitMs: 100 });
    try {
      const ask = (i: number) => app.inject({ method: "POST", url: "/read", headers: { "content-type": "application/json" }, payload: JSON.stringify({ locator: `https://news.example/${i}.pdf` }) });
      const busy = Array.from({ length: MAX_PDF_CHILDREN_AT_ONCE }, (_, i) => ask(i));
      await until(() => state.started === MAX_PDF_CHILDREN_AT_ONCE);
      const late = await ask(99);
      expect(late.json()).toMatchObject({ read: false, reason: "timeout", locator: "https://news.example/99.pdf" });
      expect(state.started).toBe(MAX_PDF_CHILDREN_AT_ONCE);
      for (const release of state.release) release();
      expect((await Promise.all(busy)).map((answer) => answer.json().read)).toEqual(Array(MAX_PDF_CHILDREN_AT_ONCE).fill(true));
    } finally {
      await app.close();
    }
  });
});

describe("reads at once", () => {
  /** A network whose connections each wait until the test lets them go, counting how many wait at once. */
  function heldNetwork() {
    const inner = serving(reply(200, page("article.html")));
    const state = { waiting: 0, most: 0, started: 0, release: [] as (() => void)[] };
    const net: Network = {
      ...inner,
      async connect(url, pinned, signal) {
        state.waiting += 1;
        state.started += 1;
        state.most = Math.max(state.most, state.waiting);
        await new Promise<void>((resolve) => state.release.push(resolve));
        state.waiting -= 1;
        return inner.connect(url, pinned, signal);
      },
    };
    return { state, net };
  }

  async function until(check: () => boolean) {
    for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  const ask = (app: ReturnType<typeof buildFetcher>, i: number) =>
    app.inject({ method: "POST", url: "/read", headers: { "content-type": "application/json" }, payload: JSON.stringify({ locator: `https://news.example/${i}` }) });

  test("M4e-3, K-02: the limit and its wait fit the service: 3 reads at once, and a wait that leaves a read's worst case inside the 2-minute request", () => {
    expect(MAX_READS_AT_ONCE).toBe(3);
    // Two tries of 20 s, a wait of 20 s for a PDF child, and 20 s in it.
    expect(READ_WAIT_MS + 2 * 20_000 + 20_000 + 20_000).toBeLessThan(120_000);
  });

  test(`M4e-3, K-02: at most ${MAX_READS_AT_ONCE} reads run at once in one fetcher, and the others wait their turn and are read`, async () => {
    const { state, net } = heldNetwork();
    const app = buildFetcher({ network: net, clock: steppingClock() });
    try {
      const answers = Array.from({ length: 8 }, (_, i) => ask(app, i));
      await until(() => state.started === MAX_READS_AT_ONCE);
      // Give any extra start the chance to happen before checking it didn't.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(state.started).toBe(MAX_READS_AT_ONCE);
      while (state.started < 8 || state.release.length > 0) {
        await until(() => state.release.length > 0);
        state.release.shift()?.();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const bodies = (await Promise.all(answers)).map((answer) => answer.json());
      expect(bodies.every((body) => body.read === true)).toBe(true);
      expect(state.most).toBe(MAX_READS_AT_ONCE);
    } finally {
      await app.close();
    }
  });

  test("M4e-3, K-02: a read that waits past its limit for its turn answers timeout and opens nothing", async () => {
    const { state, net } = heldNetwork();
    const app = buildFetcher({ network: net, clock: steppingClock(), readWaitMs: 100 });
    try {
      const busy = Array.from({ length: MAX_READS_AT_ONCE }, (_, i) => ask(app, i));
      await until(() => state.started === MAX_READS_AT_ONCE);
      const late = await ask(app, 99);
      expect(late.json()).toMatchObject({ read: false, reason: "timeout", locator: "https://news.example/99", status: null, tries: 0 });
      expect(late.json()).not.toHaveProperty("text");
      expect(state.started).toBe(MAX_READS_AT_ONCE);
      for (const release of state.release) release();
      expect((await Promise.all(busy)).map((answer) => answer.json().read)).toEqual(Array(MAX_READS_AT_ONCE).fill(true));
    } finally {
      await app.close();
    }
  });
});

describe("what the route refuses", () => {
  const net = serving(reply(200, page("article.html")));
  afterAll(() => expect(net.connect.calls).toEqual([]));

  test("M4e-3, K-02: a link over 2,000 characters answers 400", async () => {
    const locator = `https://news.example/${"a".repeat(2000)}`;
    expect(await post(net, { locator })).toEqual({ status: 400, body: { reason: "invalid" } });
  });

  test("M4e-3, K-02: a body over 4 KB answers 400", async () => {
    expect(await post(net, { locator: "https://news.example/story", padding: "x".repeat(4096) })).toEqual({ status: 400, body: { reason: "invalid" } });
  });

  test.each([
    ["no locator", {}],
    ["a locator that isn't text", { locator: 42 }],
    ["a body that isn't an object", ["https://news.example/story"]],
  ])("M4e-3, K-02: %s answers 400", async (_name, body) => {
    expect(await post(net, body)).toEqual({ status: 400, body: { reason: "invalid" } });
  });

  test("M4e-3, K-02: a body that isn't JSON answers 400", async () => {
    expect(await post(net, null, { raw: "locator=https://news.example/story", contentType: "application/x-www-form-urlencoded" })).toEqual({ status: 400, body: { reason: "invalid" } });
    expect(await post(net, null, { raw: "{not json" })).toEqual({ status: 400, body: { reason: "invalid" } });
  });

  test("M4e-3, K-02: GET /health answers ok, and nothing else is served", async () => {
    const app = buildFetcher({ network: net, clock: steppingClock() });
    try {
      expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
      expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(404);
      expect((await app.inject({ method: "GET", url: "/read" })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
