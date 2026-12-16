// The drafts without sources (M4g-7, K-03, K-04, A-03, A-05; the builder's
// decision of December 15, ai-buildout.md §13, answer 31). A wording sketch
// writes a clearer wording at the end of a row, and an argument sketch a new
// argument at the bottom of a side, each for 1 credit, from the steelman's own
// text alone: nothing is read, opened, or searched.
//
// read    sketchView, with no transaction open, returns the question, each
//         option's name, the first wording of every argument on every side
//         that is neither hidden nor deleted, the row's wordings (for a
//         wording, with no context), and the note, cut to about 30,000
//         characters from the far side first, so the asker's side stays
//         whole. It returns no source, no context, no comment, and no
//         username.
// write   One model call, with M4g-9's prompts and an output cap of 1,500
//         tokens.
// save    As the asker through writeToBoard, in one change with the job's
//         result: the wording or the argument, with no sources and with
//         origin_job set. A wording from this kind cites nothing, which
//         departs from M4f's rule that a row's draft keeps the first
//         wording's sources: it read none of them.
//
// M4f-2's duplicate rule (draft_same) and M4g-3's check that the argument is
// new to the side (not_new) still apply. An argument sketch's answer names its
// option first, and one that names another option is unusable (Dec 16). Every ending without a post fails
// the job and gives the credit back. The log line holds counts only.

import { can, closedSince } from "@steelman/shared";
import type { BoardSnapshot, IdSource } from "@steelman/shared";
import { entryTo } from "../access.ts";
import { aiOn } from "../ai-switches.ts";
import { readSnapshot } from "../read.ts";
import { argumentNow } from "../votes.ts";
import { writeToBoard } from "../write-path.ts";
import type { Services } from "../write-path.ts";
import { insertVersion } from "../writing.ts";
import { inSharedOrder, notNew, sideArguments } from "./argument-draft.ts";
import { SKETCH_CONTEXT_MAX, sketchSideName, type SketchRequestInput } from "./draft-model.ts";
import type { Gateway } from "./gateway.ts";
import { finishJobIn, setStep } from "./jobs.ts";
import { failRun, plus } from "./run.ts";
import type { KindRun, RunFailure, RunResult } from "./run.ts";
import { activeAccount, cleanDraft, rowWordings, sameKey, unusableDraft, unusableText } from "./wording-draft.ts";

/** About the most characters of the steelman's text a draft without sources sends. */
export const SKETCH_VIEW_MAX = 30_000;

export type SketchKind = "wording_sketch" | "argument_sketch";

/** What the sketch is for: a row (for a wording) or a side (for an argument). */
export type SketchTarget = { argument: string } | { option: string };

const sizeOf = (view: SketchRequestInput): number =>
  view.question.length +
  view.options.reduce((sum, option) => sum + option.name.length + option.arguments.reduce((n, text) => n + text.length, 0), 0) +
  (view.row ?? []).reduce((sum, one) => sum + one.wording.length, 0) +
  (view.focus?.length ?? 0);

/**
 * What a draft without sources may see, from the steelman as the job reads it: no source, no context, no comment, and
 * no username. Over SKETCH_VIEW_MAX, the other sides' arguments are dropped from the far side first and from the bottom
 * of each, so the asker's side stays whole.
 */
export function sketchView(steelman: BoardSnapshot, target: SketchTarget, note: string | null): SketchRequestInput {
  const options = steelman.options.filter((one) => !one.deleted).sort((a, b) => a.position - b.position);
  const asked = "option" in target ? target.option : steelman.arguments.find((one) => one.id === target.argument)?.optionId;
  const focus = note === null || note.trim() === "" ? null : note.trim();
  const view: SketchRequestInput = {
    question: steelman.board.question,
    options: options.map((option) => ({ name: option.name, arguments: sideArguments(steelman, option.id).map((one) => one.wording) })),
    focus,
  };
  if ("option" in target) view.side = options.findIndex((one) => one.id === target.option) + 1;
  else {
    const readable = steelman.versions.filter((row) => row.argumentId === target.argument && !row.deleted && !row.hidden && row.wording !== null);
    view.row = inSharedOrder(readable, steelman.order.versions[target.argument] ?? []).map((row) => ({ wording: row.wording!, context: "" }));
  }
  const askedPlace = options.findIndex((one) => one.id === asked);
  for (let place = options.length - 1; place >= 0 && sizeOf(view) > SKETCH_VIEW_MAX; place--) {
    if (place === askedPlace) continue;
    const side = view.options[place]!.arguments;
    while (side.length > 0 && sizeOf(view) > SKETCH_VIEW_MAX) side.pop();
  }
  return view;
}

