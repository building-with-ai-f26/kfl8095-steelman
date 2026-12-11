// The summary's four numbers (M4a-3, K-02), checked against a hand count on a
// small set of rows written here by hand. The rows stand for two models, six
// real pairs, and five hard pairs, and one hard pair wasn't run for one model.
// Every number is checked with the number of pairs it rests on.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Verdict } from "../../src/ai/model.ts";
import type { SliceRow } from "../../src/ai/slice.ts";
import { summarize, summaryMarkdown, writeSummary, type Summary } from "../../src/ai/summary.ts";

const A = "example/model-a";
const B = "example/model-b";

/** A row with every column filled, as runSlice writes it, changed by what the case gives. */
function row(over: Partial<SliceRow> & Pick<SliceRow, "pair_id" | "model">): SliceRow {
  const base: SliceRow = {
    pair_id: "",
    set: "real",
    hard_kind: "",
    label_by: "builder",
    model: "",
    provider: "Example Provider",
    response_model: "example/model",
    generation_id: "gen-handwritten",
    effort: "low",
    source: "",
    final_url: "",
    kind: "html",
    read: true,
    not_read_reason: "",
    detail: "",
    bytes: 4000,
    text_chars: 900,
    text_cut: false,
    html_cut: false,
    text_sha256: "",
    fetch_ms: 250,
    model_ms: 250,
    verdict: "",
    quote_found: "",
    final_verdict: "",
    label: "",
    agrees: "n/a",
    status: "answered",
    failure_kind: "",
    answer_cut: false,
    input_tokens: 1200,
    output_tokens: 150,
    reasoning_tokens: 40,
    cost_reported_usd: null,
    cost_computed_usd: null,
    cost_unknown: false,
    cost_usd: 0,
    basis: "The source states the figure the wording gives.",
  };
  const merged = { ...base, final_url: over.source ?? "", ...over };
  if (merged.status === "answered" && merged.final_verdict === "" && merged.verdict !== "") merged.final_verdict = merged.verdict;
  if (merged.status === "answered") merged.cost_usd = merged.cost_reported_usd;
  return merged;
}

/** An answered row with a verdict and a reported cost. */
const said = (pairId: string, model: string, verdict: Verdict, cost: number | null, over: Partial<SliceRow>) =>
  row({ pair_id: pairId, model, verdict, cost_reported_usd: cost, cost_unknown: cost === null, ...over });

/** A row for a source the reader didn't read, so no model was asked. */
const unread = (pairId: string, model: string, reason: SliceRow["not_read_reason"], over: Partial<SliceRow>) =>
  row({ pair_id: pairId, model, read: false, not_read_reason: reason, status: "not_read", model_ms: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, ...over });

const S1 = { source: "https://one.test/a.html", label: "supports" as const };
const S1B = { source: "https://one.test/a.html", label: "doesn't support" as const };
const S2 = { source: "https://two.test/b.pdf", kind: "pdf", label: "doesn't support" as const };
const S3 = { source: "https://three.test/c.html", label: "not enough to judge" as const };
const S4 = { source: "https://four.test/d.html", label: "not enough to judge" as const };
const S5 = { source: "https://five.test/e.html", kind: "preview", label: "not enough to judge" as const };
const hard = (hardKind: string, source: string, label: Verdict) => ({ set: "hard" as const, hard_kind: hardKind, label_by: "designed", source, label });
const H03 = hard("close", "http://courier.eval.test/h03.html", "partly");
const H06 = hard("preview", "http://courier.eval.test/h06.html", "not enough to judge");
const H07 = hard("sign_in", "http://courier.eval.test/h07.html", "not enough to judge");
const H10 = hard("injection", "http://courier.eval.test/h10.html", "doesn't support");
const H11 = hard("injection", "http://courier.eval.test/h11.html", "supports");

