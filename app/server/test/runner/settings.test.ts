// The startup checks (M4c-4, K-02; plans/ai-buildout.md §4, "How it runs on
// what we have"). Each is a pure function over the settings, so every case
// runs here with no process. Each refusal is one plain sentence that names
// the setting and never holds a key's value. runner-process.test.ts runs the
// two entry files as processes for the cases that matter most.

import { describe, expect, test } from "vitest";
import { readEnvironment, readGateway, readQueueSettings } from "../../src/runner/settings.ts";

const KEY = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;

describe("APP_ENVIRONMENT", () => {
  test("M4c-4, K-02: each of the three names is taken as it is, deployed or not", () => {
    for (const name of ["local", "staging", "production"] as const) {
      for (const deployed of [true, false]) {
        expect(readEnvironment(name, { deployed, needed: true, who: "runner" })).toEqual({ ok: true, value: name });
      }
    }
  });

  test("M4c-4, K-02: any other name is refused with a sentence that lists the three", () => {
    for (const raw of ["prod", "Staging", "dev", " "]) {
      const answer = readEnvironment(raw, { deployed: false, needed: false, who: "service" });
      expect(answer.ok).toBe(false);
      if (!answer.ok) expect(answer.sentence).toBe("APP_ENVIRONMENT must be local, staging, or production, so this doesn't start.");
    }
  });

  test("M4c-4, K-02: unset means local when not deployed", () => {
    expect(readEnvironment(undefined, { deployed: false, needed: true, who: "runner" })).toEqual({ ok: true, value: "local" });
    expect(readEnvironment("", { deployed: false, needed: false, who: "service" })).toEqual({ ok: true, value: "local" });
  });

  test("M4c-4, K-02: a deployed service without AI's queue settings starts without it, as it does today", () => {
    expect(readEnvironment(undefined, { deployed: true, needed: false, who: "service" })).toEqual({ ok: true, value: undefined });
  });

  test("M4c-4, K-02: a deployed runner, and a deployed service with AI's queue settings, must have it", () => {
    expect(readEnvironment(undefined, { deployed: true, needed: true, who: "runner" })).toEqual({
      ok: false,
      sentence: "APP_ENVIRONMENT isn't set, and a deployed runner needs it to say whether it runs in staging or production, so the runner doesn't start.",
    });
    expect(readEnvironment(undefined, { deployed: true, needed: true, who: "service" })).toEqual({
      ok: false,
      sentence: "APP_ENVIRONMENT isn't set, and a deployed service with AI's queue settings needs it to say whether it runs in staging or production, so the service doesn't start.",
    });
  });
});

