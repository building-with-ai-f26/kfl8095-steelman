// The reading rule (M4a-1, K-02): whether a page's text is enough to judge.
// Saved pages of each kind are served from a pretend network and read the
// whole way through, from the fetch to the saved text and its hash.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { fetchSource } from "../../src/ai/fetch-source.ts";
import { MAX_TEXT_BYTES, MIN_TEXT_CHARS } from "../../src/ai/limits.ts";
import { decodeBody, readSource } from "../../src/ai/reading.ts";
import { fakeNetwork, reply, steppingClock } from "./fake-network.ts";

const saved = (name: string) => readFileSync(new URL(`./fixtures/pages/${name}`, import.meta.url), "utf8");

async function readPage(url: string, body: string | Uint8Array, contentType = "text/html; charset=utf-8", options: Parameters<typeof readSource>[1] = {}) {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const net = fakeNetwork({ [new URL(url).hostname]: ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": contentType }, chunks: [bytes] }));
  return readSource(await fetchSource(url, net, steppingClock()), options);
}

describe("saved pages of each kind", () => {
  test("M4a-1, K-02: a full article is read, and its hash is the hash of exactly the saved text", async () => {
    const result = await readPage("https://ledger.example/2026/speed-limits", saved("article.html"));
    expect(result.read).toBe(true);
    if (!result.read) return;
    expect(result.sha256).toBe(createHash("sha256").update(result.text, "utf8").digest("hex"));
    expect(result.text.startsWith("Lower Speed Limits in Three Invented Districts\n")).toBe(true);
    expect(result.text).toContain("Road injuries fell by a third in one district last year");
    expect(result.text).not.toContain("Subscribe");
    expect(result.text).not.toContain("bake sale");
    expect(result.text).not.toContain("made_up_counter");
    expect(result.textBytes).toBe(new TextEncoder().encode(result.text).length);
    expect(result.cut).toBe(false);
  });

  test("M4a-1, K-02: a page that holds only a preview is not read, as a preview", async () => {
    const result = await readPage("https://courier.example/harbour-survey", saved("preview.html"));
    expect(result).toMatchObject({ read: false, reason: "preview" });
    // The text is still saved, so the call can be checked by hand.
    if (!result.read) expect(result.text).toContain("invented harbour town");
  });

  test("M4a-1, K-02: a sign-in page is not read, as a sign-in page", async () => {
    expect(await readPage("https://journal.example/story/41", saved("sign-in.html"))).toMatchObject({ read: false, reason: "sign_in" });
  });

  test("M4a-1, K-02: a page served at a login address is a sign-in page, whatever it holds", async () => {
    expect(await readPage("https://journal.example/account/login?next=/story/41", saved("article.html"))).toMatchObject({ read: false, reason: "sign_in" });
    expect(await readPage("https://accounts.google.com/v3/signin/identifier", saved("article.html"))).toMatchObject({ read: false, reason: "sign_in" });
  });

  test("M4a-1, K-02: a page with almost no text is not read, and its little text is still saved", async () => {
    const result = await readPage("https://dashboard.example/report", saved("empty.html"));
    expect(result).toMatchObject({ read: false, reason: "too_little_text" });
    if (!result.read) {
      expect(result.text).toContain("Loading the report.");
      expect(result.text.length).toBeLessThan(MIN_TEXT_CHARS);
    }
  });

  test("M4a-1, K-02: a dead link, a refused address, and a site that turns readers away each keep their reason", async () => {
    const dead = fakeNetwork({ "old.example": ["93.184.215.14"] }, () => reply(404, "<p>Not found.</p>"));
    expect(await readSource(await fetchSource("https://old.example/x", dead, steppingClock()))).toMatchObject({ read: false, reason: "dead_link" });
    const none = fakeNetwork({}, () => reply(200));
    expect(await readSource(await fetchSource("Smith 2020, p. 4", none, steppingClock()))).toMatchObject({ read: false, reason: "no_link" });
    expect(await readSource(await fetchSource("http://169.254.169.254/", none, steppingClock()))).toMatchObject({ read: false, reason: "address_refused" });
  });

  test("M4a-1, K-02: plain text is read as it is", async () => {
    const words = "An invented plain text report says the ferry ran on time on most days of the year. ".repeat(12);
    expect(await readPage("https://files.example/report.txt", words, "text/plain")).toMatchObject({ read: true });
  });
});

describe("PDFs", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 an invented file");

  test("M4a-1, K-02: a PDF with no converter is a kind the reader can't open", async () => {
    expect(await readPage("https://papers.example/a.pdf", pdf, "application/pdf")).toMatchObject({ read: false, reason: "unsupported_kind" });
  });

  test("M4a-1, K-02: a PDF whose converter finds almost no text has no text layer", async () => {
    expect(await readPage("https://papers.example/a.pdf", pdf, "application/pdf", { pdfToText: async () => "Figure 1" })).toMatchObject({ read: false, reason: "no_text_layer" });
  });

  test("M4a-1, K-02: a PDF with a text layer is read", async () => {
    const text = "An invented paper finds that the ferry ran on time on most days of the year. ".repeat(12);
    expect(await readPage("https://papers.example/a.pdf", pdf, "application/pdf", { pdfToText: async () => text })).toMatchObject({ read: true });
  });
});

describe("decoding and the saved text's size", () => {
  test("M4a-1, K-02: the character set comes from the header, else from the page's meta tag", () => {
    const latin1 = new Uint8Array([...new TextEncoder().encode('<meta charset="iso-8859-1"><p>caf'), 0xe9, ...new TextEncoder().encode("</p>")]);
    expect(decodeBody(latin1, "text/html")).toContain("café");
    expect(decodeBody(latin1, "text/html; charset=windows-1252")).toContain("café");
    expect(decodeBody(new TextEncoder().encode("<p>café</p>"), "text/html")).toContain("café");
    expect(decodeBody(new TextEncoder().encode("<p>café</p>"), "text/html; charset=not-a-charset")).toContain("café");
  });

  test("M4a-1, K-02: a page of 60,000 emoji is cut to the byte limit on a character boundary", async () => {
    const result = await readPage("https://emoji.example/", `<p>${"\u{1F600}".repeat(60_000)}</p>`);
    expect(result.read).toBe(true);
    if (!result.read) return;
    const bytes = new TextEncoder().encode(result.text);
    expect(bytes.length).toBeLessThanOrEqual(MAX_TEXT_BYTES);
    expect(result.cut).toBe(true);
    expect(result.text).not.toContain("�");
    expect([...result.text].every((char) => char === "\u{1F600}")).toBe(true);
    expect(result.sha256).toBe(createHash("sha256").update(result.text, "utf8").digest("hex"));
  });
});
