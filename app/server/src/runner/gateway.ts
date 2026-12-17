// The model gateway (M4c-3, K-02): the only thing a job calls for a model.
// It is one interface with versions, as email is (email.ts). M4c's only
// version is the fake one, which plays recorded answers (fake-answers.ts).
// A real model's gateway comes with M4d.
//
// The gateway answers and never throws for a refusal or a failure, so the
// runner can fail the job and refund it in one place. It doesn't check the
// job's cap either: the runner compares the cost it reports with the cap.

import { callCounts } from "./counts.ts";
import type { CallCounts } from "./counts.ts";
import { FAKE_ANSWERS, fakeArgumentDraftAnswer, fakeSketchAnswer, fakeCheckAnswer, fakeWordingDraftAnswer, type RecordedAnswer } from "./fake-answers.ts";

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

/**
 * What came back, with what it cost in dollars. A failure names no model, since one may not have answered. `counts` is
 * the call's own tokens, which only a rewrite's answer carries (REWRITE_STEP), and only when the call reported them.
 * `nothingSent` is on a rewrite's failed answer when no request went out, so its job can say that no rewrite ran. A cost
 * of $0 doesn't say so: a call that OpenRouter turned away costs nothing too (openrouter-failures.ts).
 */
export type GatewayAnswer = (
  | { status: "answered"; output: unknown; model: string; costUsd: number }
  | { status: "refused"; model: string; costUsd: number }
  | { status: "failed"; reason: string; costUsd: number }
) & { counts?: CallCounts; nothingSent?: true };

/** The step that narrows a side's draft once (argument-draft.ts), whose tokens its job records apart from the rest. */
export const REWRITE_STEP = "rewrite";

/**
 * The reason a gateway gives when it sent nothing because a check's worst case doesn't fit what the job may still
 * spend. The check and the drafts then leave that one source out and go on, since a shorter one may still fit.
 */
export const CHECK_DOES_NOT_FIT = "The check's worst case is more than the job may still spend, so the gateway sent nothing.";

/** Whether the gateway sent nothing because the call didn't fit what the job may still spend. */
export function didNotFit(answer: GatewayAnswer): boolean {
  return answer.status === "failed" && answer.reason === CHECK_DOES_NOT_FIT;
}

export interface Gateway {
  call(request: GatewayRequest): Promise<GatewayAnswer>;
  /**
   * The token and search counts the job's calls reported, added up, once: a second take answers null (M4j-4). Null when
   * no call reported any. A gateway that doesn't count leaves it out, and the job's counts stay empty.
   */
  takeCounts?(job: string): CallCounts | null;
}

/** The fake model's name, as a job records it. */
export const FAKE_MODEL = "fake";

/** Waits with a real timer. Tests hand in their own wait, so they never sleep. */
const timerWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A gateway that plays recorded answers in order for each job and kind: a
 * job's first call of a kind gets that kind's first answer, its second call
 * the second, and so on. An argument draft calls for its own kind and for the
 * check of each citation (M4g-3), and each kind's answers count apart.
 * A job that asks for more answers than were recorded gets a failed answer
 * that cost nothing. A check with no recorded answers gets the fake model's
 * own answer for each source (fakeCheckAnswer), a wording draft its own
 * draft (fakeWordingDraftAnswer), and an argument draft its own search and
 * write (fakeArgumentDraftAnswer). It never reads the network.
 */
export function fakeGateway({
  answers = FAKE_ANSWERS,
  wait = timerWait,
}: { answers?: Readonly<Record<string, readonly RecordedAnswer[]>>; wait?: (ms: number) => Promise<void> } = {}): Gateway {
  // How many calls each job has made. This grows with every job the process
  // sees, which is fine for a fake that only runs locally and in tests.
  const callsByJob = new Map<string, number>();
  const counts = callCounts();
  return {
    takeCounts: (job) => counts.take(job),
    async call(request) {
      // A row draft's search (M4f-8) plays its own list, "wording_draft:search", so recorded writes keep their places.
      const list = request.kind === "wording_draft" && request.step === "search" ? "wording_draft:search" : request.kind;
      const key = `${request.job}\u0000${list}`;
      const call = (callsByJob.get(key) ?? 0) + 1;
      callsByJob.set(key, call);
      const own =
        request.kind === "check"
          ? fakeCheckAnswer
          : request.kind === "wording_draft"
            ? (input: unknown) => fakeWordingDraftAnswer(input, request.step)
            : request.kind === "argument_draft"
              ? (input: unknown) => fakeArgumentDraftAnswer(request.step, input)
              : request.kind === "wording_sketch" || request.kind === "argument_sketch"
                ? fakeSketchAnswer
                : undefined;
      // A row's search with no recorded search answers at once and is never held, so a held write stays the step a test
      // waits on: with recorded writes it finds nothing at no cost, and otherwise it is the fake model's own search.
      if (list === "wording_draft:search" && answers[list] === undefined) {
        if (answers.wording_draft !== undefined) return { status: "answered", output: { reason: "", citations: [] }, model: FAKE_MODEL, costUsd: 0 };
        const own = fakeWordingDraftAnswer(request.input, "search");
        return { status: "answered", output: (own.outcome as { output: unknown }).output, model: FAKE_MODEL, costUsd: own.costUsd };
      }
      const recorded = answers[list] === undefined && own ? own(request.input) : answers[list]?.[call - 1];
      if (!recorded) return { status: "failed", reason: `The fake model has no recorded answer for call ${call} of this job.`, costUsd: 0, ...(request.step === REWRITE_STEP ? { nothingSent: true } : {}) };
      await wait(recorded.delayMs);
      const { outcome, costUsd } = recorded;
      counts.add(request.job, recorded.counts ?? null);
      const rewriteCounts = request.step === REWRITE_STEP && recorded.counts ? { counts: recorded.counts } : {};
      if (outcome.kind === "answer") return { status: "answered", output: outcome.output, model: FAKE_MODEL, costUsd, ...rewriteCounts };
      if (outcome.kind === "refusal") return { status: "refused", model: FAKE_MODEL, costUsd, ...rewriteCounts };
      return { status: "failed", reason: outcome.reason, costUsd, ...rewriteCounts };
    },
  };
}
