// The measurement of a whole draft with a live search (K-03, K-04; record
// 007): everything scripts/ai-live-drafts.ts does except the real network, so
// tests run it with a pretend sender.
//
// It copies none of the app's logic. For each case it writes an invented
// steelman into a throwaway database, starts a draft with the app's own
// startJob, and runs it with the app's own runJob and draft runners, gateways,
// and reader. So the search, the pages opened through the fetcher, the draft
// on its model, the checks on theirs with the quote check, and the save are
// the code that runs in the app. The one thing it changes is the gateway's
// `estimate` gate, which it opens for this run alone; the price list stays.
//
// It stands between the gateways and the network, as the `fetch` they are
// handed. There it works out each request's worst case with the app's own
// functions, refuses one that would pass the run's limit or the draft's cost
// cap, and reads what each answer reports.
//
// OpenRouter doesn't say whether a search's reported cost includes the
// search's fee. So around each search it reads what the key has been charged
// (GET /api/v1/key, `data.usage`), waits for the figure to settle, and
// compares the two. Nothing else may use the key meanwhile.
//
// For each draft it also keeps the wording, the pages cited, and what each
// check said, so a draft that wasn't posted can be explained. A side's draft
// that the app rewrote once keeps both wordings and both rounds of checks. It
// runs only on steelmen marked as invented, and it never keeps a page's text.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { MODELS, computedCost, worstCaseCost, type ModelPrice } from "../server/src/ai/model.ts";
import { parsePairs } from "../server/src/ai/slice.ts";
import { grantCredits } from "../server/src/credits.ts";
import { CHECK } from "../server/src/runner/check-model.ts";
import { quoteOnPage } from "../server/src/runner/check.ts";
import { readCallCounts } from "../server/src/runner/counts.ts";
import { DRAFTS, REWRITE_SPEC, SEARCH_WORST_USD, draftFingerprint, draftPromptVersion, draftWorstCaseCost, isDraftKind, searchWorstCaseCost, type DraftRequest } from "../server/src/runner/draft-model.ts";
import type { NoSource } from "../server/src/runner/sketch.ts";
import { REWRITE_STEP, type Gateway } from "../server/src/runner/gateway.ts";
import { startJob, type JobServices } from "../server/src/runner/jobs.ts";
import { openRouterDraftsGateway, draftRoutes, routedGateway } from "../server/src/runner/openrouter-drafts.ts";
import { openRouterGateway, type CheckInput, type OpenRouterFetch } from "../server/src/runner/openrouter.ts";
import { argumentDraftRunner, type RewriteEnding } from "../server/src/runner/argument-draft.ts";
import { priceOf } from "../server/src/runner/prices.ts";
import type { Reader } from "../server/src/runner/reader.ts";
import { runJob } from "../server/src/runner/run.ts";
import { wordingDraftRunner } from "../server/src/runner/wording-draft.ts";
import { writeToBoard } from "../server/src/write-path.ts";
import { insertVersion } from "../server/src/writing.ts";
import { addAccount, addMember } from "../server/test/support/board.ts";

const APP = join(import.meta.dirname, "..");

/** The two drafts that search. */
export const LIVE_KINDS = ["wording_draft", "argument_draft"] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

/** One invented steelman, with the row and the side to draft for. `cites` holds public pages from evals/check/public-pairs.csv. */
export interface Steelman {
  id: string;
  /** Always true: nothing here comes from a real person's steelman. */
  invented: true;
  question: string;
  options: { name: string; arguments: { wording: string; context: string; cites: string[] }[] }[];
  row: { option: number; argument: number; note: string };
  side: { option: number; note: string };
}

/** The committed steelmen. */
export function loadSteelmen(): Steelman[] {
  return JSON.parse(readFileSync(join(APP, "evals", "live-drafts", "steelmen.json"), "utf8")) as Steelman[];
}

/** The public pages a steelman may cite. */
export function publicSources(): Set<string> {
  const file = "evals/check/public-pairs.csv";
  return new Set(parsePairs(readFileSync(join(APP, file), "utf8"), file).map((pair) => pair.source));
}

// The search's fee.

/** Whether the reported cost of a search holds its fee: yes, no, the key was charged no fee at all, or it can't be told. */
export type Fee = "included" | "not_included" | "no_fee_seen" | "unclear";

