// The evidence check's job (M4e-5, K-02, K-04; plans/ai-buildout.md §4, and
// the M4e backlog's choices). The runner hands a claimed check job to the
// function checkRunner makes, which runs its three steps:
//
//   read   The revision's cited sources, in the order the board lists them
//          (by the source's ID), at most 5. A source marked unavailable, or
//          with no web link, isn't fetched. A page read from the same link in
//          the last 30 days is reused; otherwise the reader asks the fetcher,
//          and what came back is saved as a snapshot.
//   judge  One model call for each source read, with the wording, the saved
//          text, and the address it came from, and a look for a stop before
//          each. A "supports" or "partly" whose quote isn't in the saved text
//          word for word (quote.ts) becomes quote_dropped, and "not enough to
//          judge" gives no verdict.
//   save   One transaction takes the board's change number, writes the result
//          and its sources, stamps the wording's row (check-results.ts), and
//          ends the job, so the result and the job's end commit together.
//
// How it ends. With a verdict on at least one source, the job is done and
// charged, and the wording's verdict comes from the sources' by the
// prototype's rule. With none, the result is still saved, so the board shows
// why, and the job fails with read_nothing and is refunded; when nothing was
// read, the model is never called. A refusal, a failure, or a total cost over
// the cap on any call fails the job, refunds it, and saves no result. A
// wording or steelman deleted meanwhile fails it with wording_gone, refunded
// and unsaved. A stop ends it with no result.
//
// No transaction is open while the reader or the model is called: each read
// and write here is its own short statement or transaction.
//
// Each check logs one line with its job, its counts, and its cost. The line
// never holds a wording, an address, a quote, or a source's text (§8).

import { MAX_CHECK_SOURCES, webLink } from "@steelman/shared";
import type { CheckOutcome, CheckVerdict } from "@steelman/shared";
import { MAX_BASIS_CHARS, MAX_LIMITS_CHARS, MAX_QUOTE_CHARS, VERDICTS } from "../ai/model.ts";
import type { Verdict } from "../ai/model.ts";
import { checkQuote } from "../ai/quote.ts";
import { saveCheckResult, saveSnapshot } from "../check-results.ts";
import type { NewCheckSource } from "../check-results.ts";
import type { Services } from "../write-path.ts";
import { CHECK } from "./check-model.ts";
import type { Gateway } from "./gateway.ts";
import { failJobIn, finishJobIn, setStep } from "./jobs.ts";
import type { CheckInput } from "./openrouter.ts";
import type { Reader } from "./reader.ts";
import { failRun, plus } from "./run.ts";
import type { KindRun, RunFailure, RunResult } from "./run.ts";

/** The most sources one check reads, for its 1 credit whatever the number. The start (jobs.ts) asks the same rule. */
export { MAX_CHECK_SOURCES };

/** How long a page that was read may be reused by a later check of the same source and link. */
export const SNAPSHOT_REUSE_DAYS = 30;

const DAY = 24 * 60 * 60_000;

/** The one line each check logs. It names the job and counts, and holds no wording, address, quote, or text. */
export interface CheckLine {
  severity: "INFO" | "WARNING";
  message: string;
  job: string;
  status: RunResult["status"];
  reason?: RunFailure;
  /** How many sources the check was given: the first 5 cited. */
  sourcesGiven: number;
  /** How many the fetcher read for this check. */
  sourcesRead: number;
  /** How many it reused from a page read in the last 30 days. */
  sourcesReused: number;
  /** How many weren't read: dead links, pages the fetcher couldn't read, and sources with no link or marked unavailable. */
  sourcesNotRead: number;
  /** How many sources ended with each outcome, when the check got that far. */
  outcomes: Partial<Record<CheckOutcome, number>>;
  modelCalls: number;
  costUsd: number;
}

export type CheckLog = (line: CheckLine) => void;

