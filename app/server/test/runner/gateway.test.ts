// The model gateway and its fake (M4c-3, K-02). A job calls the gateway for
// each step. M4c's only gateway is the fake one, which plays recorded answers
// in order for each job, waiting each answer's delay through an injected
// `wait`, so these tests never sleep and never use the network.

import { describe, expect, test } from "vitest";
import { FAKE_ANSWERS, TEST_JOB_ANSWERS, type RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway, type GatewayRequest } from "../../src/runner/gateway.ts";

function request(job: string, step: string, kind = "mixed"): GatewayRequest {
  return { job, kind, step, promptVersion: "test-1", input: { step }, maxCostUsd: 0.05 };
}

const MIXED: RecordedAnswer[] = [
  { delayMs: 1200, costUsd: 0.002, outcome: { kind: "answer", output: { verdict: "supports" } } },
  { delayMs: 300, costUsd: 0.0005, outcome: { kind: "refusal" } },
  { delayMs: 50, costUsd: 0, outcome: { kind: "failure", reason: "The model timed out." } },
];

function recordedWaits() {
  const waits: number[] = [];
  return { waits, wait: async (ms: number) => void waits.push(ms) };
}

describe("the fake gateway", () => {
  test("M4c-3, K-02: it plays a job's answers in order, with their costs and delays", async () => {
    const { waits, wait } = recordedWaits();
    const gateway = fakeGateway({ answers: { mixed: MIXED }, wait });
    expect(await gateway.call(request("job-a", "one"))).toEqual({ status: "answered", output: { verdict: "supports" }, model: "fake", costUsd: 0.002 });
    expect(await gateway.call(request("job-a", "two"))).toEqual({ status: "refused", model: "fake", costUsd: 0.0005 });
    expect(await gateway.call(request("job-a", "three"))).toEqual({ status: "failed", reason: "The model timed out.", costUsd: 0 });
    expect(waits).toEqual([1200, 300, 50]);
  });

  test("M4c-3, K-02: two jobs each get their own sequence", async () => {
    const gateway = fakeGateway({ answers: { mixed: MIXED }, wait: async () => {} });
    expect((await gateway.call(request("job-a", "one"))).status).toBe("answered");
    expect((await gateway.call(request("job-b", "one"))).status).toBe("answered");
    expect((await gateway.call(request("job-a", "two"))).status).toBe("refused");
    expect((await gateway.call(request("job-b", "two"))).status).toBe("refused");
  });

  test("M4c-3, K-02: a job that asks for more answers than were recorded gets a failed answer, not a throw", async () => {
    const { waits, wait } = recordedWaits();
    const gateway = fakeGateway({ answers: { mixed: MIXED.slice(0, 1) }, wait });
    await gateway.call(request("job-a", "one"));
    const extra = await gateway.call(request("job-a", "two"));
    expect(extra).toEqual({ status: "failed", reason: "The fake model has no recorded answer for call 2 of this job.", costUsd: 0 });
    expect(waits).toEqual([1200]);
  });

  test("M4c-3, K-02: a kind with no recorded answers gets a failed answer", async () => {
    const gateway = fakeGateway({ answers: {}, wait: async () => {} });
    expect(await gateway.call(request("job-a", "one", "unknown"))).toEqual({ status: "failed", reason: "The fake model has no recorded answer for call 1 of this job.", costUsd: 0 });
  });

  test("M4c-3, K-02: the default answers for the test job are three answered steps of about 8 seconds and $0.001 each", async () => {
    expect(TEST_JOB_ANSWERS).toHaveLength(3);
    for (const answer of TEST_JOB_ANSWERS) {
      expect(answer.outcome.kind).toBe("answer");
      expect(answer.costUsd).toBe(0.001);
      expect(answer.delayMs).toBeGreaterThanOrEqual(7000);
      expect(answer.delayMs).toBeLessThanOrEqual(9000);
    }
    expect(FAKE_ANSWERS.test).toBe(TEST_JOB_ANSWERS);
    const { waits, wait } = recordedWaits();
    const gateway = fakeGateway({ wait });
    const statuses = [];
    for (const step of ["one", "two", "three"]) statuses.push((await gateway.call(request("job-t", step, "test"))).status);
    expect(statuses).toEqual(["answered", "answered", "answered"]);
    expect(waits).toEqual(TEST_JOB_ANSWERS.map((answer) => answer.delayMs));
  });

  test("M4c-3, K-02: the default wait uses a timer and resolves", async () => {
    const gateway = fakeGateway({ answers: { quick: [{ delayMs: 1, costUsd: 0, outcome: { kind: "answer", output: "ok" } }] } });
    expect(await gateway.call(request("job-q", "one", "quick"))).toEqual({ status: "answered", output: "ok", model: "fake", costUsd: 0 });
  });
});