/** A difference in dollars too small to be a search's fee, which is 0.7¢ or more on every list read so far. */
const NO_DIFFERENCE_USD = 0.002;

export function feeVerdict({ reportedUsd, keyUsd, tokensUsd }: { reportedUsd: number | null; keyUsd: number | null; tokensUsd: number }): Fee {
  if (reportedUsd === null || keyUsd === null) return "unclear";
  if (keyUsd - reportedUsd > NO_DIFFERENCE_USD) return "not_included";
  // The key was charged less than was reported: its figure hadn't settled, or something else moved it.
  if (reportedUsd - keyUsd > NO_DIFFERENCE_USD) return "unclear";
  return keyUsd - tokensUsd > NO_DIFFERENCE_USD ? "included" : "no_fee_seen";
}

const KEY_URL = "https://openrouter.ai/api/v1/key";
type KeyFetch = (url: string, init: { redirect: "error"; signal: AbortSignal; headers: { authorization: string } }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** What the key has been charged so far, in dollars, or null when it can't be read. An error can hold the key, so none is read. */
export async function readKeyUsage(key: string, fetch: KeyFetch): Promise<number | null> {
  try {
    const response = await fetch(KEY_URL, { redirect: "error", signal: AbortSignal.timeout(20_000), headers: { authorization: `Bearer ${key}` } });
    if (!response.ok) return null;
    const usage = ((await response.json()) as { data?: { usage?: unknown } } | null)?.data?.usage;
    return typeof usage === "number" && Number.isFinite(usage) ? usage : null;
  } catch {
    return null;
  }
}

/** How many times the key's usage is read before it counts as unsettled, and the wait between two readings. */
const READINGS = 12;
export const READING_WAIT_MS = 5_000;

/** The key's usage once it holds at least `atLeast` and two readings in a row agree, or null when it never does. */
async function settledUsage(readUsage: () => Promise<number | null>, atLeast: number, wait: (ms: number) => Promise<void>): Promise<number | null> {
  let last: number | null = null;
  for (let reading = 0; reading < READINGS; reading++) {
    if (reading > 0) await wait(READING_WAIT_MS);
    const usage = await readUsage();
    if (usage === null) return null;
    if (usage >= atLeast - 1e-6 && last === usage) return usage;
    last = usage;
  }
  return null;
}

// The meter between the gateways and the network.

/** One request that was sent, and what it cost. It holds no text. */
export interface LiveCall {
  step: "search" | "write" | "check" | "rewrite";
  model: string;
  status: number | null;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  /** What the tokens cost at the model's price. */
  tokensUsd: number;
  /** What OpenRouter reported, or null when it reported nothing. */
  reportedUsd: number | null;
  /** For a search, what the key was charged for it, or null when the key's figure couldn't be read or didn't settle. */
  keyUsd: number | null;
  /** For a search, what the key was charged beyond the tokens. */
  feeUsd: number | null;
  fee: Fee | null;
  /** What the run counts for it: the most of what was reported and charged, with the worst case in place of what isn't known. */
  countedUsd: number;
}

class NotSent extends Error {}

function meter({ send, readUsage, wait, limitUsd, models }: { send: OpenRouterFetch; readUsage: () => Promise<number | null>; wait: (ms: number) => Promise<void>; limitUsd: number; models: readonly ModelPrice[] }) {
  const state = { spentUsd: 0, reportedUsd: 0, stopped: null as string | null, calls: [] as LiveCall[], capUsd: 0, startUsage: undefined as number | null | undefined, before: null as number | null };
  const refuse = (sentence: string): never => {
    state.stopped ??= sentence;
    throw new NotSent(sentence);
  };
  const fetch: OpenRouterFetch = async (url, init) => {
    if (state.stopped !== null) throw new NotSent(state.stopped);
    const request = JSON.parse(init.body) as DraftRequest;
    const priced = models.find((model) => model.id === request.model);
    if (!priced) return refuse(`The model ${request.model} has no price, so the run stopped.`);
    const { name } = request.response_format.json_schema;
    const step = request.plugins ? "search" : name === REWRITE_SPEC.schemaName ? "rewrite" : isDraftKind(name) ? "write" : "check";
    const bytes = Buffer.byteLength(init.body, "utf8");
    const worstUsd = step === "search" ? searchWorstCaseCost(priced.price, bytes) : step === "check" ? worstCaseCost(priced.price, bytes) : draftWorstCaseCost(priced.price, bytes, request.max_tokens);
    if (state.spentUsd + worstUsd > limitUsd) return refuse(`The next request could take the run past its limit of $${limitUsd}, so the run stopped.`);
    const draftUsd = state.calls.reduce((sum, call) => sum + call.countedUsd, 0);
    if (draftUsd + worstUsd > state.capUsd) return refuse(`The next request could take a draft past the app's own cap of ${Math.round(state.capUsd * 100)}¢, so the run stopped.`);

    // The reading taken before the draft holds for its first request only, which the search is.
    const before = state.calls.length === 0 ? state.before : null;
    const call: LiveCall = { step, model: request.model, status: null, inputTokens: 0, outputTokens: 0, searches: 0, tokensUsd: 0, reportedUsd: null, keyUsd: null, feeUsd: null, fee: step === "search" ? "unclear" : null, countedUsd: worstUsd };
    state.calls.push(call);
    let status: number;
    let text: string;
    try {
      const response = await send(url, init);
      status = response.status;
      text = await response.text();
    } catch (error) {
      state.spentUsd += worstUsd;
      throw error;
    }
    call.status = status;
    if ([401, 402, 403].includes(status)) state.stopped ??= `OpenRouter refused the key or its spending limit with the status ${status}, so the run stopped.`;
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // The gateway says what an unreadable answer means. Here it only has no reported cost.
    }
    const counts = readCallCounts(json, { search: step === "search" });
    if (counts) {
      Object.assign(call, counts);
      call.tokensUsd = computedCost(priced.price, { ...counts, reasoningTokens: 0, reportedUsd: null });
    }
    const cost = (json as { usage?: { cost?: unknown } } | null)?.usage?.cost;
    call.reportedUsd = typeof cost === "number" && Number.isFinite(cost) ? cost : null;
    call.countedUsd = call.reportedUsd ?? worstUsd;
    state.reportedUsd += call.reportedUsd ?? 0;
    if (step === "search") {
      const after = before === null ? null : await settledUsage(readUsage, before + (call.reportedUsd ?? 0), wait);
      if (before !== null && after !== null) {
        call.keyUsd = after - before;
        call.feeUsd = call.keyUsd - call.tokensUsd;
        call.countedUsd = Math.max(call.countedUsd, call.keyUsd);
      } else if (call.reportedUsd !== null) call.countedUsd = call.reportedUsd + SEARCH_WORST_USD;
      call.fee = feeVerdict(call);
    }
    state.spentUsd += call.countedUsd;
    return { status, text: async () => text };
  };
  /** What the run has charged the key, once it holds every reported cost, or null when it can't be read. */
  const keyTotal = async (): Promise<number | null> => {
    if (state.startUsage === undefined) state.startUsage = await settledUsage(readUsage, 0, wait);
    const start = state.startUsage;
    if (start === null) return null;
    const now = await settledUsage(readUsage, start + state.reportedUsd, wait);
    return now === null ? null : now - start;
  };
  return {
    state,
    fetch,
    keyTotal,
    /** Reads the key before a draft starts, so the wait uses none of the draft's own time limits. */
    async prepare(capUsd: number): Promise<void> {
      const total = await keyTotal();
      state.before = total === null ? null : state.startUsage! + total;
      state.calls = [];
      state.capUsd = capUsd;
    },
  };
}

