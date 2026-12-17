// The search step through the gateway, with recorded search results (M4g-2,
// K-03; plans/ai-buildout.md §4 and §6, and the M4g backlog's "Which pages
// are opened"). The drafts' gateway sends the search request with search on
// and the search view inside tags, reads the pages to open only from the
// answer's url_citation annotations, and counts search's cost from
// usage.cost. Every answer here is a hand-written body in OpenRouter's
// documented shape, through a fake fetch. Nothing touches the network.

import { describe, expect, test } from "vitest";
import { OPENROUTER_URL } from "../../src/ai/model.ts";
import { candidates } from "../../src/runner/candidates.ts";
import {
  ARGUMENT_DRAFT_SCHEMA,
  ARGUMENT_WRITE_PROMPT,
  SEARCH_MOST_RESULTS,
  SEARCH_PROMPT,
  SEARCH_RESULT_TOKENS,
  SEARCH_SCHEMA,
  SEARCH_WORST_USD,
  argumentWriteUser,
  draftFingerprint,
  draftWorstCaseCost,
  searchUser,
  searchWorstCaseCost,
  type ArgumentWriteInput,
  type DraftRequest,
} from "../../src/runner/draft-model.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { GatewayRequest } from "../../src/runner/gateway.ts";
import { openRouterDraftsGateway } from "../../src/runner/openrouter-drafts.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import type { SearchView } from "../../src/runner/argument-draft.ts";
import { MODEL_A } from "../ai/slice-support.ts";

const KEY = "stand-in-for-the-key-in-these-tests";
const TAG = "abcdefabcdefabcdef";
const VIEW: SearchView = {
  question: "Should our library open on Sundays?",
  side: "Open on Sundays",
  lines: ["Working parents can only come at the weekend.", "Students need a quiet place on Sundays."],
  note: "Look into what families say.",
};
/** What the runner hands the search step: the view, and the side's own cited links, which only the fake model reads. */
const SEARCH_INPUT = { view: VIEW, sideLinks: ["https://marker-link-7c6.test/page"] };

type Sent = { url: string; init: Parameters<OpenRouterFetch>[1] };

function fakeFetch(script: (call: number) => { status: number; json: unknown } | { status: number; text: string } | Error) {
  const sent: Sent[] = [];
  const fetch: OpenRouterFetch = async (url, init) => {
    const reply = script(sent.length);
    sent.push({ url, init });
    if (reply instanceof Error) throw reply;
    const text = "text" in reply ? reply.text : JSON.stringify(reply.json);
    return { status: reply.status, text: async () => text };
  };
  return { fetch, sent, body: (call = 0) => JSON.parse(sent[call]!.init.body) as DraftRequest & { plugins?: unknown } };
}

/** A search answer: its sentence in the content, these annotations, and this cost. */
function searched({ content = { reason: "Whether Sunday hours help families." } as unknown, annotations = [] as unknown[], cost = 0.012 as number | null, text = undefined as string | undefined } = {}) {
  return {
    status: 200,
    json: {
      model: MODEL_A.id,
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: text ?? JSON.stringify(content), annotations } }],
      usage: { prompt_tokens: 900, completion_tokens: 40, ...(cost === null ? {} : { cost }) },
    },
  };
}

const cite = (url: string, content = "") => ({ type: "url_citation", url_citation: { url, title: "A page", content, start_index: 0, end_index: 10 } });

const ROUTES = { argument_draft: { model: MODEL_A.id, price: MODEL_A.price } };
function gatewayWith(fake: ReturnType<typeof fakeFetch>) {
  return openRouterDraftsGateway({ key: KEY, routes: ROUTES, estimate: () => false, fetch: fake.fetch, newTag: () => TAG });
}
function search(input: unknown = SEARCH_INPUT, maxCostUsd = 0.75): GatewayRequest {
  return { job: "job-1", kind: "argument_draft", step: "search", promptVersion: draftFingerprint("argument_draft", MODEL_A.id), input, maxCostUsd };
}