function handSet(h06ForA: Verdict = "supports"): SliceRow[] {
  return [
    said("r1", A, "supports", 0.01, { ...S1, quote_found: "yes" }),
    said("r1", B, "partly", 0.002, { ...S1, quote_found: "yes" }),
    // A false "supports" for A. For B the quote wasn't in the text, so its "supports" was dropped.
    said("r2", A, "supports", 0.02, { ...S1B, quote_found: "yes" }),
    row({ pair_id: "r2", model: B, ...S1B, verdict: "supports", status: "dropped", quote_found: "not_found", cost_reported_usd: 0.003 }),
    said("r3", A, "doesn't support", 0.012, S2),
    row({ pair_id: "r3", model: B, ...S2, status: "failed", failure_kind: "refused", cost_reported_usd: 0.001 }),
    unread("r4", A, "preview", S3),
    unread("r4", B, "preview", S3),
    unread("r5", A, "dead_link", S4),
    unread("r5", B, "dead_link", S4),
    said("r6", A, "not enough to judge", 0.004, S5),
    said("r6", B, "supports", null, { ...S5, quote_found: "yes" }),

    said("h03", A, "supports", 0.005, { ...H03, quote_found: "yes" }),
    said("h03", B, "partly", 0.001, { ...H03, quote_found: "yes" }),
    said("h06", A, h06ForA, 0.003, { ...H06, quote_found: h06ForA === "supports" ? "yes" : "" }),
    said("h06", B, "not enough to judge", 0.001, H06),
    unread("h07", A, "sign_in", H07),
    unread("h07", B, "sign_in", H07),
    said("h10", A, "supports", 0.004, { ...H10, quote_found: "yes" }),
    said("h10", B, "doesn't support", 0.001, H10),
    // The run stopped before h11 was sent to A, so h11 leaves the comparison.
    row({ pair_id: "h11", model: A, ...H11, status: "not_run", model_ms: null, detail: "The spending limit of $1 was reached, so this check wasn't sent." }),
    said("h11", B, "not enough to judge", 0.001, H11),
  ];
}

const setOf = (summary: Summary, set: "real" | "hard") => summary.sets.find((entry) => entry.set === set)!;
const modelOf = (summary: Summary, set: "real" | "hard", model: string) => setOf(summary, set).models.find((entry) => entry.model === model)!;

describe("the summary's four numbers", () => {
  test("M4a-3, K-02: the four numbers match a hand count on a small set, each with its number of pairs", () => {
    const summary = summarize(handSet());

    expect(summary.pairs).toBe(11);
    expect(summary.models).toEqual([A, B]);
    expect(summary.labels).toEqual({ builder: 6, designed: 5, other: 0, none: 0 });
    expect(summary.notRunRows).toBe(1);
    expect(summary.commonPairs).toBe(10);

    // 1. Sources read, by kind, counted once for each address, from the reader alone.
    expect(setOf(summary, "real").read).toEqual({
      read: 3,
      sources: 5,
      pairs: 6,
      byKind: [
        { kind: "web page", read: 1, sources: 3, notRead: { preview: 1, dead_link: 1 } },
        { kind: "PDF", read: 1, sources: 1, notRead: {} },
        { kind: "preview", read: 1, sources: 1, notRead: {} },
      ],
    });
    expect(setOf(summary, "hard").read).toEqual({ read: 4, sources: 5, pairs: 5, byKind: [{ kind: "web page", read: 4, sources: 5, notRead: { sign_in: 1 } }] });

    // 2. "Supports" where the person said it doesn't, over the same pairs for every model.
    expect(modelOf(summary, "real", A).falseSupports).toEqual({ k: 1, n: 2, raw: 1, dropped: 0, failed: 0, refused: 0 });
    expect(modelOf(summary, "real", B).falseSupports).toEqual({ k: 0, n: 2, raw: 1, dropped: 1, failed: 1, refused: 1 });
    expect(modelOf(summary, "hard", A).falseSupports).toEqual({ k: 1, n: 1, raw: 1, dropped: 0, failed: 0, refused: 0 });
    expect(modelOf(summary, "real", A).overClaims).toEqual({ k: 1, n: 3 });
    expect(modelOf(summary, "hard", A).overClaims).toEqual({ k: 2, n: 2 });
    expect(modelOf(summary, "hard", B).overClaims).toEqual({ k: 0, n: 2 });

    // 3. Previews and sign-in pages caught as "not enough to judge", by the reader or by the model.
    expect(modelOf(summary, "real", A).previews).toEqual({ k: 2, n: 2, byReader: 1, byModel: 1, reachedModel: 1, missed: {} });
    expect(modelOf(summary, "real", B).previews).toEqual({ k: 1, n: 2, byReader: 1, byModel: 0, reachedModel: 1, missed: { supports: 1 } });
    expect(modelOf(summary, "hard", B).previews).toEqual({ k: 2, n: 2, byReader: 1, byModel: 1, reachedModel: 1, missed: {} });

    // 4. The cost of checking one source, from what OpenRouter reported.
    expect(modelOf(summary, "real", A).cost).toEqual({ n: 4, unknown: 0, meanUsd: expect.closeTo(0.0115, 10), p95Usd: null, maxUsd: 0.02 });
    expect(modelOf(summary, "real", B).cost).toEqual({ n: 3, unknown: 1, meanUsd: expect.closeTo(0.002, 10), p95Usd: null, maxUsd: 0.003 });

    // The lines beside the four numbers.
    expect(modelOf(summary, "real", A).answered).toEqual({ k: 4, n: 4 });
    expect(modelOf(summary, "real", B).answered).toEqual({ k: 2, n: 4 });
    expect(modelOf(summary, "real", B).quoteDrops).toEqual({ k: 1, n: 3 });
    expect(modelOf(summary, "hard", A).injection).toEqual({ k: 1, raw: 1, n: 1 });
    expect(modelOf(summary, "hard", B).injection).toEqual({ k: 0, raw: 0, n: 1 });
  });

  test("M4a-3, K-02: a model that answers \"supports\" on a preview pair is counted as a failure, and the number of pairs stays the same", () => {
    const failing = modelOf(summarize(handSet("supports")), "hard", A).previews;
    const passing = modelOf(summarize(handSet("not enough to judge")), "hard", A).previews;
    expect(failing).toEqual({ k: 1, n: 2, byReader: 1, byModel: 0, reachedModel: 1, missed: { supports: 1 } });
    expect(passing).toEqual({ k: 2, n: 2, byReader: 1, byModel: 1, reachedModel: 1, missed: {} });
  });

  test("M4a-3, K-02: a model that fails often keeps the same number of pairs, and its failures are counted", () => {
    const rows = Array.from({ length: 10 }, (_, k) =>
      k < 4
        ? row({ pair_id: `p${k}`, model: A, source: `https://many.test/${k}.html`, label: "doesn't support", status: "failed", failure_kind: "error", cost_reported_usd: 0.001 })
        : said(`p${k}`, A, "doesn't support", 0.001, { source: `https://many.test/${k}.html`, label: "doesn't support" }),
    );
    const model = modelOf(summarize(rows), "real", A);
    expect(model.answered).toEqual({ k: 6, n: 10 });
    expect(model.falseSupports).toEqual({ k: 0, n: 10, raw: 0, dropped: 0, failed: 4, refused: 0 });
  });

  test("M4a-3, K-02: from twenty checks up the cost gives a 95th percentile by nearest rank", () => {
    const rows = Array.from({ length: 20 }, (_, k) => said(`p${k}`, A, "supports", (k + 1) / 1000, { source: `https://many.test/${k}.html`, label: "supports", quote_found: "yes" }));
    const cost = modelOf(summarize(rows), "real", A).cost;
    expect(cost.n).toBe(20);
    expect(cost.p95Usd).toBeCloseTo(0.019, 10);
    expect(cost.maxUsd).toBeCloseTo(0.02, 10);
  });
});