// One steelman in the throwaway database.

/** Writes the steelman as its own board, through the app's write path, with AI on and credits for one draft. */
async function seed(admin: pg.Client, { db, clock, ids }: JobServices, steelman: Steelman, kind: LiveKind) {
  const owner = await addAccount(admin, ids, "owner");
  const asker = await addAccount(admin, ids, "asker");
  const board = ids.boardId();
  const at = clock.now();
  await admin.query("insert into board (id, question, created_by, created_at, general_access, link_role, ai_on) values ($1, $2, $3, $4, 'link', 'contributor', true)", [board, steelman.question, owner, at]);
  await addMember(admin, board, owner, "owner");
  await addMember(admin, board, asker, "contributor");
  await db.transaction().execute((trx) => grantCredits(trx, { account: asker, amount: priceOf(kind).credits, causedBy: null, at }));
  const options = steelman.options.map(() => ids.itemId());
  const argumentIds = steelman.options.map((option) => option.arguments.map(() => ids.itemId()));
  const written = await writeToBoard(db, clock, board, owner, {
    action: "add",
    load: async () => ({}),
    change: async (trx, _loaded, seq) => {
      for (const [place, option] of steelman.options.entries()) {
        await trx.insertInto("option").values({ id: options[place]!, board_id: board, name: option.name, position: place + 1, created_at: at, changed_seq: seq }).execute();
        for (const [index, one] of option.arguments.entries()) {
          const argument = argumentIds[place]![index]!;
          const version = ids.itemId();
          await trx.insertInto("argument").values({ id: argument, board_id: board, option_id: options[place]!, created_by: owner, created_at: at, created_seq: seq, changed_seq: seq }).execute();
          await insertVersion(trx, clock, { boardId: board, argumentId: argument, person: owner, seq, id: version, wording: one.wording, context: one.context });
          for (const [number, address] of one.cites.entries()) {
            const source = ids.itemId();
            await trx.insertInto("source").values({ id: source, board_id: board, name: `Source ${number + 1}`, locator: address, finding: "", backs_up: "", limits: "", added_by: owner, created_at: at, changed_seq: seq }).execute();
            await trx.insertInto("revision_source").values({ version_id: version, rev: 1, source_id: source, board_id: board }).execute();
          }
        }
      }
      return "done";
    },
  });
  if (written.status !== "done") throw new Error(`The steelman ${steelman.id} couldn't be written: ${written.status}.`);
  return { board, asker, options, argumentIds };
}

