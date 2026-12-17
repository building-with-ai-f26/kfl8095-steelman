// A page that says it isn't free to read, and holds the whole article (K-02).
// The first run with real models (December 16) turned two full articles away
// as previews, because their metadata describes the subscription and not the
// page. Such a page is read only when it also states how many words the
// article has and holds that many. Anything less stays turned away: a preview
// judged as the article is worse than an article turned away.

import { describe, expect, test } from "vitest";
import { fetchSource } from "../../src/ai/fetch-source.ts";
import { readSource } from "../../src/ai/reading.ts";
import { fakeNetwork, steppingClock } from "./fake-network.ts";

const SENTENCE = "The invented harbour town counted its boats again this spring, and the keeper wrote each number in a book.";
/** Paragraphs of invented text with this many words in all. */
function story(words: number): string {
  const all = Array.from({ length: Math.ceil(words / 19) }, () => SENTENCE.split(" ")).flat().slice(0, words);
  const paragraphs: string[] = [];
  for (let k = 0; k < all.length; k += 57) paragraphs.push(`<p>${all.slice(k, k + 57).join(" ")}</p>`);
  return paragraphs.join("");
}

const NOT_FREE = '<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script>';
const STATES = (words: number | string) => `<script>window.page = {"headline":"Boats","wordCount":${words},"section":"Town"};</script>`;

async function read(head: string, article: string) {
  const html = `<!doctype html><html><head><title>Boats</title>${head}</head><body><article><h1>Boats</h1>${article}</article></body></html>`;
  const net = fakeNetwork({ "courier.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, chunks: [new TextEncoder().encode(html)] }));
  return readSource(await fetchSource("https://courier.example/boats", net, steppingClock()));
}

const PREVIEW = { read: false, reason: "preview" };

describe("a page that says it isn't free and holds the whole article", () => {
  test("K-02: it is read when it states the article's length and holds that many words", async () => {
    expect(await read(NOT_FREE + STATES(1000), story(985))).toMatchObject({ read: true });
    expect(await read(NOT_FREE + STATES('"1000"'), story(1000))).toMatchObject({ read: true });
    expect(await read('<meta property="article:content_tier" content="metered">' + STATES(1000), story(1000))).toMatchObject({ read: true });
  });

  test("K-02: it is read when its metadata states the length, or when a page's data holds it with escaped quotation marks", async () => {
    expect(await read('<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false,"wordCount":1000}</script>', story(1000))).toMatchObject({ read: true });
    expect(await read(`${NOT_FREE}<script>push("{\\"wordCount\\":1000}")</script>`, story(1000))).toMatchObject({ read: true });
  });
});

describe("a page that says it isn't free and may hold only a preview", () => {
  test("K-02: it is turned away when it states no length, however long its text is", async () => {
    expect(await read(NOT_FREE, story(3000))).toMatchObject(PREVIEW);
    expect(await read(NOT_FREE + STATES(0), story(3000))).toMatchObject(PREVIEW);
  });

  test("K-02: it is turned away when it holds less than nine tenths of the words it states", async () => {
    expect(await read(NOT_FREE + STATES(1000), story(200))).toMatchObject(PREVIEW);
    expect(await read(NOT_FREE + STATES(1000), story(880))).toMatchObject(PREVIEW);
  });

  test("K-02: a preview isn't filled up by offers to subscribe or by short lines such as links", async () => {
    const offers = Array.from({ length: 30 }, () => "<p>Subscribe today and you will read every story that our reporters write about the harbour and its boats.</p>").join("");
    const links = Array.from({ length: 200 }, () => "<p>More about the harbour and its boats</p>").join("");
    expect(await read(NOT_FREE + STATES(1000), story(450) + offers + links)).toMatchObject(PREVIEW);
  });

  test("K-02: it is turned away when it holds far more than it states, because other stories may fill the gap", async () => {
    expect(await read(NOT_FREE + STATES(1000), story(1500))).toMatchObject(PREVIEW);
  });

  test("K-02: the longest length counts when a page states several, so a short story beside it can't stand in for it", async () => {
    expect(await read(NOT_FREE + STATES(1000) + STATES(2500), story(1000))).toMatchObject(PREVIEW);
  });

  test("K-02: it is turned away when the stated length is short, because it may be the preview's own", async () => {
    expect(await read(NOT_FREE + STATES(300), story(300))).toMatchObject(PREVIEW);
    expect(await read(NOT_FREE + STATES(700), story(700))).toMatchObject(PREVIEW);
  });

  test("K-02: it is turned away when its own text says that the rest is for subscribers", async () => {
    for (const wall of ["This article is for subscribers only.", "Subscribe to continue reading.", "To keep reading, create a free account.", "Already a subscriber? Sign in."]) {
      expect(await read(NOT_FREE + STATES(1000), `${story(1000)}<p>${wall}</p>`), wall).toMatchObject(PREVIEW);
    }
  });

  test("K-02: a length written in the article's own text doesn't count, because only the page's data states it", async () => {
    expect(await read(NOT_FREE, `${story(1000)}<p>"wordCount":1000</p>`)).toMatchObject(PREVIEW);
  });
});
