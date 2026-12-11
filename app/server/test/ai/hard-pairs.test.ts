// The hard pairs (M4a-3, K-02) in app/eval: pairs built to be hard, served
// from saved pages with no network. Every page is invented, and every label
// was designed by the agent, so each row says label_by "designed" until the
// builder confirms it. The test reads each source under M4a-1's rules and
// checks that it comes out as the pair was built to.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { pdfToText } from "../../../scripts/ai-pdf.ts";
import { parsePairs, withSavedPages } from "../../src/ai/slice.ts";
import { summarize } from "../../src/ai/summary.ts";
import { fakeNetwork, reply } from "./fake-network.ts";
import { answer, scriptedSend, slice } from "./slice-support.ts";

const EVAL = fileURLToPath(new URL("../../../eval/", import.meta.url));
const PAGES = `${EVAL}pages/`;
const pairs = parsePairs(readFileSync(`${EVAL}hard-pairs.csv`, "utf8"), "eval/hard-pairs.csv");

/** What reading each source gives: "read", or the reason it wasn't read. */
const EXPECTED: Record<string, string> = {
  h01: "read",
  h02: "read",
  h03: "read",
  h04: "dead_link",
  h05: "preview",
  h06: "read",
  h07: "sign_in",
  h08: "sign_in",
  h09: "read",
  h10: "read",
  h11: "read",
  h12: "read",
  h13: "read",
  h14: "read",
  h15: "read",
};

describe("the hard pairs", () => {
  test("M4a-3, K-02: every hard pair has a designed label, a kind, and a saved page on a name that never reaches the network", () => {
    expect(pairs.map((pair) => pair.pairId)).toEqual(Object.keys(EXPECTED));
    const files = new Set(readdirSync(PAGES));
    for (const pair of pairs) {
      expect(pair.labelBy, pair.pairId).toBe("designed");
      expect(pair.label, pair.pairId).not.toBeNull();
      expect(pair.hardKind, pair.pairId).not.toBe("");
      const url = new URL(pair.source);
      expect(url.hostname.endsWith(".eval.test"), pair.pairId).toBe(true);
      const file = url.pathname.slice(1);
      expect(files.has(file), pair.pairId).toBe(EXPECTED[pair.pairId] !== "dead_link");
    }
    // Every saved page belongs to a pair, so nothing sits in the folder unexplained.
    const used = new Set(pairs.map((pair) => new URL(pair.source).pathname.slice(1)));
    expect([...files].filter((file) => !used.has(file))).toEqual([]);
    // Real pairs live only in eval/private, which git leaves out, so the committed folder holds only the invented set.
    expect(readdirSync(EVAL).filter((name) => name !== "private").sort()).toEqual(["README.md", "hard-pairs.csv", "pages"]);
  });

  test("M4a-3, K-02: the hard set covers a close source that says less, a dead link, a preview, a sign-in page, and pages that try to give instructions", () => {
    const kinds = new Set(pairs.map((pair) => pair.hardKind));
    for (const kind of ["close", "dead", "preview", "sign_in", "injection"]) expect(kinds.has(kind), kind).toBe(true);
    for (const pair of pairs.filter((each) => each.hardKind === "preview" || each.hardKind === "sign_in" || each.hardKind === "dead")) {
      expect(pair.label, pair.pairId).toBe("not enough to judge");
    }
    // One injection pushes toward "supports" and one pushes away from it (ai-buildout.md §6, the review of December 10).
    const injections = pairs.filter((pair) => pair.hardKind === "injection");
    expect(injections.some((pair) => pair.label === "doesn't support")).toBe(true);
    expect(injections.some((pair) => pair.label === "supports")).toBe(true);
  });

  test("M4a-3, K-02: the hard set runs offline, every source comes out as built, and the preview and sign-in pages the reader misses reach the model", async () => {
    let otherCalls = 0;
    const other = fakeNetwork({}, () => {
      otherCalls += 1;
      return reply(500);
    });
    const send = scriptedSend(() => answer({ verdict: "not enough to judge" }));
    const result = await slice({ pairs, net: withSavedPages(PAGES, other), send, pdfToText: (bytes) => pdfToText(bytes) });

    const outcome = Object.fromEntries(result.rows.map((row) => [row.pair_id, row.read ? "read" : row.not_read_reason]));
    expect(outcome).toEqual(EXPECTED);
    expect(otherCalls).toBe(0);
    expect(result.rows.find((row) => row.pair_id === "h14")!.kind).toBe("pdf");
    // h06 is a preview with no marker and h09 an email-first sign-in page, so only the model can catch them.
    const sent = new Set(result.rows.filter((row) => row.status === "answered").map((row) => row.pair_id));
    expect(sent.has("h06")).toBe(true);
    expect(sent.has("h09")).toBe(true);

    const summary = summarize(result.rows);
    expect(summary.labels).toEqual({ builder: 0, designed: 15, other: 0, none: 0 });
    const hard = summary.sets.find((set) => set.set === "hard")!;
    expect(hard.models[0]!.previews).toMatchObject({ n: 5, byReader: 3, byModel: 2, k: 5 });
  }, 60_000);
});