// What a draft wrote and cited, and what each check said.

/**
 * What became of one check: it said "supports"; it said anything else, "partly" among it, which the app attaches too since
 * December 17 (the row's citationsKept counts it when the draft was posted); its quote isn't on the page; or the
 * quote's words are all there in order, and only a mark the app's rule doesn't forgive is different.
 */
export type CheckOutcome = "kept" | "not_supported" | "quote_not_found" | "quote_differs_in_marks";

export interface LiveCheck {
  address: string;
  verdict: string;
  quote: string;
  basis: string;
  limits: string;
  outcome: CheckOutcome;
}

export interface LiveEvidence {
  wording: string;
  context: string;
  citations: { page: number; title: string }[];
  checks: LiveCheck[];
  /** The one rewrite of a side's draft, when the app asked for one and it answered: what it wrote, or that it gave up, and its own check. */
  rewrite?: { gaveUp: boolean; wording: string; context: string; checks: LiveCheck[] };
}

/** Text with every mark made a space, so only its words and digits are left. Only for saying why a quote failed. */
const wordsOnly = (text: string) => text.replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ");

function outcomeOf(verdict: string, quote: string, page: string): CheckOutcome {
  if (verdict !== "supports") return "not_supported";
  if (quoteOnPage(quote, page) !== null) return "kept";
  return quoteOnPage(wordsOnly(quote), wordsOnly(page)) !== null ? "quote_differs_in_marks" : "quote_not_found";
}

const asText = (value: unknown) => (typeof value === "string" ? value : "");

/** Adds what one answered call said to the draft's evidence. */
function keep(evidence: LiveEvidence, request: Parameters<Gateway["call"]>[0], answer: Awaited<ReturnType<Gateway["call"]>>): void {
  if (answer.status !== "answered" || answer.output === null || typeof answer.output !== "object") return;
  // The draft without sources that takes the place of one no source backs (Dec 21) isn't this draft's evidence.
  if (request.kind === "wording_sketch" || request.kind === "argument_sketch") return;
  const said = answer.output as Record<string, unknown>;
  if (request.kind === "check") {
    const { address, sourceText } = request.input as CheckInput;
    const [verdict, quote] = [asText(said.verdict), asText(said.quote)];
    (evidence.rewrite ?? evidence).checks.push({ address, verdict, quote, basis: asText(said.basis), limits: asText(said.limits), outcome: outcomeOf(verdict, quote, sourceText) });
  } else if (request.step === REWRITE_STEP) {
    evidence.rewrite = { gaveUp: said.givesUp === true, wording: asText(said.wording), context: asText(said.context), checks: [] };
  } else if (request.step === "write") {
    evidence.wording = asText(said.wording);
    evidence.context = asText(said.context);
    evidence.citations = (Array.isArray(said.citations) ? (said.citations as { page: number; title: string }[]) : []).map(({ page, title }) => ({ page, title }));
  }
}