/** Prints the line as one JSON line, as Cloud Logging reads the runner's lines. */
export const printCheckLine: CheckLog = (line) => console.log(JSON.stringify(line));

/** A page the check has the text of: its saved text, the address it came from, and its snapshot. */
interface Page {
  text: string;
  address: string;
  snapshot: string;
}

/** One source the check was given: a page to judge, or the outcome of a source that wasn't read. */
type Slot = { source: string; page: Page } | { source: string; page: null; unread: NewCheckSource };

/** What one check did, for its log line. */
interface Tally {
  given: number;
  read: number;
  reused: number;
  notRead: number;
  modelCalls: number;
  costUsd: number;
  outcomes: Partial<Record<CheckOutcome, number>>;
}

/** Thrown inside the save's transaction when the job ended meanwhile, so the result is rolled back with it. */
class EndedMeanwhile extends Error {}

/** The model's answer for one source, when it has the check's shape. */
function checkAnswer(output: unknown): { verdict: Verdict; quote: string; basis: string; limits: string } | null {
  if (typeof output !== "object" || output === null) return null;
  const { verdict, quote, basis, limits } = output as Record<string, unknown>;
  if (typeof verdict !== "string" || !(VERDICTS as readonly string[]).includes(verdict)) return null;
  if (typeof quote !== "string" || typeof basis !== "string" || typeof limits !== "string") return null;
  return { verdict: verdict as Verdict, quote, basis, limits };
}

/** One source's outcome from the model's answer. A quote is kept only when it is in the saved text word for word. */
function judged(source: string, page: Page, answer: NonNullable<ReturnType<typeof checkAnswer>>): NewCheckSource {
  const found = checkQuote(answer.quote, page.text) === "found";
  const said = { basis: answer.basis.slice(0, MAX_BASIS_CHARS), limits: answer.limits.slice(0, MAX_LIMITS_CHARS) };
  const quote = found ? answer.quote.slice(0, MAX_QUOTE_CHARS) : null;
  const base = { source, snapshot: page.snapshot };
  if (answer.verdict === "supports" || answer.verdict === "partly") return found ? { ...base, outcome: answer.verdict, quote, ...said } : { ...base, outcome: "quote_dropped" };
  if (answer.verdict === "doesn't support") return { ...base, outcome: "doesnt", quote, ...said };
  return { ...base, outcome: "not_enough", quote: null, ...said };
}

/** The wording's verdict by the prototype's rule: supports when every verdict does, doesn't when every one doesn't, and partly otherwise. */
export function wordingVerdict(sources: readonly NewCheckSource[]): CheckVerdict {
  const verdicts = sources.map((source) => source.outcome).filter((outcome) => outcome === "supports" || outcome === "partly" || outcome === "doesnt");
  if (verdicts.length === 0) return "unread";
  if (verdicts.every((verdict) => verdict === "supports")) return "supports";
  if (verdicts.every((verdict) => verdict === "doesnt")) return "doesnt";
  return "partly";
}

