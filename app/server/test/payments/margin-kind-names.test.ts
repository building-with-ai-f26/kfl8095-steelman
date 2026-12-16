import { describe, expect, test } from "vitest";
import { kindName, reportText } from "../../src/payments/margin.ts";
import type { KindMargin, MarginReport } from "../../src/payments/margin.ts";

// The weekly margin report names each kind the same way in every line (K-04):
// a kind's own lines say "argument draft without sources", as its
// credits-needed line does, and never "argument sketch job".

const NOW = new Date("2026-12-11T12:00:00Z");
const nothing: MarginReport = {
  now: NOW,
  days: 7,
  week: [],
  allTime: [],
  purchases: { count: 0, cents: 0, feeCents: 0 },
  refunds: { person: { count: 0, cents: 0 }, stripe: { count: 0, cents: 0 }, deletion: { count: 0, cents: 0 } },
  disputes: { count: 0, cents: 0 },
  expiredCredits: 0,
  grantedCredits: 0,
};
const kind = (fields: Partial<KindMargin>): KindMargin => ({
  kind: "test",
  jobs: 0,
  charged: 0,
  credits: 0,
  grantedCredits: 0,
  boughtCredits: 0,
  broughtInUsd: 0,
  costUsd: 0,
  marginUsd: 0,
  boughtMarginUsd: null,
  ...fields,
});

describe("the margin report's kind names", () => {
  test("K-04: a draft without sources has the same name in its own lines as in its credits-needed line", () => {
    const one = kind({ kind: "argument_sketch", jobs: 1, charged: 1, credits: 1, boughtCredits: 1, broughtInUsd: 0.1, costUsd: 0.001, marginUsd: 0.099, boughtMarginUsd: 0.099 });
    const many = kind({ kind: "wording_sketch", jobs: 2, charged: 0, costUsd: 0.002, marginUsd: -0.002 });
    const lines = reportText({ ...nothing, week: [one, many], allTime: [one, many] });

    expect(lines.some((line) => line.startsWith(`In the 7 days to December 11, people spent 1 credit on 1 ${kindName("argument_sketch")}.`))).toBe(true);
    expect(lines.some((line) => line.startsWith(`In the 7 days to December 11, people started 2 ${kindName("wording_sketch", "many")}, and none was charged for.`))).toBe(true);
    expect(kindName("argument_sketch")).toBe("argument draft without sources");
    for (const line of lines) expect(line, line).not.toMatch(/sketch|_/);
  });
});