// The run.

/** What one draft did and cost. `draft` is the model's wording for an invented steelman, for the builder to read. */
export interface LiveRow {
  steelman: string;
  kind: LiveKind;
  job: string;
  /** False when the run stopped during this draft, so its cost isn't a whole draft's. */
  complete: boolean;
  status: string;
  reason: string | null;
  posted: boolean;
  /** Why no source backed the draft, when the app went on to write one without sources (Dec 21). `draft` is then that one. */
  withoutSources?: NoSource;
  searches: number;
  pagesRead: number;
  checks: number;
  citationsKept: number;
  inputTokens: number;
  outputTokens: number;
  searchFeeUsd: number | null;
  /** The check calls' cost. */
  checksUsd: number;
  /** For a draft the app rewrote: how the rewrite ended, and what its call cost. Its check is among the checks. */
  rewrite?: { ended: RewriteEnding | null; usd: number };
  /** What the app recorded, which rests on OpenRouter's reported costs. */
  appCostUsd: number;
  /** What the draft cost, with the search's fee when the key shows one that wasn't reported. */
  totalUsd: number;
  draft: string;
  /** What the draft wrote and cited and what each check said, posted or not, or null when it never wrote. */
  evidence: LiveEvidence | null;
  calls: LiveCall[];
}

export interface LiveRun {
  rows: LiveRow[];
  planned: number;
  /** What the run counted against its limit. */
  spentUsd: number;
  /** What OpenRouter reported over the whole run, and what the key was charged for it, or null when the key couldn't be read. */
  reportedUsd: number;
  keyUsd: number | null;
  limitUsd: number;
  stopped: string | null;
}

export interface LiveRunOptions {
  steelmen: readonly Steelman[];
  /** The throwaway database, as its owner, which only sets up accounts and boards. */
  admin: pg.Client;
  /** The app's own services on the same database, as the app's role. */
  services: JobServices;
  reader: Reader;
  key: string;
  send: OpenRouterFetch;
  readUsage: () => Promise<number | null>;
  wait: (ms: number) => Promise<void>;
  limitUsd: number;
  /** Which drafts to run on each steelman. Both by default. */
  kinds?: readonly LiveKind[];
  models?: readonly ModelPrice[];
  onRow?: (run: LiveRun) => void;
}