/** Reads one source with a web link: a page read from the same link in the last 30 days, or the reader's answer, saved as a snapshot. */
async function readSource(services: Services, reader: Reader, board: string, source: string, link: string, tally: Tally): Promise<Slot> {
  const { db, clock } = services;
  const now = clock.now();
  const kept = await db
    .selectFrom("source_snapshot")
    .select(["id", "text", "final_url"])
    .where("board_id", "=", board)
    .where("source_id", "=", source)
    .where("asked_url", "=", link)
    .where("read", "=", true)
    .where("text", "is not", null)
    .where("fetched_at", ">", new Date(now.getTime() - SNAPSHOT_REUSE_DAYS * DAY))
    .orderBy("fetched_at", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (kept && kept.text !== null) {
    tally.reused++;
    return { source, page: { text: kept.text, address: kept.final_url ?? link, snapshot: String(kept.id) } };
  }

  const reading = await reader.read(link);
  if (!reading.answered) return { source, page: null, unread: { source, snapshot: null, outcome: "not_read", notReadReason: "fetcher_failed" } };
  const answer = reading.answer;
  const snapshot = await saveSnapshot(db, {
    board,
    source,
    askedUrl: link,
    finalUrl: answer.finalUrl || null,
    fetchedAt: now,
    status: answer.status,
    contentType: answer.contentType || null,
    sizeBytes: answer.bytes,
    read: answer.read,
    notReadReason: answer.read ? null : answer.reason,
    textHash: answer.read ? answer.sha256 : null,
    text: answer.read ? answer.text : null,
  });
  if (answer.read) {
    tally.read++;
    return { source, page: { text: answer.text, address: answer.finalUrl || link, snapshot } };
  }
  // Only a dead link offers "Can't open it?" on the board, so it keeps its own outcome.
  return { source, page: null, unread: { source, snapshot, outcome: answer.reason === "dead_link" ? "dead_link" : "not_read", notReadReason: answer.reason } };
}

/** Runs one claimed check job from its read to its save. */
async function runCheck(services: Services, gateway: Gateway, reader: Reader, job: string, tally: Tally): Promise<RunResult> {
  const { db, clock } = services;
  const fail = (reason: RunFailure) => failRun(services, job, reason, tally.costUsd);
  const endedMeanwhile = (): RunResult => ({ status: "ended_meanwhile", costUsd: tally.costUsd });
  /** Names the step, which is also the look for a stop: false when the job ended meanwhile. */
  const stillRunning = async (step: "read" | "judge" | "save") => (await setStep(services, job, step)) === "set";

  const row = await db.selectFrom("ai_job").select(["board_id", "version_id", "rev", "cost_cap_usd", "prompt_version"]).where("id", "=", job).executeTakeFirstOrThrow();
  if (row.version_id === null || row.rev === null) return await fail("error");
  const { board_id: board, version_id: version, rev } = row;
  // The cap the job was started with, and the prompt version it records, which the OpenRouter gateway checks.
  const capUsd = Number(row.cost_cap_usd);
  const promptVersion = row.prompt_version ?? CHECK.promptVersion;

  // Read.
  if (!(await stillRunning("read"))) return endedMeanwhile();
  const wording = await db
    .selectFrom("version_revision as r")
    .innerJoin("version as v", (join) => join.onRef("v.id", "=", "r.version_id").onRef("v.board_id", "=", "r.board_id"))
    .innerJoin("board as b", "b.id", "r.board_id")
    .select("r.wording")
    .where("r.board_id", "=", board)
    .where("r.version_id", "=", version)
    .where("r.rev", "=", rev)
    .where("v.deleted_at", "is", null)
    .where("b.deleted_at", "is", null)
    .executeTakeFirst();
  if (!wording || wording.wording === null) return await fail("wording_gone");
  const cited = await db
    .selectFrom("revision_source as c")
    .innerJoin("source as s", (join) => join.onRef("s.id", "=", "c.source_id").onRef("s.board_id", "=", "c.board_id"))
    .select(["s.id", "s.locator", "s.unavailable_at"])
    .where("c.board_id", "=", board)
    .where("c.version_id", "=", version)
    .where("c.rev", "=", rev)
    .orderBy("s.id")
    .limit(MAX_CHECK_SOURCES)
    .execute();
  tally.given = cited.length;
  const slots: Slot[] = [];
  for (const source of cited) {
    const link = webLink(source.locator.trim());
    if (source.unavailable_at !== null) slots.push({ source: source.id, page: null, unread: { source: source.id, snapshot: null, outcome: "unavailable" } });
    else if (link === null) slots.push({ source: source.id, page: null, unread: { source: source.id, snapshot: null, outcome: "not_read", notReadReason: "no_link" } });
    else {
      if (!(await stillRunning("read"))) return endedMeanwhile();
      slots.push(await readSource(services, reader, board, source.id, link, tally));
    }
  }
  tally.notRead = slots.filter((slot) => slot.page === null).length;

  // Judge: one call for each page, and none when nothing was read.
  const sources: NewCheckSource[] = [];
  let model = "";
  for (const slot of slots) {
    if (slot.page === null) {
      sources.push(slot.unread);
      continue;
    }
    if (!(await stillRunning("judge"))) return endedMeanwhile();
    const input: CheckInput = { wording: wording.wording, sourceText: slot.page.text, address: slot.page.address };
    const answer = await gateway.call({ job, kind: "check", step: "judge", promptVersion, input, maxCostUsd: plus(capUsd, -tally.costUsd) });
    tally.modelCalls++;
    tally.costUsd = plus(tally.costUsd, answer.costUsd);
    if (answer.status !== "answered") return await fail(answer.status);
    if (tally.costUsd > capUsd) return await fail("over_cap");
    const said = checkAnswer(answer.output);
    if (!said) return await fail("failed");
    model = answer.model;
    sources.push(judged(slot.source, slot.page, said));
  }
  for (const source of sources) tally.outcomes[source.outcome] = (tally.outcomes[source.outcome] ?? 0) + 1;

  // Save, and end the job in the same transaction.
  if (!(await stillRunning("save"))) return endedMeanwhile();
  const verdict = wordingVerdict(sources);
  const costUsd = tally.costUsd;
  const at = clock.now();
  try {
    return await db.transaction().execute(async (trx): Promise<RunResult> => {
      const saved = await saveCheckResult(trx, { job, board, version, rev, verdict, model, promptFingerprint: promptVersion, at, sources });
      if (!saved.saved) {
        const ended = await failJobIn(trx, job, "wording_gone", at, costUsd);
        return ended === "failed" ? { status: "failed", reason: "wording_gone", costUsd } : endedMeanwhile();
      }
      if (verdict === "unread") {
        if ((await failJobIn(trx, job, "read_nothing", at, costUsd)) !== "failed") throw new EndedMeanwhile();
        return { status: "failed", reason: "read_nothing", costUsd };
      }
      if ((await finishJobIn(trx, job, { costUsd, model }, at)) !== "done") throw new EndedMeanwhile();
      return { status: "done", costUsd, model };
    });
  } catch (error) {
    if (error instanceof EndedMeanwhile) return endedMeanwhile();
    throw error;
  }
}

/** The evidence check, for the runner (runJob's `kinds.check`), reading through this reader and logging to `log`. */
export function checkRunner({ reader, log = printCheckLine }: { reader: Reader; log?: CheckLog }): KindRun {
  return async (services, gateway, job) => {
    const tally: Tally = { given: 0, read: 0, reused: 0, notRead: 0, modelCalls: 0, costUsd: 0, outcomes: {} };
    let result: RunResult;
    try {
      result = await runCheck(services, gateway, reader, job, tally);
    } catch {
      // Anything thrown: a reader or gateway that broke its promise not to, or the database gone mid-run. If the
      // database can't record the failure either, the job stays running and the sweep fails and refunds it later.
      try {
        result = await failRun(services, job, "error", tally.costUsd);
      } catch {
        result = { status: "failed", reason: "error", costUsd: tally.costUsd };
      }
    }
    const reason = result.status === "failed" ? result.reason : undefined;
    log({
      severity: reason !== undefined && reason !== "read_nothing" && reason !== "wording_gone" ? "WARNING" : "INFO",
      message: "The runner finished an evidence check.",
      job,
      status: result.status,
      ...(reason === undefined ? {} : { reason }),
      sourcesGiven: tally.given,
      sourcesRead: tally.read,
      sourcesReused: tally.reused,
      sourcesNotRead: tally.notRead,
      outcomes: tally.outcomes,
      modelCalls: tally.modelCalls,
      costUsd: tally.costUsd,
    });
    return result;
  };
}
