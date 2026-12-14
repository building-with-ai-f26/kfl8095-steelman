// The model gateway (M4c-3, K-02): the only thing a job calls for a model.
// It is one interface with versions, as email is (email.ts). M4c's only
// version is the fake one, which plays recorded answers (fake-answers.ts).
// A real model's gateway comes with M4d.
//
// The gateway answers and never throws for a refusal or a failure, so the
// runner can fail the job and refund it in one place. It doesn't check the
// job's cap either: the runner compares the cost it reports with the cap.

import { FAKE_ANSWERS, fakeCheckAnswer, fakeWordingDraftAnswer, type RecordedAnswer } from "./fake-answers.ts";

/** One call for one step of one job. */
export interface GatewayRequest {
  /** The job's ID. */
  job: string;
  /** The job's kind, such as "test". */
  kind: string;
  /** The step's name, as the job records it. */
  step: string;
  /** Which version of the step's prompt this is. */
  promptVersion: string;
  /** What the step gives the model. */
  input: unknown;
  /** The most the whole job may still cost, in dollars. */
  maxCostUsd: number;
}

/** What came back, with what it cost in dollars. A failure names no model, since one may not have answered. */
export type GatewayAnswer =
  | { status: "answered"; output: unknown; model: string; costUsd: number }
  | { status: "refused"; model: string; costUsd: number }
  | { status: "failed"; reason: string; costUsd: number };

export interface Gateway {
  call(request: GatewayRequest): Promise<GatewayAnswer>;
}

/** The fake model's name, as a job records it. */
export const FAKE_MODEL = "fake";

/** Waits with a real timer. Tests hand in their own wait, so they never sleep. */
const timerWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A gateway that plays recorded answers in order for each job: a job's first
 * call gets its kind's first answer, its second call the second, and so on.
 * A job that asks for more answers than were recorded gets a failed answer
 * that cost nothing. A check with no recorded answers gets the fake model's
 * own answer for each source (fakeCheckAnswer), and a wording draft its own
 * draft (fakeWordingDraftAnswer). It never reads the network.
 */
export function fakeGateway({
  answers = FAKE_ANSWERS,
  wait = timerWait,
}: { answers?: Readonly<Record<string, readonly RecordedAnswer[]>>; wait?: (ms: number) => Promise<void> } = {}): Gateway {
  // How many calls each job has made. This grows with every job the process
  // sees, which is fine for a fake that only runs locally and in tests.
  const callsByJob = new Map<string, number>();
  return {
    async call(request) {
      const call = (callsByJob.get(request.job) ?? 0) + 1;
      callsByJob.set(request.job, call);
      const own = request.kind === "check" ? fakeCheckAnswer : request.kind === "wording_draft" ? fakeWordingDraftAnswer : undefined;
      const recorded = answers[request.kind] === undefined && own ? own(request.input) : answers[request.kind]?.[call - 1];
      if (!recorded) return { status: "failed", reason: `The fake model has no recorded answer for call ${call} of this job.`, costUsd: 0 };
      await wait(recorded.delayMs);
      const { outcome, costUsd } = recorded;
      if (outcome.kind === "answer") return { status: "answered", output: outcome.output, model: FAKE_MODEL, costUsd };
      if (outcome.kind === "refusal") return { status: "refused", model: FAKE_MODEL, costUsd };
      return { status: "failed", reason: outcome.reason, costUsd };
    },
  };
}