/**
 * Whether the option an argument sketch's answer names is the one it was asked to argue for: the same text once spaces
 * are trimmed and collapsed (Dec 16). A different word, a different letter's case, the side's number, or no name at all
 * doesn't match.
 */
export function sameOption(said: unknown, name: string): boolean {
  const plain = (text: string) => text.replace(/\s+/gu, " ").trim();
  return typeof said === "string" && plain(said) !== "" && plain(said) === plain(name);
}

/** The one line each draft without sources logs: counts only, and never a wording, a note, or the steelman's text. */
export interface SketchLine {
  severity: "INFO" | "WARNING";
  message: string;
  job: string;
  kind: SketchKind;
  status: RunResult["status"];
  reason?: RunFailure;
  wordingsSent: number;
  modelCalls: number;
  costUsd: number;
}

export type SketchLog = (line: SketchLine) => void;

class EndedMeanwhile extends Error {}
class StopBeforeSave extends Error {
  constructor(readonly reason: RunFailure) {
    super(reason);
  }
}

interface Tally {
  wordingsSent: number;
  modelCalls: number;
  costUsd: number;
}

/** Why the sketch may no longer post: the asker's account, their role on a steelman that isn't closed, or AI turned off. */
async function whyStop({ db, clock }: Services, board: string, asker: string): Promise<RunFailure | null> {
  const found = await db.selectFrom("board").select(["closed_at", "closes_at"]).where("id", "=", board).executeTakeFirst();
  if (!found) return "no_longer_allowed";
  if (!(await db.transaction().execute((trx) => activeAccount(trx, asker)))) return "no_longer_allowed";
  const { role } = await entryTo(db, board, asker);
  if (can(asker, role, "add", { closed: closedSince({ closedAt: found.closed_at, closesAt: found.closes_at }, clock.now()) !== null })) return "no_longer_allowed";
  if (!(await aiOn(db, board, asker, "drafts")).on) return "ai_turned_off";
  return null;
}