/** Runs a row's draft and a side's draft (or only one of `kinds`) on each steelman, one at a time, and stops at the limit or at a draft's cap. */
export async function runLiveDrafts({ steelmen, admin, services, reader, key, send, readUsage, wait, limitUsd, kinds = LIVE_KINDS, models = MODELS, onRow = () => {} }: LiveRunOptions): Promise<LiveRun> {
  for (const steelman of steelmen) if (steelman.invented !== true) throw new Error(`The steelman ${steelman.id} isn't marked as invented, so the script doesn't run on it.`);
  const check = models.find((model) => model.id === CHECK.model);
  if (!check) throw new Error("The evidence check's model has no price.");
  const { state, fetch, prepare, keyTotal } = meter({ send, readUsage, wait, limitUsd, models });
  const gateways = routedGateway({
    check: openRouterGateway({ key, model: check.id, price: check.price, fetch }),
    drafts: openRouterDraftsGateway({ key, routes: draftRoutes(models), fetch, estimate: () => false }),
  });
  // A step the app's own gateway refuses to send, for its cap or any other reason, would make a draft look cheaper than it is.
  let evidence: LiveEvidence = { wording: "", context: "", citations: [], checks: [] };
  const gateway: Gateway = {
    takeCounts: (job) => gateways.takeCounts?.(job) ?? null,
    async call(request) {
      const sent = state.calls.length;
      const answer = await gateways.call(request);
      if (answer.status === "failed" && state.calls.length === sent) state.stopped ??= `The app's gateway sent nothing for a ${request.kind === "check" ? "check" : request.step}, so the run stopped. It said: ${answer.reason}`;
      keep(evidence, request, answer);
      return answer;
    },
  };
  const run: LiveRun = { rows: [], planned: steelmen.length * kinds.length, spentUsd: 0, reportedUsd: 0, keyUsd: null, limitUsd, stopped: null };
  for (const steelman of steelmen) {
    for (const kind of kinds) {
      await prepare(priceOf(kind).costCapUsd);
      const at = await seed(admin, services, steelman, kind);
      const target = kind === "wording_draft" ? { argument: at.argumentIds[steelman.row.option]![steelman.row.argument]!, focus: steelman.row.note } : { option: at.options[steelman.side.option]!, focus: steelman.side.note };
      const started = await startJob(services, { kind, board: at.board, person: at.asker, promptVersion: draftPromptVersion(kind), ...target }, () => {});
      if (started.status !== "started") throw new Error(`The draft on ${steelman.id} wasn't started: ${JSON.stringify(started)}.`);
      const job = started.job.job;
      evidence = { wording: "", context: "", citations: [], checks: [] };
      let pagesRead = 0;
      let citationsKept = 0;
      let rewriteEnded: RewriteEnding | null = null;
      let noSource: NoSource | undefined;
      const result = await runJob(services, gateway, job, {
        wording_draft: wordingDraftRunner({ reader, ids: services.ids, log: (line) => ((pagesRead = line.sourcesRead + line.newPagesRead), (citationsKept = line.citationsKept), (noSource = line.noSource)) }),
        argument_draft: argumentDraftRunner({ reader, ids: services.ids, log: (line) => ((pagesRead = line.pagesRead), (citationsKept = line.citationsKept), (rewriteEnded = line.rewriteEnded ?? null), (noSource = line.noSource)) }),
      });
      if (result.status === "failed" && result.reason === "over_cap") state.stopped ??= `A draft passed the app's own cap of ${Math.round(state.capUsd * 100)}¢, so the run stopped.`;
      const posted = (await admin.query<{ wording: string }>("select wording from version_revision where origin_job = $1 and rev = 1", [job])).rows[0];
      const sum = (of: (call: LiveCall) => number, calls = state.calls) => calls.reduce((total, call) => total + of(call), 0);
      const checks = state.calls.filter((call) => call.step === "check");
      const rewrite = state.calls.find((call) => call.step === "rewrite");
      run.rows.push({
        steelman: steelman.id,
        kind,
        job,
        complete: state.stopped === null,
        status: result.status,
        reason: result.status === "failed" ? result.reason : null,
        posted: posted !== undefined,
        ...(noSource ? { withoutSources: noSource } : {}),
        searches: sum((call) => call.searches),
        pagesRead,
        checks: checks.length,
        citationsKept,
        inputTokens: sum((call) => call.inputTokens),
        outputTokens: sum((call) => call.outputTokens),
        searchFeeUsd: state.calls.find((call) => call.step === "search")?.feeUsd ?? null,
        checksUsd: sum((call) => call.countedUsd, checks),
        ...(rewrite ? { rewrite: { ended: rewriteEnded, usd: rewrite.countedUsd } } : {}),
        appCostUsd: "costUsd" in result ? result.costUsd : 0,
        totalUsd: sum((call) => call.countedUsd),
        draft: posted?.wording ?? "",
        evidence: evidence.wording === "" ? null : evidence,
        calls: state.calls,
      });
      run.spentUsd = state.spentUsd;
      run.reportedUsd = state.reportedUsd;
      run.stopped = state.stopped;
      onRow(run);
      if (state.stopped !== null) break;
    }
    if (state.stopped !== null) break;
  }
  run.keyUsd = await keyTotal();
  onRow(run);
  return run;
}

// The summary.

export interface LiveSummary {
  planned: number;
  spentUsd: number;
  reportedUsd: number;
  keyUsd: number | null;
  stopped: string | null;
  /** One verdict for the run: the searches' own when they all agree, and unclear otherwise. */
  fee: Fee;
  meanFeeUsd: number | null;
  kinds: { kind: LiveKind; drafts: number; posted: number; meanUsd: number; p95Usd: number; maxUsd: number; meanInputTokens: number; meanOutputTokens: number; meanChecksUsd: number; rewritten: number; rewrittenPosted: number; rewriteEndings: Record<string, number>; reasons: Record<string, number>; withoutSources: number }[];
}

const mean = (values: readonly number[]) => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length);

/** Whether the key was charged, over the whole run, what OpenRouter reported. Then every reported cost is a real one, fee and all, whatever single readings said. */
const settled = (run: LiveRun) => run.keyUsd !== null && run.reportedUsd > 0 && Math.abs(run.keyUsd - run.reportedUsd) <= NO_DIFFERENCE_USD && run.rows.every((row) => row.calls.every((call) => call.reportedUsd !== null));

