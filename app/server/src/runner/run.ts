// One run of one AI job (M4c-4, K-02, K-04; plans/ai-buildout.md §4, "How it
// runs on what we have" and "Credits, step by step"). Cloud Tasks delivers a
// job to the runner service (server.ts), and the in-process queue calls this
// directly under `npm run dev`.
//
//   1. Claim the job. A second delivery finds it already claimed, or ended,
//      and does nothing, so the model is never paid for twice.
//   2. For each of the kind's steps (JOB_STEPS): name the step on the job,
//      then call the gateway. Naming the step is also the look for a stop:
//      setStep answers not_running when a person stopped the job, or the
//      sweep or a switch ended it, and the run stops calling.
//   3. A refusal, a failure, a total cost over the job's cap, or anything
//      thrown fails the job with a short reason and gives the credit back
//      through failJob, recording the cost so far.
//   4. A job that gets through every step records its cost and model.
//   5. However the run ended, the job records the token and search counts its
//      calls reported (M4j-4), once. A job someone else ended while it ran
//      (a stop, a switch, or the sweep) records its cost then too.
//
// No database transaction is open while the gateway is called: every move
// here is its own short statement or transaction that has ended before the
// call, so a call that takes minutes holds no lock.
//
// The evidence check (M4e-5) runs its own way, in check.ts, which reads the
// sources and calls the model once for each. Whoever builds the runner hands
// it in (`kinds.check`), so this file, and the service that runs jobs in its
// own process, load the check only where it is wired. A check job with no
// check to run fails with the reason error and gets its credit back. The
// wording draft (M4f-2) runs its own way too, in wording-draft.ts, handed in
// as `kinds.wording_draft` in the same way.
//
// A kind that posts to the board (POSTS_TO_BOARD) never runs the generic steps
// below, which post nothing: with no run of its own handed in, a delivered job
// of that kind fails with the reason error and gets its credits back. So an
// argument draft, whose run comes with M4g-3, can't end done with nothing
// posted and nothing given back.

import { JOB_STEPS } from "@steelman/shared";
import type { Services } from "../write-path.ts";
import type { Gateway } from "./gateway.ts";
import { claimJob, failJob, finishJob, recordCounts, recordLateCost, setStep } from "./jobs.ts";
import { isJobKind } from "./prices.ts";
import type { JobKind } from "./prices.ts";

/** Every kind on the price list has its steps. */
const STEPS: Record<JobKind, readonly string[]> = JOB_STEPS;

/** Whether each kind posts to the board, and so runs only its own way. Only the test job, which posts nothing, runs the generic steps. */
export const POSTS_TO_BOARD: Record<JobKind, boolean> = { test: false, check: true, wording_draft: true, argument_draft: true, wording_sketch: true, argument_sketch: true };

/**
 * Why the runner failed a job. A check also fails with read_nothing when no source gave a verdict, and with
 * wording_gone when its wording or steelman was deleted before its result was saved. It asks again after its claim and
 * before its save (check.ts), and fails with ai_turned_off when AI or the space's checks were turned off for the
 * steelman, the space, or the asker meanwhile; with wording_hidden when the wording was hidden; and with
 * no_longer_allowed when the asker may no longer ask for a check there. A wording draft (M4f-2) also fails with
 * draft_unusable when the model's wording can't be posted (empty, too long, or holding an address or markup), with
 * draft_same when it matches a wording already in the row, and with argument_gone when its argument or steelman was
 * deleted; with ai_turned_off and no_longer_allowed as a check does.
 */
export type RunFailure =
  | "refused"
  | "failed"
  | "over_cap"
  | "error"
  | "read_nothing"
  | "wording_gone"
  | "ai_turned_off"
  | "wording_hidden"
  | "no_longer_allowed"
  | "draft_unusable"
  | "draft_same"
  | "argument_gone"
  // An argument draft's own endings (M4g-3): no page found or read, an argument that repeats one on the side, no
  // citation the check kept, and the option or steelman deleted. A row's draft with Search on ends no_citation too.
  // Since December 21 a draft no source backs goes on without sources (sketch.ts), and nothing_found and no_citation fail
  // it only when that can't be asked for. A job that finished that way is done, and keeps the word as why it cost less.
  | "nothing_found"
  | "not_new"
  | "no_citation"
  | "option_gone";

/** What one run did. */
export type RunResult =
  /** The job wasn't queued: it is unknown, another delivery claimed it, or it had ended. Nothing was done. */
  | { status: "skipped" }
  /** The claim couldn't reach the database. Nothing was done, and the queue should try again. */
  | { status: "unreachable" }
  | { status: "done"; costUsd: number; model: string }
  /** A person stopped the job, or the sweep or a switch ended it, while it ran. */
  | { status: "ended_meanwhile"; costUsd: number }
  | { status: "failed"; reason: RunFailure; costUsd: number };

