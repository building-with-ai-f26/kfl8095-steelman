// The fake model's recorded answers (M4c-3, K-02). The fake gateway
// (gateway.ts) plays these in order for each job, so a job's whole life can
// run locally and in tests with no model, no key, and no network.

/** One answer the fake model gives: how long it takes, what it costs, and what comes back. */
export interface RecordedAnswer {
  /** How long the fake model takes to answer, in milliseconds. */
  delayMs: number;
  /** What the call costs, in dollars. */
  costUsd: number;
  /** The tokens and searches the call reports, as OpenRouter's usage would (M4j-4). Left out, the call reports none. */
  counts?: { inputTokens: number; outputTokens: number; searches: number };
  /** An answer with its output, a refusal, or a failure with its reason. */
  outcome: { kind: "answer"; output: unknown } | { kind: "refusal" } | { kind: "failure"; reason: string };
}

/** The test job's three steps: each takes about 8 seconds, costs $0.001, and is answered. */
export const TEST_JOB_ANSWERS: readonly RecordedAnswer[] = [
  { delayMs: 8000, costUsd: 0.001, outcome: { kind: "answer", output: { step: 1, text: "The first step is done." } } },
  { delayMs: 8000, costUsd: 0.001, outcome: { kind: "answer", output: { step: 2, text: "The second step is done." } } },
  { delayMs: 8000, costUsd: 0.001, outcome: { kind: "answer", output: { step: 3, text: "The third step is done." } } },
];

/** How many words of the text the fake model's check answer quotes. */
const FAKE_QUOTE_WORDS = 12;

/**
 * The fake model's answer for one source of an evidence check (M4e-5), when no answers were recorded for the check:
 * "supports", quoting the first 12 words of the text it was given, so staging's fake checks pass the quote rule on
 * real pages. It takes about 3 seconds and costs $0.001.
 */
export function fakeCheckAnswer(input: unknown): RecordedAnswer {
  const given = typeof input === "object" && input !== null ? (input as { sourceText?: unknown }).sourceText : undefined;
  const text = typeof given === "string" ? given : "";
  const quote = text.split(/\s+/u).filter(Boolean).slice(0, FAKE_QUOTE_WORDS).join(" ");
  return {
    delayMs: 3000,
    costUsd: 0.001,
    outcome: {
      kind: "answer",
      output: {
        verdict: "supports",
        quote,
        basis: "The fake model says every source supports the wording, without reading it.",
        limits: "No real model judged this source, so the verdict means nothing.",
        answerCut: false,
      },
    },
  };
}

/** The fake model's wording draft opens with this sentence, so staging's fake drafts are clearly fake and never repeat a wording. */
export const FAKE_DRAFT_OPENING = "A clearer wording that the fake model wrote without reading the row: ";

/** How many characters of the row's first wording the fake model's draft repeats. */
const FAKE_DRAFT_CHARS = 300;

/**
 * The fake model's answer for a wording draft (M4f-2), when no answers were recorded for the kind: FAKE_DRAFT_OPENING
 * and the first 300 characters of the first wording it was given. It takes about 3 seconds and costs $0.002.
 */
export function fakeWordingDraftAnswer(input: unknown, step = "write"): RecordedAnswer {
  // The search (M4f-8) "finds" the row's own cited links, as the side's fake does; the runner leaves out any address
  // the row already cites, so the fake draft opens no new page.
  if (step === "search") return fakeArgumentDraftAnswer("search", input);
  const wordings = typeof input === "object" && input !== null ? (input as { wordings?: unknown }).wordings : undefined;
  const first = Array.isArray(wordings) ? (wordings[0] as { wording?: unknown } | undefined)?.wording : undefined;
  const text = typeof first === "string" ? first : "";
  // It cites the first new page, when there is one.
  const sources = typeof input === "object" && input !== null ? (input as { sources?: unknown; pages?: unknown }) : {};
  const newPage = Array.isArray(sources.pages) && sources.pages.length > 0 ? (Array.isArray(sources.sources) ? sources.sources.length : 0) + 1 : null;
  const citations = newPage === null ? [] : [{ page: newPage, title: "The first page the fake search found" }];
  return { delayMs: 3000, costUsd: 0.002, outcome: { kind: "answer", output: { wording: FAKE_DRAFT_OPENING + text.slice(0, FAKE_DRAFT_CHARS), citations } } };
}

/** The fake model's argument draft opens with this sentence, so staging's fake arguments are clearly fake. */
export const FAKE_ARGUMENT = "A new argument that the fake model wrote without searching.";

/**
 * The fake model's answers for a side's argument draft (M4g-2, M4g-3), when no answers were recorded for the kind. Its
 * search "finds" the side's own cited links, which the runner hands it beside the search view (and which never reach a
 * real model), so staging's fake drafts exercise the real fetcher and the check; a side with no cited link gets no
 * results. Its write answers FAKE_ARGUMENT, citing page 1. Each takes about 3 seconds and costs $0.002.
 */
export function fakeArgumentDraftAnswer(step: string, input: unknown): RecordedAnswer {
  if (step === "search") {
    const links = typeof input === "object" && input !== null ? (input as { sideLinks?: unknown }).sideLinks : undefined;
    const citations = Array.isArray(links) ? links.filter((link): link is string => typeof link === "string") : [];
    return { delayMs: 3000, costUsd: 0.002, outcome: { kind: "answer", output: { reason: "The fake model looked for nothing and returns the side's own links.", citations } } };
  }
  // The fake check always says "supports", so a rewrite is asked for only beside recorded checks, and then it gives up.
  if (step === "rewrite") return { delayMs: 3000, costUsd: 0.002, outcome: { kind: "answer", output: { givesUp: true, option: "", wording: "", context: "" } } };
  return {
    delayMs: 3000,
    costUsd: 0.002,
    outcome: { kind: "answer", output: { wording: FAKE_ARGUMENT, context: "No real model wrote this argument.", citations: [{ page: 1, title: "The first page the fake search found" }] } },
  };
}

/**
 * The fake model's draft without sources (M4g-7): a fixed wording that says no model wrote it, about 2 seconds, $0.001.
 * For an argument it names the option it was asked to argue for, as a real answer must (Dec 16). A test that wants a
 * wrong option records its own answer.
 */
export function fakeSketchAnswer(input?: unknown): RecordedAnswer {
  const view = typeof input === "object" && input !== null ? (input as { options?: unknown; side?: unknown }) : {};
  const side = typeof view.side === "number" && Array.isArray(view.options) ? (view.options[view.side - 1] as { name?: unknown } | undefined) : undefined;
  const option = typeof side?.name === "string" ? { option: side.name } : {};
  return {
    delayMs: 2000,
    costUsd: 0.001,
    outcome: { kind: "answer", output: { ...option, wording: "A short draft that the fake model wrote without any sources.", context: "No real model wrote this draft." } },
  };
}

/**
 * The recorded answers for each job kind. A kind that isn't here gets a failed answer, except the check, which gets
 * fakeCheckAnswer's, and the wording draft, which gets fakeWordingDraftAnswer's.
 */
export const FAKE_ANSWERS: Readonly<Record<string, readonly RecordedAnswer[]>> = {
  test: TEST_JOB_ANSWERS,
};