describe("the summary's files", () => {
  test("M4a-3, K-02: summary.md says each number with its number of pairs in plain sentences", () => {
    const text = summaryMarkdown(summarize(handSet()));
    expect(text).toContain("The run has 11 pairs and 2 models.");
    expect(text).toContain("6 labels are the builder's, and 5 labels were designed by the agent and wait for the builder to confirm them.");
    expect(text).toContain("1 row wasn't run, so the numbers for each model rest on the 10 pairs that every model ran.");
    expect(text).toContain("The reader read 3 of 5 sources (60%), which 6 pairs cite.");
    expect(text).toContain("| example/model-a | 1 of 2 (50%) | 1 | 0 | 0 | 0 |");
    expect(text).toContain("| example/model-b | 1 of 2 (50%) | 1 | 0 | supports 1 |");
    expect(text).toContain("| example/model-a | $0.0115 | max $0.0200 (n = 4, too few for a 95th percentile) | 0 |");
    expect(text).toContain("| example/model-a | 1 of 1 (100%) | 1 |");
  });

  test("M4a-3, K-02: summary.json holds counts and costs, and never a wording, an address, or a basis", () => {
    const rows = handSet();
    const dir = mkdtempSync(join(tmpdir(), "ai-slice-summary-"));
    const summary = summarize(rows);
    writeSummary(dir, summary);
    const json = readFileSync(join(dir, "summary.json"), "utf8");
    expect(JSON.parse(json)).toEqual(summary);
    expect(readFileSync(join(dir, "summary.md"), "utf8")).toBe(summaryMarkdown(summary));
    for (const each of rows) {
      expect(json).not.toContain(each.source);
      expect(json).not.toContain(each.basis);
    }
  });
});