/** What a draft cost: what was reported once the run is settled, and what the run counted until then. */
const costOf = (run: LiveRun, row: LiveRow) => (settled(run) ? row.calls.reduce((sum, call) => sum + (call.reportedUsd ?? 0), 0) : row.totalUsd);

/** Each kind's costs over its whole drafts. One the run stopped in is left out. */
export function summarizeLive(run: LiveRun): LiveSummary {
  const searches = run.rows.flatMap((row) => row.calls).filter((call) => call.step === "search");
  const verdicts = new Set(searches.map((call) => call.fee));
  const charged = searches.some((call) => call.fee === "included") && !verdicts.has("not_included");
  const fees = searches.map((call) => call.feeUsd).filter((fee): fee is number => fee !== null);
  return {
    planned: run.planned,
    spentUsd: run.spentUsd,
    reportedUsd: run.reportedUsd,
    keyUsd: run.keyUsd,
    stopped: run.stopped,
    fee: charged && settled(run) ? "included" : verdicts.size === 1 ? ([...verdicts][0] ?? "unclear") : "unclear",
    meanFeeUsd: fees.length === 0 ? null : mean(fees),
    kinds: LIVE_KINDS.map((kind) => {
      const rows = run.rows.filter((row) => row.kind === kind && row.complete);
      const costs = rows.map((row) => costOf(run, row)).sort((a, b) => a - b);
      const reasons: Record<string, number> = {};
      for (const row of rows) if (row.reason !== null) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
      const rewritten = rows.filter((row) => row.rewrite !== undefined);
      const rewriteEndings: Record<string, number> = {};
      for (const row of rewritten) rewriteEndings[row.rewrite!.ended ?? "stopped"] = (rewriteEndings[row.rewrite!.ended ?? "stopped"] ?? 0) + 1;
      return {
        kind,
        drafts: rows.length,
        posted: rows.filter((row) => row.posted).length,
        meanUsd: mean(costs),
        p95Usd: costs[Math.ceil(0.95 * costs.length) - 1] ?? 0,
        maxUsd: costs.at(-1) ?? 0,
        meanInputTokens: mean(rows.map((row) => row.inputTokens)),
        meanOutputTokens: mean(rows.map((row) => row.outputTokens)),
        meanChecksUsd: mean(rows.map((row) => row.checksUsd)),
        rewritten: rewritten.length,
        rewrittenPosted: rewritten.filter((row) => row.posted).length,
        rewriteEndings,
        reasons,
        withoutSources: rows.filter((row) => row.withoutSources !== undefined).length,
      };
    }),
  };
}

/** How many side drafts were rewritten once, how many of those were posted, and what a rewrite's own call cost. */
function rewriteCounts(rows: readonly LiveRow[], round: (usd: number) => number) {
  const rewritten = rows.filter((row) => row.rewrite !== undefined);
  return { rewritten: rewritten.length, rewrittenPosted: rewritten.filter((row) => row.posted).length, meanRewriteCostUsd: round(mean(rewritten.map((row) => row.rewrite!.usd))) };
}

/** One run's counts and costs for a kind. */
function liveCounts(kind: LiveKind, run: LiveRun) {
  if (!settled(run)) throw new Error("The run's costs aren't settled, because the key's charge over the run doesn't match what OpenRouter reported.");
  const rows = run.rows.filter((row) => row.kind === kind && row.complete);
  // Each cost is kept to a millionth of a dollar, which is finer than the prices it sets.
  const round = (usd: number) => Math.round(usd * 1e6) / 1e6;
  const fees = rows.map((row) => row.searchFeeUsd).filter((fee): fee is number => fee !== null);
  return {
    drafts: rows.length,
    posted: rows.filter((row) => row.posted).length,
    noCitation: rows.filter((row) => row.reason === "no_citation").length,
    checks: rows.reduce((sum, row) => sum + row.checks, 0),
    citationsKept: rows.reduce((sum, row) => sum + row.citationsKept, 0),
    meanCostUsd: round(mean(rows.map((row) => costOf(run, row)))),
    costsUsd: rows.map((row) => round(costOf(run, row))).sort((a, b) => a - b),
    meanSearchFeeUsd: round(mean(fees)),
    ...(kind === "argument_draft" ? rewriteCounts(rows, round) : {}),
    meanInputTokens: Math.round(mean(rows.map((row) => row.inputTokens))),
    meanOutputTokens: Math.round(mean(rows.map((row) => row.outputTokens))),
  };
}