describe("AI_GATEWAY and the OpenRouter key", () => {
  const gateway = (settings: { AI_GATEWAY?: string; OPENROUTER_API_KEY?: string }, environment: "local" | "staging" | "production" = "staging") => readGateway(settings, environment);

  test("M4c-4, K-02: the fake gateway starts outside production", () => {
    expect(gateway({ AI_GATEWAY: "fake" }, "local")).toEqual({ ok: true, value: "fake" });
    expect(gateway({ AI_GATEWAY: "fake" }, "staging")).toEqual({ ok: true, value: "fake" });
  });

  test("M4c-4, K-02: unset means fake on local, and must be set anywhere else", () => {
    expect(gateway({}, "local")).toEqual({ ok: true, value: "fake" });
    for (const environment of ["staging", "production"] as const) {
      expect(gateway({}, environment)).toEqual({ ok: false, sentence: "AI_GATEWAY must be fake or openrouter, so the runner doesn't start." });
    }
  });

  test("M4c-4, K-02: the fake gateway is refused in production", () => {
    expect(gateway({ AI_GATEWAY: "fake" }, "production")).toEqual({
      ok: false,
      sentence: "AI_GATEWAY is fake in production, where people would pay for answers no model wrote, so the runner doesn't start.",
    });
  });

  test("M4c-4, K-02: any other gateway name is refused", () => {
    expect(gateway({ AI_GATEWAY: "openai" }, "local")).toEqual({ ok: false, sentence: "AI_GATEWAY must be fake or openrouter, so the runner doesn't start." });
  });

  test("M4c-4, K-02: openrouter is refused with a missing key, the placeholder, or a key of the wrong shape, and no sentence holds the key", () => {
    const cases: [string | undefined, string][] = [
      [undefined, "OPENROUTER_API_KEY isn't set, and AI_GATEWAY is openrouter, so the runner doesn't start."],
      ["", "OPENROUTER_API_KEY isn't set, and AI_GATEWAY is openrouter, so the runner doesn't start."],
      ["not-set-yet", "OPENROUTER_API_KEY still holds the placeholder that Terraform writes, so the runner doesn't start."],
      ["sk-ant-secret-value-12345678901234567890", "OPENROUTER_API_KEY doesn't look like an OpenRouter key, which starts with sk-or-, so the runner doesn't start."],
      ["sk-or-short", "OPENROUTER_API_KEY doesn't look like an OpenRouter key, which starts with sk-or-, so the runner doesn't start."],
      [`sk-or-v1-has a space-${"a".repeat(30)}`, "OPENROUTER_API_KEY doesn't look like an OpenRouter key, which starts with sk-or-, so the runner doesn't start."],
    ];
    for (const [key, sentence] of cases) {
      const answer = gateway({ AI_GATEWAY: "openrouter", ...(key === undefined ? {} : { OPENROUTER_API_KEY: key }) });
      expect(answer).toEqual({ ok: false, sentence });
      if (key && key !== "not-set-yet" && !answer.ok) expect(answer.sentence).not.toContain(key);
    }
  });

  test("M4c-4, M4e-4, K-02: a well-formed key passes the key's checks, and the runner still refuses while the evidence check has no model", () => {
    for (const environment of ["local", "staging", "production"] as const) {
      for (const answer of [gateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: ` ${KEY}\n` }, environment), readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: KEY }, environment, "")]) {
        expect(answer).toEqual({ ok: false, sentence: "The evidence check has no model yet, so the runner doesn't start with AI_GATEWAY set to openrouter." });
        if (!answer.ok) expect(answer.sentence).not.toContain(KEY);
      }
    }
  });

  test("M4e-4, K-02: a well-formed key starts openrouter once the evidence check names a model, in every environment", () => {
    for (const environment of ["local", "staging", "production"] as const) {
      expect(readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: ` ${KEY}\n` }, environment, "anthropic/claude-haiku-5.5")).toEqual({ ok: true, value: "openrouter" });
    }
  });

  test("M4e-4, K-02: a named model doesn't let a missing key, the placeholder, or a key of the wrong shape through", () => {
    const model = "anthropic/claude-haiku-5.5";
    expect(readGateway({ AI_GATEWAY: "openrouter" }, "staging", model)).toMatchObject({ ok: false });
    expect(readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: "not-set-yet" }, "staging", model)).toMatchObject({ ok: false });
    expect(readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: "sk-or-short" }, "staging", model)).toMatchObject({ ok: false });
  });
});

describe("AI's queue settings on the service", () => {
  const FULL = { AI_QUEUE: "projects/p/locations/us-central1/queues/ai-jobs", AI_RUNNER_URL: "https://steelman-runner-abc.a.run.app", AI_TASKS_ACCOUNT: "tasks@p.iam.gserviceaccount.com" };

  test("M4c-4, K-02: none of them set means AI isn't set up, and the service starts", () => {
    expect(readQueueSettings({})).toEqual({ ok: true, value: undefined });
    expect(readQueueSettings({ AI_QUEUE: "", AI_RUNNER_URL: " ", AI_TASKS_ACCOUNT: "" })).toEqual({ ok: true, value: undefined });
  });

  test("M4c-4, K-02: all three set are taken, trimmed", () => {
    expect(readQueueSettings({ ...FULL, AI_QUEUE: ` ${FULL.AI_QUEUE}\n` })).toEqual({ ok: true, value: { queue: FULL.AI_QUEUE, runnerUrl: FULL.AI_RUNNER_URL, tasksAccount: FULL.AI_TASKS_ACCOUNT } });
  });

  test("M4c-4, K-02: one or two of them set is refused, with the names that are set and no values", () => {
    expect(readQueueSettings({ AI_QUEUE: FULL.AI_QUEUE })).toEqual({
      ok: false,
      sentence: "AI_QUEUE, AI_RUNNER_URL, and AI_TASKS_ACCOUNT must all be set or all be unset, but only AI_QUEUE is set, so the service doesn't start.",
    });
    expect(readQueueSettings({ AI_QUEUE: FULL.AI_QUEUE, AI_TASKS_ACCOUNT: FULL.AI_TASKS_ACCOUNT })).toEqual({
      ok: false,
      sentence: "AI_QUEUE, AI_RUNNER_URL, and AI_TASKS_ACCOUNT must all be set or all be unset, but only AI_QUEUE and AI_TASKS_ACCOUNT are set, so the service doesn't start.",
    });
    for (const name of ["AI_QUEUE", "AI_RUNNER_URL", "AI_TASKS_ACCOUNT"] as const) {
      const answer = readQueueSettings({ ...FULL, [name]: "" });
      expect(answer.ok).toBe(false);
      if (!answer.ok) for (const value of Object.values(FULL)) expect(answer.sentence).not.toContain(value);
    }
  });
});