describe("the search request", () => {
  test("M4g-2, K-03: it holds the model, the routing, search on with its most results, the effort, the cap, and the search view inside tags, with the key only in its header", async () => {
    const fake = fakeFetch(() => searched());
    await gatewayWith(fake).call(search());
    const { url, init } = fake.sent[0]!;
    expect(url).toBe(OPENROUTER_URL);
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}`, "content-type": "application/json" });
    const body = fake.body();
    expect(body).toMatchObject({
      model: MODEL_A.id,
      provider: { require_parameters: true, data_collection: "deny" },
      plugins: [{ id: "web", max_results: SEARCH_MOST_RESULTS }],
      response_format: { type: "json_schema", json_schema: { strict: true, schema: SEARCH_SCHEMA } },
      reasoning: { effort: "low" },
    });
    expect(body.messages[0]).toEqual({ role: "system", content: SEARCH_PROMPT });
    expect(body.messages[1]!.content).toBe(searchUser(VIEW, TAG));
    for (const text of [VIEW.question, VIEW.side, ...VIEW.lines, VIEW.note!]) expect(body.messages[1]!.content).toContain(text);
    expect(init.body).not.toContain(KEY);
  });

  test("M4g-2, K-03: the body holds nothing but the view: not the side's links that only the fake model reads", async () => {
    const fake = fakeFetch(() => searched());
    await gatewayWith(fake).call(search());
    expect(fake.sent[0]!.init.body).not.toContain("marker-link-7c6");
    expect(SEARCH_PROMPT).not.toContain(VIEW.question);
  });

  test("M4g-2, K-03: a search request built from a row's view holds that view and nothing else", async () => {
    const row: SearchView = { question: "Should the pool open earlier?", side: "Open earlier", lines: ["Early swimmers can come before work."], note: null };
    const fake = fakeFetch(() => searched());
    await gatewayWith(fake).call(search({ view: row }));
    expect(fake.body().messages[1]!.content).toBe(searchUser(row, TAG));
    expect(fake.body().messages[1]!.content).not.toContain("note_");
  });

  test("M4g-2, K-03, K-04: a search request whose worst case passes what the job may still spend isn't sent", async () => {
    const fake = fakeFetch(() => searched());
    expect(await gatewayWith(fake).call(search(SEARCH_INPUT, SEARCH_WORST_USD))).toEqual({ status: "failed", reason: "The draft's worst case is more than the job may still spend, so the gateway sent nothing.", costUsd: 0 });
    expect(fake.sent).toEqual([]);
  });
});

describe("what the search answers", () => {
  test("M4g-2, K-03: the answer gives the sentence and the cited addresses from the annotations only, and its reported cost", async () => {
    const fake = fakeFetch(() =>
      searched({
        content: { reason: "Whether Sunday hours help families, see https://text-address.test/a." },
        annotations: [cite("https://news.test/one", "Snippet naming https://snippet-address.test/b"), cite("https://news.test/two")],
      }),
    );
    expect(await gatewayWith(fake).call(search())).toEqual({
      status: "answered",
      output: { reason: "Whether Sunday hours help families, see https://text-address.test/a.", citations: ["https://news.test/one", "https://news.test/two"] },
      model: MODEL_A.id,
      costUsd: 0.012,
    });
  });

  test("M4g-2, K-03: a search with no annotations gives no citations", async () => {
    const fake = fakeFetch(() => searched());
    expect(await gatewayWith(fake).call(search())).toMatchObject({ status: "answered", output: { citations: [] } });
  });

  test("M4g-2, K-04: a missing usage.cost counts the request's worst case, searches included", async () => {
    const fake = fakeFetch(() => searched({ cost: null }));
    const answer = await gatewayWith(fake).call(search());
    expect(answer.costUsd).toBeCloseTo(searchWorstCaseCost(MODEL_A.price, Buffer.byteLength(fake.sent[0]!.init.body, "utf8")), 12);
  });

  test("M4g-2, K-04: the search's worst case adds each result's prompt tokens and the search fee to the request's own", () => {
    expect(SEARCH_RESULT_TOKENS).toBe(4_000);
    const bytes = 3_000;
    expect(searchWorstCaseCost(MODEL_A.price, bytes)).toBeCloseTo(draftWorstCaseCost(MODEL_A.price, bytes + SEARCH_MOST_RESULTS * SEARCH_RESULT_TOKENS, 2000) + SEARCH_WORST_USD, 12);
    expect(searchWorstCaseCost(MODEL_A.price, bytes)).toBeGreaterThan(draftWorstCaseCost(MODEL_A.price, bytes, 2000) + SEARCH_WORST_USD);
  });

  test("M4g-2, K-04: a search whose worst case with its results passes what's left isn't sent, though its request alone would fit", async () => {
    const fake = fakeFetch(() => searched());
    const room = draftWorstCaseCost(MODEL_A.price, 2_000, 2000) + SEARCH_WORST_USD + 0.0001;
    expect(await gatewayWith(fake).call(search(SEARCH_INPUT, room))).toMatchObject({ status: "failed", costUsd: 0 });
    expect(fake.sent).toEqual([]);
  });

  const OUTCOMES: [string, () => { status: number; json: unknown } | Error, object][] = [
    ["a refusal", () => ({ status: 200, json: { choices: [{ finish_reason: "stop", message: { content: "", refusal: "No." } }], usage: { cost: 0.001 } } }), { status: "refused" }],
    ["a 402 at the key's cap", () => ({ status: 402, json: { error: { message: "No credits" } } }), { status: "failed", reason: "OpenRouter refused the request because the key reached its spending limit." }],
    ["an error inside a 200", () => ({ status: 200, json: { error: { message: "Upstream" } } }), { status: "failed", reason: "OpenRouter answered with an error, so the draft has no wording." }],
    ["a timeout", () => Object.assign(new Error("timed out"), { name: "TimeoutError" }), { status: "failed", reason: "OpenRouter didn't answer within the time limit, so the draft has no wording." }],
  ];
  for (const [name, reply, expected] of OUTCOMES) {
    test(`M4g-2, K-03: ${name} comes back as its outcome`, async () => {
      const fake = fakeFetch(reply);
      const answer = await gatewayWith(fake).call(search());
      expect(answer).toMatchObject(expected);
      expect(JSON.stringify(answer)).not.toContain(KEY);
    });
  }
});

describe("the pages to open", () => {
  test("M4g-2, K-03: only http and https addresses with no username are candidates, each once, at most 6", () => {
    const got = candidates(
      [
        "https://a.test/1",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "https://user:pass@b.test/2",
        "https://a.test/1",
        "http://c.test/3",
        "https://d.test/4",
        "https://e.test/5",
        "https://f.test/6",
        "https://g.test/7",
        "https://h.test/8",
      ],
      6,
    );
    expect(got).toEqual(["https://a.test/1", "http://c.test/3", "https://d.test/4", "https://e.test/5", "https://f.test/6", "https://g.test/7"]);
  });

  test("M4g-2, K-03: with a most of 3 there are at most 3, and an address to leave out is left out", () => {
    expect(candidates(["https://a.test/1", "https://b.test/2", "https://c.test/3", "https://d.test/4"], 3)).toHaveLength(3);
    expect(candidates(["https://a.test/1", "https://b.test/2"], 3, ["https://a.test/1"])).toEqual(["https://b.test/2"]);
    expect(candidates([], 6)).toEqual([]);
  });
});

describe("the argument draft's write request", () => {
  const WRITE: ArgumentWriteInput = {
    question: VIEW.question,
    side: VIEW.side,
    otherSides: ["Keep the hours"],
    arguments: [{ wording: "Working parents can only come at the weekend.", context: "Weekday hours clash with work." }],
    reason: "Whether Sunday hours help families.",
    focus: null,
    pages: [{ text: "PAGE-ONE A town opened on Sundays." }, { text: "PAGE-TWO Families came more often." }],
  };

  test("M4g-2, K-03: it sends the pages numbered inside tags, with the schema's wording, context, and 1 to 3 citations", async () => {
    const fake = fakeFetch(() => ({ status: 200, json: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ wording: "Sunday hours help families.", context: "Families come more.", citations: [{ page: 2, title: "Families" }, { page: 7, title: "Seven of two" }] }) } }], usage: { cost: 0.004 } } }));
    const answer = await gatewayWith(fake).call({ ...search(WRITE), step: "write" });
    expect(fake.body().messages[0]!.content).toBe(ARGUMENT_WRITE_PROMPT);
    expect(fake.body().messages[1]!.content).toBe(argumentWriteUser(WRITE, TAG));
    expect(fake.body().messages[1]!.content).toContain(`<page_${TAG} number="2">`);
    expect(fake.body().response_format.json_schema.schema).toEqual(ARGUMENT_DRAFT_SCHEMA);
    expect(ARGUMENT_DRAFT_SCHEMA.properties.citations).toMatchObject({ minItems: 1, maxItems: 3 });
    expect(answer).toEqual({ status: "answered", output: { wording: "Sunday hours help families.", context: "Families come more.", citations: [{ page: 2, title: "Families" }] }, model: MODEL_A.id, costUsd: 0.004 });
  });
});

describe("the fake model's search", () => {
  test("M4g-2, K-03: the fake search returns the side's own cited links, and the fake write cites page 1", async () => {
    const gateway = fakeGateway({ wait: async () => {} });
    const found = await gateway.call({ ...search(), kind: "argument_draft" });
    expect(found).toMatchObject({ status: "answered", output: { citations: ["https://marker-link-7c6.test/page"] } });
    const wrote = await gateway.call({ ...search({ pages: [{ text: "x" }] }), step: "write" });
    expect(wrote).toMatchObject({ status: "answered", output: { wording: "A new argument that the fake model wrote without searching.", citations: [{ page: 1 }] } });
    const none = await fakeGateway({ wait: async () => {} }).call({ ...search({ view: VIEW, sideLinks: [] }), job: "job-2" });
    expect(none).toMatchObject({ status: "answered", output: { citations: [] } });
  });

  test("M4g-2, K-03: recorded answers are counted for each kind of a job, so a draft's checks have their own", async () => {
    const answer = (output: unknown) => ({ delayMs: 0, costUsd: 0, outcome: { kind: "answer" as const, output } });
    const gateway = fakeGateway({ answers: { argument_draft: [answer("search"), answer("write")], check: [answer("check 1")] }, wait: async () => {} });
    expect(await gateway.call(search())).toMatchObject({ output: "search" });
    expect(await gateway.call({ ...search(), kind: "check", step: "judge" })).toMatchObject({ output: "check 1" });
    expect(await gateway.call({ ...search(), step: "write" })).toMatchObject({ output: "write" });
  });
});