/**
 * A kind's result file for evals/results/: each draft's cost, counts, and the fingerprint of its prompts, and no text.
 * `repeat` is a later run on some of the same steelmen. It is kept apart, because a repeat of chosen steelmen says what
 * a draft costs and not how often one is posted.
 */
export function liveResult(kind: LiveKind, run: LiveRun, repeat?: LiveRun) {
  const { model } = DRAFTS[kind];
  return {
    kind,
    fingerprints: { [model]: draftFingerprint(kind) },
    models: [{ model, live: liveCounts(kind, run), ...(repeat ? { liveRepeat: liveCounts(kind, repeat) } : {}) }],
  };
}

const FEE_SENTENCES: Record<Fee, string> = {
  included: "OpenRouter's reported cost includes the search's fee.",
  not_included: "OpenRouter's reported cost leaves out the search's fee.",
  no_fee_seen: "The key was charged no fee for the searches beyond their tokens.",
  unclear: "The run can't tell whether OpenRouter's reported cost includes the search's fee.",
};
const cents = (usd: number) => `${(usd * 100).toFixed(2)}¢`;
const KIND_NAMES: Record<LiveKind, string> = { wording_draft: "Row drafts", argument_draft: "Side drafts" };

/** The summary as sentences for the builder. */
export function summaryText(summary: LiveSummary): string {
  const lines = ["# Whole drafts with a live search", "", `The run counted $${summary.spentUsd.toFixed(4)} against its limit.`, `OpenRouter reported $${summary.reportedUsd.toFixed(4)} in all${summary.keyUsd === null ? ", and the key's own total couldn't be read." : `, and the key was charged $${summary.keyUsd.toFixed(4)} over the run.`}`, ...(summary.stopped === null ? [] : [summary.stopped]), "", "## The search's fee", "", FEE_SENTENCES[summary.fee]];
  if (summary.meanFeeUsd !== null) lines.push(`A search cost ${cents(summary.meanFeeUsd)} on average beyond its tokens, by what the key was charged.`);
  for (const one of summary.kinds) {
    lines.push("", `## ${KIND_NAMES[one.kind]}`, "", `${one.posted} of ${one.drafts} drafts were posted.`);
    for (const [reason, count] of Object.entries(one.reasons)) lines.push(`${count} of ${one.drafts} ended with the reason ${reason}.`);
    if (one.withoutSources > 0) lines.push(`For ${one.withoutSources} of ${one.drafts}, no source backed the draft, so the app asked for one without sources.`);
    if (one.rewritten > 0) {
      lines.push(`The app rewrote ${one.rewritten} of them once, and ${one.rewrittenPosted} of those ${one.rewrittenPosted === 1 ? "was" : "were"} posted.`);
      for (const [ending, count] of Object.entries(one.rewriteEndings)) lines.push(`${count} of ${one.rewritten} rewrites ended with ${ending}.`);
    }
    if (one.drafts === 0) continue;
    lines.push(`A draft cost ${cents(one.meanUsd)} on average, and the dearest cost ${cents(one.maxUsd)}.`);
    lines.push(`It used ${Math.round(one.meanInputTokens)} input tokens and ${Math.round(one.meanOutputTokens)} output tokens on average, and its checks cost ${cents(one.meanChecksUsd)}.`);
  }
  return `${lines.join("\n")}\n`;
}

/** Writes every row and the summary. The script calls it after each draft, so a run that breaks keeps what it paid for. */
export function writeLiveRun(outDir: string, run: LiveRun): void {
  mkdirSync(outDir, { recursive: true });
  const summary = summarizeLive(run);
  writeFileSync(join(outDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(outDir, "summary.md"), summaryText(summary));
  // The two files a settled run can commit under evals/results/.
  if (settled(run)) for (const kind of LIVE_KINDS) if (run.rows.some((row) => row.kind === kind)) writeFileSync(join(outDir, `${draftFingerprint(kind)}-live.json`), `${JSON.stringify(liveResult(kind, run), null, 2)}\n`);
}