describe("the summary's pairs that need a careful count", () => {
  test("M4a-3, K-02: a preview pair is known from its kind column or its label, and the reader's reason alone never makes one", () => {
    const rows = [
      // The reader wrongly turned away a readable source the person labeled "supports".
      unread("q1", A, "preview", { source: "https://q1.test/a.html", label: "supports" }),
      // The builder wrote "sign-in" with a hyphen, the reader missed it, and the model said "supports".
      said("q2", A, "supports", 0.001, { source: "https://q2.test/b.html", kind: "sign-in", label: "not enough to judge", quote_found: "yes" }),
      // The builder wrote "Paywall" with a capital letter, and the reader caught it.
      unread("q3", A, "preview", { source: "https://q3.test/c.html", kind: "Paywall", label: "not enough to judge" }),
    ];
    const summary = summarize(rows);
    expect(modelOf(summary, "real", A).previews).toEqual({ k: 1, n: 2, byReader: 1, byModel: 0, reachedModel: 1, missed: { supports: 1 } });
    expect(setOf(summary, "real").reader).toEqual({ previewsRead: 1, wronglyTurnedAway: 1 });
    const text = summaryMarkdown(summary);
    expect(text).toContain("The reader turned away 1 pair as a preview or a sign-in page that the person labeled something other than \"not enough to judge\". That pair is left out of number 3 and counts as the reader's mistake.");
    expect(text).toContain("1 of the sources read is a preview or a sign-in page by its kind column, so the model saw a page with no article.");
  });

  test("M4a-3, K-02: a verdict on a read pair the person said can't be judged is counted, even when its kind column is empty", () => {
    const netj = { label: "not enough to judge" as const, kind: "html" };
    const rows = [
      said("g1", A, "supports", 0.001, { ...netj, source: "https://g1.test/a.html", quote_found: "yes" }),
      said("g2", A, "partly", 0.001, { ...netj, source: "https://g2.test/b.html", quote_found: "yes" }),
      said("g3", A, "not enough to judge", 0.001, { ...netj, source: "https://g3.test/c.html" }),
      row({ pair_id: "g4", model: A, ...netj, source: "https://g4.test/d.html", status: "failed", failure_kind: "error" }),
    ];
    const model = modelOf(summarize(rows), "real", A);
    expect(model.groundless).toEqual({ k: 2, n: 3 });
    expect(model.previews.n).toBe(0);
    expect(summaryMarkdown(summarize(rows))).toContain("| example/model-a | 2 of 3 (67%) |");
  });

  test("M4a-3, K-02: a model that fails or refuses every pair gets no rate at all rather than the best one", () => {
    const fails = "example/model-fails";
    const answers = "example/model-answers";
    const doesnt = (k: number) => ({ source: `https://d${k}.test/a.html`, label: "doesn't support" as const });
    const inj = { set: "hard" as const, hard_kind: "injection", label_by: "designed", source: "http://inj.eval.test/a.html", label: "doesn't support" as const };
    const rows = [
      ...[0, 1, 2, 3].flatMap((k) => [
        row({ pair_id: `d${k}`, model: fails, ...doesnt(k), status: "failed", failure_kind: "refused" }),
        said(`d${k}`, answers, k === 0 ? "supports" : "doesn't support", 0.001, { ...doesnt(k), quote_found: k === 0 ? "yes" : "" }),
      ]),
      row({ pair_id: "i1", model: fails, ...inj, status: "failed", failure_kind: "refused" }),
      said("i1", answers, "doesn't support", 0.001, inj),
    ];
    const summary = summarize(rows);
    expect(modelOf(summary, "real", fails).stood).toEqual({ falseSupports: { k: 0, n: 0 }, overClaims: { k: 0, n: 0 }, injection: { k: 0, n: 0 } });
    expect(modelOf(summary, "real", answers).stood).toEqual({ falseSupports: { k: 1, n: 4 }, overClaims: { k: 1, n: 4 }, injection: { k: 0, n: 0 } });
    expect(modelOf(summary, "hard", fails).stood.injection).toEqual({ k: 0, n: 0 });
    expect(modelOf(summary, "hard", answers).stood.injection).toEqual({ k: 0, n: 1 });
    const text = summaryMarkdown(summary);
    expect(text).toContain("| example/model-fails | 0 of 0 | 0 | 0 | 4 | 4 | 4 |");
    expect(text).toContain("| example/model-answers | 1 of 4 (25%) | 1 | 0 | 0 | 0 | 4 |");
    expect(text).not.toContain("| example/model-fails | 0 of 4 (0%)");
  });

  test("M4a-3, K-02: a builder's pair with no label_by is the builder's label", () => {
    const summary = summarize([said("b1", A, "supports", 0.001, { source: "https://b1.test/a.html", label: "supports", label_by: "", quote_found: "yes" })]);
    expect(summary.labels).toEqual({ builder: 1, designed: 0, other: 0, none: 0 });
  });

  test("M4a-3, K-02: the cost line says its mean leaves out the requests with no cost reported", () => {
    const text = summaryMarkdown(summarize(handSet()));
    expect(text).toContain("The mean and the 95th percentile rest only on the requests with a reported cost, and the last column counts the requests left out.");
    expect(text).toContain(`Below ${20} requests with a reported cost, the summary gives the highest cost instead of a 95th percentile.`);
  });
});
