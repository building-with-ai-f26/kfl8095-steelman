import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { runLiveDrafts, summarizeLive, summaryText } from "../../../scripts/ai-live-drafts-lib.ts";
import type { Steelman } from "../../../scripts/ai-live-drafts-lib.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { DRAFTS } from "../../src/runner/draft-model.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { QUOTE, readPage, savedPages } from "./check-world.ts";

// The live drafts' script when no source backs a side's draft (K-03, K-04;
// the builder's decision of December 21): the app then writes one without
// sources, and the run's record says so, keeps the first draft's evidence as
// it was, and counts the whole cost. A pretend OpenRouter answers here, and
// nothing touches the network.

const db = useTestDatabase({ migrated: true });
let appDb: Db;
beforeAll(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("These tests may not use the network.");
  });
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await appDb.destroy();
});

const FOUND = "https://found.test/page";
const FIRST = "Sunday opening lets working parents bring their children to borrow books together.";
const PLAIN = "A quieter weekday would follow once visitors could also come at the weekend.";
const STEELMAN: Steelman = {
  id: "library",
  invented: true,
  question: "Should the town library open on Sundays?",
  options: [
    { name: "Open on Sundays", arguments: [{ wording: "Students need a quiet place.", context: "", cites: [] }] },
    { name: "Stay closed", arguments: [{ wording: "Staff need a shared day off.", context: "", cites: [] }] },
  ],
  row: { option: 0, argument: 0, note: "" },
  side: { option: 0, note: "" },
};

test("K-03, K-04: a side's draft that no source backs is recorded as written without sources, with its own evidence and its whole cost", async () => {
  let used = 1;
  const send: OpenRouterFetch = async (_url, init) => {
    const request = JSON.parse(init.body) as { model: string; plugins?: unknown; response_format: { json_schema: { name: string } } };
    const name = request.response_format.json_schema.name;
    const content = request.plugins
      ? { reason: "Whether Sunday hours help families." }
      : name === "argument_sketch"
        ? { option: "Open on Sundays", wording: PLAIN, context: "" }
        : Object.hasOwn(DRAFTS, name)
          ? { wording: FIRST, context: "The survey asked residents.", citations: [{ page: 1, title: "Library survey" }] }
          : { verdict: "doesn't support", quote: QUOTE, basis: "The page says so.", limits: "" };
    const annotations = request.plugins ? [{ type: "url_citation", url_citation: { url: FOUND, title: "A page", content: "" } }] : [];
    used += 0.002;
    return { status: 200, text: async () => JSON.stringify({ model: request.model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content), annotations } }], usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.002 } }) };
  };
  const services = { db: appDb, clock: createFakeClock(new Date(NOON)), ids: createSeededIds(9801) };
  const run = await runLiveDrafts({ steelmen: [STEELMAN], admin: db.client, services, reader: savedPages({ [FOUND]: readPage(FOUND) }), key: "stand-in", send, readUsage: async () => used, wait: async () => {}, limitUsd: 2, kinds: ["argument_draft"] });

  expect(run.stopped).toBeNull();
  expect(run.rows).toHaveLength(1);
  expect(run.rows[0]).toMatchObject({ status: "done", posted: true, withoutSources: "no_citation", draft: PLAIN, citationsKept: 0, evidence: { wording: FIRST, citations: [{ page: 1, title: "Library survey" }] } });
  expect(run.rows[0]!.appCostUsd).toBeCloseTo(0.008, 9);
  expect(run.rows[0]!.totalUsd).toBeCloseTo(0.008, 9);
  expect(summaryText(summarizeLive(run))).toContain("For 1 of 1, no source backed the draft, so the app asked for one without sources.");
});
