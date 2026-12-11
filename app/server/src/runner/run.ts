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
//
// No database transaction is open while the gateway is called: every move
// here is its own short statement or transaction that has ended before the
// call, so a call that takes minutes holds no lock.

import { JOB_STEPS } from "@steelman/shared";
import type { Services } from "../write-path.ts";
import type { Gateway } from "./gateway.ts";
import { claimJob, failJob, finishJob, setStep } from "./jobs.ts";
import { isJobKind } from "./prices.ts";
import type { JobKind } from "./prices.ts";

/** Every kind on the price list has its steps. */
const STEPS: Record<JobKind, readonly string[]> = JOB_STEPS;

/** Why the runner failed a job. */
export type RunFailure = "refused" | "failed" | "over_cap" | "error";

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

/** Adds two costs in dollars, rounded to a billionth so that sums of small costs stay exact. */
function plus(a: number, b: number): number {
  return Math.round((a + b) * 1e9) / 1e9;
}

/** Runs one job from its claim to its end. It never throws: a fault fails the job, and the answer says what happened. */
export async function runJob(services: Services, gateway: Gateway, job: string): Promise<RunResult> {
  try {
    if ((await claimJob(services, job)) === "not_queued") return { status: "skipped" };
  } catch {
    return { status: "unreachable" };
  }

  let costUsd = 0;
  // Fails the job and refunds it. A job someone else ended first is left as it is.
  const fail = async (reason: RunFailure): Promise<RunResult> => {
    const ended = await failJob(services, job, reason, { costUsd });
    return ended.status === "failed" ? { status: "failed", reason, costUsd } : { status: "ended_meanwhile", costUsd };
  };

  try {
    const row = await services.db.selectFrom("ai_job").select(["kind", "cost_cap_usd", "prompt_version"]).where("id", "=", job).executeTakeFirstOrThrow();
    if (!isJobKind(row.kind)) return await fail("error");
    const kind = row.kind;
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
