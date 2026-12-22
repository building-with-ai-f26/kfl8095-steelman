import { describe, expect, test } from "vitest";
import type { JobView, VersionAi } from "@steelman/shared";
import { aiHint } from "../src/board/ai-words.ts";
import { shortDate } from "../src/when.ts";
import { cardLabel, outcomeSentence, refundNote, stepsOfJob } from "../src/jobs/words.ts";

// What a person reads when a draft with Search on finds no source and AI adds
// one without (K-02, K-03, K-04; the builder's decision of December 21): the
// finished card, the running card's steps, and the AI mark's hover. Each is
// one or more whole sentences, and the credits come from the job.

const job = (kind: "argument_draft" | "wording_draft", more: Partial<JobView>): JobView => ({
  job: "j1",
  kind,
  board: "b1",
  revision: null,
  state: "done",
  step: "write",
  endedReason: "no_citation",
  price: 6,
  paid: 1,
  withoutSources: true,
  createdAt: "2026-12-21T12:00:00.000Z",
  endedAt: "2026-12-21T12:01:00.000Z",
  ...more,
});

describe("the finished card", () => {
  test("K-02, K-04: it says that no source supports one, what AI added, what it cost, and what came back", () => {
    expect(outcomeSentence(job("argument_draft", {}))).toBe("AI found no source that supports a new argument, so it added one without sources. It cost 1 credit, and 5 came back.");
    expect(outcomeSentence(job("wording_draft", {}))).toBe("AI found no source that supports a clearer wording, so it added one without sources. It cost 1 credit, and 5 came back.");
  });

  test("K-02, K-04: when the search found no page it could read, it says that instead", () => {
    expect(outcomeSentence(job("argument_draft", { endedReason: "nothing_found" }))).toBe("AI found no page it could read, so it added an argument without sources. It cost 1 credit, and 5 came back.");
    expect(outcomeSentence(job("wording_draft", { endedReason: "nothing_found" }))).toBe("AI found no page it could read, so it added a wording without sources. It cost 1 credit, and 5 came back.");
  });

  test("K-04: the numbers are the job's own, and a draft that cost its whole price says nothing came back", () => {
    expect(outcomeSentence(job("argument_draft", { price: 8, paid: 2 }))).toContain("It cost 2 credits, and 6 came back.");
    expect(outcomeSentence(job("argument_draft", { price: 1, paid: undefined }))).toMatch(/without sources\. It cost 1 credit\.$/);
  });

  test("K-02, K-04: a draft that posted with its sources, and one that was refunded, read as before", () => {
    expect(outcomeSentence(job("argument_draft", { endedReason: null, paid: undefined, withoutSources: undefined }))).toBe("AI added an argument at the bottom of the side.");
    expect(outcomeSentence(job("wording_draft", { endedReason: null, paid: undefined, withoutSources: undefined }))).toBe("AI added a wording at the end of the row.");
    expect(outcomeSentence(job("argument_draft", { state: "failed", endedReason: "refused", paid: undefined }))).toBe("AI couldn’t write an argument, and your 6 credits came back.");
    expect(outcomeSentence(job("argument_draft", { state: "stopped", endedReason: "stopped_by_person", paid: undefined }))).toBe("You stopped the AI draft, and your 6 credits came back.");
  });

  test("K-04, M-07: the refund's note is a whole sentence for either kind", () => {
    for (const kind of ["argument_draft", "wording_draft"]) expect(refundNote("without_sources", kind)).toBe("AI found no source, so it wrote a draft without sources, which costs less.");
  });
});

describe("the running card", () => {
  test("K-02, K-03: once it writes without sources, its steps promise no reading and no check", () => {
    const running = (kind: "argument_draft" | "wording_draft", more: Partial<JobView> = {}) => job(kind, { state: "running", endedReason: null, paid: undefined, ...more });
    expect(stepsOfJob(running("argument_draft"))).toEqual(["search", "write"]);
    expect(stepsOfJob(running("wording_draft"))).toEqual(["read", "search", "write"]);
    expect(stepsOfJob(running("argument_draft", { withoutSources: undefined }))).toEqual(["search", "open", "write", "check"]);
    expect(stepsOfJob(running("wording_draft", { withoutSources: undefined }))).toEqual(["read", "search", "open", "write", "check"]);
    expect(cardLabel(running("argument_draft"))).toBe("The AI argument is writing the argument.");
  });
});

describe("the AI mark's hover", () => {
  const mark = (kind: string, counts: Partial<VersionAi["counts"]>): VersionAi => ({ kind, model: "Gemini 4 Hydrogen", at: "2026-12-21T12:00:00.000Z", counts: { wordings: 0, sources: 0, sourcesRead: 0, ...counts } });
  test("K-01, K-03: it says that AI searched, found no source to use, and wrote from the steelman, for either kind", () => {
    for (const kind of ["argument_draft", "wording_draft"]) {
      const hint = aiHint("lin.zhao", mark(kind, { wordings: 2, sources: 1, searches: 1, newPagesRead: 2, citations: 1, citationsKept: 0, withoutSources: 1 }));
      expect(hint).toBe(`On ${shortDate("2026-12-21T12:00:00.000Z")}, lin.zhao asked AI to write this. It searched the web and found no source to use, so it wrote this from the steelman alone. AI can be wrong, so check it before you vote.`);
    }
  });
});
