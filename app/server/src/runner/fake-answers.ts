// The fake model's recorded answers (M4c-3, K-02). The fake gateway
// (gateway.ts) plays these in order for each job, so a job's whole life can
// run locally and in tests with no model, no key, and no network.

/** One answer the fake model gives: how long it takes, what it costs, and what comes back. */
export interface RecordedAnswer {
  /** How long the fake model takes to answer, in milliseconds. */
  delayMs: number;
  /** What the call costs, in dollars. */
  costUsd: number;
  /** An answer with its output, a refusal, or a failure with its reason. */
  outcome: { kind: "answer"; output: unknown } | { kind: "refusal" } | { kind: "failure"; reason: string };
}

/** The test job's three steps: each takes about 8 seconds, costs $0.001, and is answered. */
export const TEST_JOB_ANSWERS: readonly RecordedAnswer[] = [
  { delayMs: 8000, costUsd: 0.001, outcome: { kind: "answer", output: { step: 1, text: "The first step is done." } } },
  { delayMs: 8000, costUsd: 0.001, outcome: { kind: "answer", output: { step: 2, text: "The second step is done." } } },
  { delayMs: 8000, costUsd: 0.001, outcome: { kind: "answer", output: { step: 3, text: "The third step is done." } } },
];

/** The recorded answers for each job kind. A kind that isn't here gets a failed answer. */
export const FAKE_ANSWERS: Readonly<Record<string, readonly RecordedAnswer[]>> = {
  test: TEST_JOB_ANSWERS,
};
