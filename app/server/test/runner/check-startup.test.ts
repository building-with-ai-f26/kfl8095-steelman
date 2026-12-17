import { describe, expect, test } from "vitest";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import { readGateway } from "../../src/runner/settings.ts";

// The runner's second startup sentence for OpenRouter (M4e-5, K-02, K-04;
// the M4e backlog's "The check on the price list"). Record 007's evaluation
// of December 16 measured a check's cost, so the price list no longer marks it
// as an estimate. Were it marked as one again, the OpenRouter gateway wouldn't
// start on it, so no real check runs on a guessed price. The fake gateway
// starts either way.

const KEY = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;
const MODEL = "anthropic/claude-haiku-5.5";
const SENTENCE = "The evidence check's price still rests on an estimate, so the runner doesn't start with AI_GATEWAY set to openrouter.";

describe("the check's price at the runner's start", () => {
  test("M4e-5, K-04: the committed price of a check is measured and not an estimate, which runner-main.ts hands to the start's checks", () => {
    expect(PRICE_LIST.kinds.check.measured.estimate).toBe(false);
  });

  test("M4e-5, K-02, K-04: with a model named and a price that is an estimate, openrouter refuses with its sentence in every environment, and the sentence holds no key", () => {
    for (const environment of ["local", "staging", "production"] as const) {
      const answer = readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: KEY }, environment, MODEL, true);
      expect(answer).toEqual({ ok: false, sentence: SENTENCE });
      if (!answer.ok) expect(answer.sentence).not.toContain(KEY);
    }
  });

  test("M4e-5, K-02: with no model named, the model's sentence comes first", () => {
    expect(readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: KEY }, "staging", "", true)).toEqual({
      ok: false,
      sentence: "The evidence check has no model yet, so the runner doesn't start with AI_GATEWAY set to openrouter.",
    });
  });

  test("M4e-5, K-02: once the price is measured, openrouter starts, and the fake gateway never minds the estimate", () => {
    expect(readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: KEY }, "staging", MODEL, false)).toEqual({ ok: true, value: "openrouter" });
    expect(readGateway({ AI_GATEWAY: "fake" }, "staging", MODEL, true)).toEqual({ ok: true, value: "fake" });
  });
});
