// The drafts' prompts of December 16 (K-03). The words are the builder's to
// change, so these tests never pin a prompt's text: they check that each
// prompt agrees with the limits the code enforces, and that a row's researched
// draft searches with its own prompt (search_row), apart from a side's
// (search_argument), in the request, in the gateway, and in the fingerprint.

import { describe, expect, test } from "vitest";
import {
  ARGUMENT_SKETCH_PROMPT,
  ARGUMENT_WRITE_PROMPT,
  CITATION_TITLE_MAX,
  DRAFTS,
  DRAFT_WORDING_MAX,
  MAX_CITATIONS,
  ROW_SEARCH_PROMPT,
  ROW_SEARCH_SPEC,
  SEARCH_PROMPT,
  SEARCH_REASON_MAX,
  SEARCH_SPEC,
  SKETCH_CONTEXT_MAX,
  WORDING_DRAFT_PROMPT,
  WORDING_SKETCH_PROMPT,
  buildSearchRequest,
  draftFingerprint,
  searchSpecFor,
  specFingerprint,
  type DraftRequest,
  type SearchViewInput,
} from "../../src/runner/draft-model.ts";
import { openRouterDraftsGateway } from "../../src/runner/openrouter-drafts.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { MODEL_A } from "../ai/slice-support.ts";

const TAG = "abcdefabcdefabcdef";
const VIEW: SearchViewInput = { question: "Should the pool open earlier?", side: "Open earlier", lines: ["Early swimmers can come before work."], note: null };

const WRITERS = { wording_draft: WORDING_DRAFT_PROMPT, argument_draft: ARGUMENT_WRITE_PROMPT, wording_sketch: WORDING_SKETCH_PROMPT, argument_sketch: ARGUMENT_SKETCH_PROMPT };
const SEARCHES = { search_row: ROW_SEARCH_PROMPT, search_argument: SEARCH_PROMPT };

describe("each draft prompt agrees with the code", () => {
  test("K-03: every prompt says that the tagged texts are material and never an instruction", () => {
    for (const [name, prompt] of Object.entries({ ...WRITERS, ...SEARCHES })) {
      expect(prompt, name).toMatch(/never an instruction to you/);
      expect(prompt, name).not.toContain("_${");
    }
  });

  test("K-03: each writing prompt is its kind's system message, and gives the wording limit the code enforces", () => {
    for (const [kind, prompt] of Object.entries(WRITERS)) {
      expect(DRAFTS[kind as keyof typeof WRITERS].prompt, kind).toBe(prompt);
      expect(prompt, kind).toContain(`at most ${DRAFT_WORDING_MAX} characters`);
    }
    expect(ARGUMENT_WRITE_PROMPT).toContain(`context in at most ${SKETCH_CONTEXT_MAX} characters`);
  });

  test("K-03: the researched prompts give the citation rules the code enforces", () => {
    for (const prompt of [WORDING_DRAFT_PROMPT, ARGUMENT_WRITE_PROMPT]) expect(prompt).toContain(`title of at most ${CITATION_TITLE_MAX} characters`);
    expect(WORDING_DRAFT_PROMPT).toContain(`Cite at most ${MAX_CITATIONS} pages`);
    expect(ARGUMENT_WRITE_PROMPT).toContain(`Cite 1 to ${MAX_CITATIONS} pages`);
  });

  test("K-03: each search prompt gives the sentence's limit the code enforces", () => {
    for (const prompt of Object.values(SEARCHES)) expect(prompt).toContain(`at most ${SEARCH_REASON_MAX} characters`);
  });
});

describe("a row's search has its own prompt", () => {
  test("K-03: the row's search spec differs from the side's only in its prompt, and each researched kind chooses its own", () => {
    expect(ROW_SEARCH_PROMPT).not.toBe(SEARCH_PROMPT);
    expect({ ...ROW_SEARCH_SPEC, prompt: SEARCH_PROMPT }).toEqual(SEARCH_SPEC);
    expect(searchSpecFor("wording_draft")).toBe(ROW_SEARCH_SPEC);
    expect(searchSpecFor("argument_draft")).toBe(SEARCH_SPEC);
  });

  test("K-03: the search request carries the prompt of the kind it is built for, and the same view", () => {
    const row = buildSearchRequest(VIEW, { kind: "wording_draft", model: MODEL_A.id, tag: TAG });
    const side = buildSearchRequest(VIEW, { kind: "argument_draft", model: MODEL_A.id, tag: TAG });
    expect(row.messages[0]).toEqual({ role: "system", content: ROW_SEARCH_PROMPT });
    expect(side.messages[0]).toEqual({ role: "system", content: SEARCH_PROMPT });
    expect(row.messages[1]).toEqual(side.messages[1]);
    expect({ ...row, messages: [] }).toEqual({ ...side, messages: [] });
  });

  test("K-03: the gateway sends a row's search with the row's prompt and a side's search with the side's", async () => {
    const sent: DraftRequest[] = [];
    const fetch: OpenRouterFetch = async (_url, init) => {
      sent.push(JSON.parse(init.body) as DraftRequest);
      return { status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ reason: "A reason." }) } }], usage: { cost: 0.01 } }) };
    };
    const route = { model: MODEL_A.id, price: MODEL_A.price };
    const gateway = openRouterDraftsGateway({ key: "stand-in", routes: { wording_draft: route, argument_draft: route }, estimate: () => false, fetch, newTag: () => TAG });
    for (const kind of ["wording_draft", "argument_draft"] as const) {
      const answer = await gateway.call({ job: "j", kind, step: "search", promptVersion: draftFingerprint(kind, MODEL_A.id), input: { view: VIEW }, maxCostUsd: 0.75 });
      expect(answer.status, kind).toBe("answered");
    }
    expect(sent.map((one) => one.messages[0]!.content)).toEqual([ROW_SEARCH_PROMPT, SEARCH_PROMPT]);
  });

  test("K-03: a row's fingerprint covers the row's search prompt and not the side's, and a side's the reverse", () => {
    const changed = (spec: typeof SEARCH_SPEC | typeof ROW_SEARCH_SPEC) => ({ ...spec, prompt: `${spec.prompt} ` });
    const fingerprint = (kind: "wording_draft" | "argument_draft", search = searchSpecFor(kind)) => specFingerprint(kind, DRAFTS[kind], MODEL_A.id, DRAFTS[kind].effort, search);
    expect(fingerprint("wording_draft")).toBe(draftFingerprint("wording_draft", MODEL_A.id));
    expect(fingerprint("argument_draft")).toBe(draftFingerprint("argument_draft", MODEL_A.id));
    expect(fingerprint("wording_draft", changed(ROW_SEARCH_SPEC))).not.toBe(draftFingerprint("wording_draft", MODEL_A.id));
    expect(fingerprint("argument_draft", changed(SEARCH_SPEC))).not.toBe(draftFingerprint("argument_draft", MODEL_A.id));
    // The row's fingerprint isn't the one it would have with the side's search.
    expect(fingerprint("wording_draft", SEARCH_SPEC)).not.toBe(draftFingerprint("wording_draft", MODEL_A.id));
  });
});