/** Runs one claimed job of a kind that runs its own way, as check.ts runs the evidence check. It never throws. */
export type KindRun = (services: Services, gateway: Gateway, job: string) => Promise<RunResult>;

/** The kinds that run their own way. The test job runs the steps below and needs nothing here. */
export interface KindRuns {
  check?: KindRun;
  /** A row's wording draft (M4f-2, wording-draft.ts). */
  wording_draft?: KindRun;
  /** A side's argument draft (M4g-3, argument-draft.ts). */
  argument_draft?: KindRun;
  /** The drafts without sources (M4g-7, sketch.ts). */
  wording_sketch?: KindRun;
  argument_sketch?: KindRun;
}

/** Adds two costs in dollars, rounded to a billionth so that sums of small costs stay exact. */
export function plus(a: number, b: number): number {
  return Math.round((a + b) * 1e9) / 1e9;
}

/** Fails a job and refunds it, recording its cost so far. A job someone else ended first is left as it is. */
export async function failRun(services: Services, job: string, reason: RunFailure, costUsd: number): Promise<RunResult> {
  const ended = await failJob(services, job, reason, { costUsd });
  return ended.status === "failed" ? { status: "failed", reason, costUsd } : { status: "ended_meanwhile", costUsd };
}

/** Runs one job from its claim to its end. It never throws: a fault fails the job, and the answer says what happened. */
export async function runJob(services: Services, gateway: Gateway, job: string, kinds: KindRuns = {}): Promise<RunResult> {
  const result = await runClaimed(services, gateway, job, kinds);
  // The counts the job's calls reported, recorded once its run has ended, whatever ended it (M4j-4). A job that wasn't
  // claimed here made no call. Counts that can't be recorded are only lost: the job and its credits are already settled.
  if (result.status !== "skipped" && result.status !== "unreachable") {
    try {
      await recordCounts(services, job, gateway.takeCounts?.(job) ?? null);
    } catch {
      // Nothing to do: the reprice prices a job with no counts from its measured cost alone.
    }
    // A job stopped or swept while it ran has no cost yet, and only this run knows it.
    if (result.status === "ended_meanwhile") {
      try {
        await recordLateCost(services, job, result.costUsd);
      } catch {
        // The daily ceiling keeps counting the job's whole cap, which is never too little.
      }
    }
  }
  return result;
}

async function runClaimed(services: Services, gateway: Gateway, job: string, kinds: KindRuns): Promise<RunResult> {
  try {
    if ((await claimJob(services, job)) === "not_queued") return { status: "skipped" };
  } catch {
    return { status: "unreachable" };
  }

  let costUsd = 0;
  const fail = (reason: RunFailure): Promise<RunResult> => failRun(services, job, reason, costUsd);

  try {
    const row = await services.db.selectFrom("ai_job").select(["kind", "cost_cap_usd", "prompt_version"]).where("id", "=", job).executeTakeFirstOrThrow();
    if (!isJobKind(row.kind)) return await fail("error");
    const kind = row.kind;
    if (POSTS_TO_BOARD[kind]) {
      const own = kind === "test" ? undefined : kinds[kind];
      return own ? await own(services, gateway, job) : await fail("error");
    }
    // The cap the job was started with, which is its kind's cap on the price list that day.
    const capUsd = Number(row.cost_cap_usd);
    let model = "";
    for (const step of STEPS[kind]) {
      if ((await setStep(services, job, step)) === "not_running") return { status: "ended_meanwhile", costUsd };
      const answer = await gateway.call({ job, kind, step, promptVersion: row.prompt_version ?? "none", input: { step }, maxCostUsd: plus(capUsd, -costUsd) });
      costUsd = plus(costUsd, answer.costUsd);
      if (answer.status !== "answered") return await fail(answer.status);
      if (costUsd > capUsd) return await fail("over_cap");
      model = answer.model;
    }
    const finished = await finishJob(services, job, { costUsd, model });
    return finished.status === "done" ? { status: "done", costUsd, model } : { status: "ended_meanwhile", costUsd };
  } catch {
    // Anything thrown: a gateway that broke its promise not to, or the database gone mid-run. If the database can't
    // record the failure either, the job stays running and the sweep fails and refunds it after its time cap.
    try {
      return await fail("error");
    } catch {
      return { status: "failed", reason: "error", costUsd };
    }
  }
}