async function runSketch(services: Services, gateway: Gateway, ids: IdSource, job: string, tally: Tally): Promise<RunResult> {
  const { db, clock } = services;
  const fail = (reason: RunFailure) => failRun(services, job, reason, tally.costUsd);
  const endedMeanwhile = (): RunResult => ({ status: "ended_meanwhile", costUsd: tally.costUsd });

  const row = await db.selectFrom("ai_job").select(["kind", "board_id", "argument_id", "option_id", "asked_by", "focus", "cost_cap_usd", "prompt_version"]).where("id", "=", job).executeTakeFirstOrThrow();
  const kind = row.kind as SketchKind;
  const { board_id: board, asked_by: asker } = row;
  const gone: RunFailure = kind === "wording_sketch" ? "argument_gone" : "option_gone";
  const capUsd = Number(row.cost_cap_usd);

  // Read: the steelman as the asker sees it, with no transaction left open.
  if ((await setStep(services, job, "write")) !== "set") return endedMeanwhile();
  let target: SketchTarget;
  if (kind === "wording_sketch") {
    const argument = row.argument_id === null ? null : await db.transaction().execute((trx) => argumentNow(trx, board, row.argument_id!));
    if (!argument || argument.deleted_at !== null) return await fail(gone);
    target = { argument: argument.id };
  } else {
    if (row.option_id === null) return await fail("error");
    target = { option: row.option_id };
  }
  const steelman = await readSnapshot(db, board, asker);
  if (steelman === null) return await fail(gone);
  if ("option" in target && !steelman.options.some((one) => one.id === row.option_id && !one.deleted)) return await fail(gone);
  if ("argument" in target && !steelman.arguments.some((one) => one.id === (target as { argument: string }).argument && !one.deleted)) return await fail(gone);
  const view = sketchView(steelman, target, row.focus);
  tally.wordingsSent = view.options.reduce((sum, option) => sum + option.arguments.length, 0) + (view.row?.length ?? 0);
  if (view.row !== undefined && view.row.length === 0) return await fail(gone);

  // Write, once the draft has asked again whether it may still post (the second reader, Dec 15): the steelman closed,
  // the asker's role or account, or AI or drafts turned off stop it before the model call is paid for.
  const stop = await whyStop(services, board, asker);
  if (stop) return await fail(stop);
  const answer = await gateway.call({ job, kind, step: "write", promptVersion: row.prompt_version ?? "none", input: view, maxCostUsd: capUsd });
  tally.modelCalls++;
  tally.costUsd = plus(tally.costUsd, answer.costUsd);
  if (answer.status !== "answered") return await fail(answer.status);
  if (tally.costUsd > capUsd) return await fail("over_cap");
  const said = (typeof answer.output === "object" && answer.output !== null ? answer.output : {}) as { option?: unknown; wording?: unknown; context?: unknown };
  if (typeof said.wording !== "string") return await fail("failed");
  const wording = cleanDraft(said.wording);
  const context = kind === "argument_sketch" && typeof said.context === "string" ? cleanDraft(said.context) : "";
  if (unusableDraft(wording) || unusableText(context, SKETCH_CONTEXT_MAX)) return await fail("draft_unusable");
  // An argument for another option, or for no option named, is unusable too: it is never posted, and the credit comes back.
  if (kind === "argument_sketch" && !sameOption(said.option, sketchSideName(view))) return await fail("draft_unusable");
  if (kind === "argument_sketch") {
    const side = steelman.versions.filter((one) => !one.deleted && !one.hidden && one.wording !== null && steelman.arguments.some((a) => a.id === one.argumentId && a.optionId === row.option_id && !a.deleted));
    if (notNew(wording, side.map((one) => one.wording!))) return await fail("not_new");
  }

  // Save, as the asker's own write, ending the job in the same transaction.
  const { model, costUsd } = { model: answer.model, costUsd: tally.costUsd };
  const counts = { wordings: tally.wordingsSent, sources: 0, sourcesRead: 0 };
  const version = ids.itemId();
  const argumentId = ids.itemId();
  try {
    const written = await writeToBoard(db, clock, board, asker, {
      action: "add",
      load: async (trx) => {
        const found =
          "argument" in target
            ? await argumentNow(trx, board, target.argument)
            : ((await trx.selectFrom("option").select(["id", "deleted_at"]).where("id", "=", target.option).where("board_id", "=", board).executeTakeFirst()) ?? null);
        if (found === null) return null;
        if (!(await activeAccount(trx, asker))) throw new StopBeforeSave("no_longer_allowed");
        if (!(await aiOn(trx, board, asker, "drafts")).on) throw new StopBeforeSave("ai_turned_off");
        return found;
      },
      stale: async (trx, found) => {
        if (found.deleted_at !== null) throw new StopBeforeSave(gone);
        if (kind === "wording_sketch" && (await rowWordings(trx, board, found.id)).some((other) => sameKey(other.wording) === sameKey(wording))) throw new StopBeforeSave("draft_same");
        return null;
      },
      change: async (trx, found, seq) => {
        const at = clock.now();
        if ((await finishJobIn(trx, job, { costUsd, model }, at)) !== "done") throw new EndedMeanwhile();
        let argument = found.id;
        if (kind === "argument_sketch") {
          argument = argumentId;
          await trx.insertInto("argument").values({ id: argument, board_id: board, option_id: found.id, created_by: asker, created_at: at, created_seq: seq, changed_seq: seq }).execute();
        }
        await insertVersion(trx, clock, { boardId: board, argumentId: argument, person: asker, seq, id: version, wording, context, originJob: job });
        await trx.updateTable("ai_job").set({ version_id: version, rev: 1, draft_counts: JSON.stringify(counts), focus: null }).where("id", "=", job).execute();
        return "done";
      },
    });
    if (written.status === "done") return { status: "done", costUsd, model };
    if (written.status === "not_found") return await fail(gone);
    if (written.status === "refused") return await fail("no_longer_allowed");
    return await fail("error");
  } catch (error) {
    if (error instanceof EndedMeanwhile) return endedMeanwhile();
    if (error instanceof StopBeforeSave) return await fail(error.reason);
    throw error;
  }
}

const QUIET_REASONS: readonly RunFailure[] = ["draft_same", "not_new", "argument_gone", "option_gone", "ai_turned_off", "no_longer_allowed"];

/** Both drafts without sources, for the runner (runJob's `kinds.wording_sketch` and `kinds.argument_sketch`). */
export function sketchRunner({ ids, log = (line) => console.log(JSON.stringify(line)) }: { ids: IdSource; log?: SketchLog }): KindRun {
  return async (services, gateway, job) => {
    const tally: Tally = { wordingsSent: 0, modelCalls: 0, costUsd: 0 };
    let kind: SketchKind = "wording_sketch";
    let result: RunResult;
    try {
      kind = (await services.db.selectFrom("ai_job").select("kind").where("id", "=", job).executeTakeFirstOrThrow()).kind as SketchKind;
      result = await runSketch(services, gateway, ids, job, tally);
    } catch {
      try {
        result = await failRun(services, job, "error", tally.costUsd);
      } catch {
        result = { status: "failed", reason: "error", costUsd: tally.costUsd };
      }
    }
    const reason = result.status === "failed" ? result.reason : undefined;
    log({
      severity: reason !== undefined && !QUIET_REASONS.includes(reason) ? "WARNING" : "INFO",
      message: "The runner finished a draft without sources.",
      job,
      kind,
      status: result.status,
      ...(reason === undefined ? {} : { reason }),
      ...tally,
    });
    return result;
  };
}
