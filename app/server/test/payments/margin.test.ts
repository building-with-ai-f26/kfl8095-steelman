import { describe, expect, test } from "vitest";
import { reportText } from "../../src/payments/margin.ts";
import type { KindMargin, MarginReport } from "../../src/payments/margin.ts";

// The weekly margin report's words (K-04, M4d-8; plans/ai-buildout.md §7,
// "What keeps it true after launch"). reportText turns the report's numbers
// into the lines the operator command prints: whole plain sentences, with
// dollars to the cent, for one job and for many, and for a week with nothing.
// No database: margin-report.test.ts works the numbers out from a ledger.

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

/** Every line is one or more whole sentences: it starts with a capital or a figure and ends with a full stop. */
function expectSentences(lines: string[]) {
  for (const line of lines) expect(line, line).toMatch(/^[A-Z0-9$].*\.$/);
}

describe("the margin report's words", () => {
  test("M4d-8, K-04: one job, paid with one bought credit, is said in the singular, with dollars to the cent", () => {
    const one = kind({ jobs: 1, charged: 1, credits: 1, boughtCredits: 1, broughtInUsd: 0.10456, costUsd: 0.004, marginUsd: 0.10056, boughtMarginUsd: 0.10056 });
    const lines = reportText({ ...nothing, week: [one], allTime: [one] });
    expectSentences(lines);
    expect(lines).toContain(
      "In the 7 days to December 11, people spent 1 credit on 1 test job. Those credits brought in $0.10, and the job cost $0.00. That leaves a margin of $0.10 with granted credits counted at nothing, and a margin of $0.10 over bought credits alone.",
    );
    expect(lines.some((line) => line.startsWith("Since Steelman began, people spent 1 credit on 1 test job."))).toBe(true);
  });

  test("M4d-8, K-04: many jobs, with granted credits and jobs not charged for, are said in the plural, and a loss is called a loss", () => {
    const many = kind({ jobs: 6, charged: 5, credits: 5, grantedCredits: 2, boughtCredits: 3, broughtInUsd: 0.306586, costUsd: 0.21, marginUsd: 0.096586, boughtMarginUsd: 0.180586 });
    const losing = kind({ kind: "column_draft", jobs: 2, charged: 0, costUsd: 0.05, marginUsd: -0.05 });
    const lines = reportText({
      ...nothing,
      week: [losing, many],
      allTime: [losing, many],
      purchases: { count: 2, cents: 6000, feeCents: 234 },
      refunds: { person: { count: 1, cents: 977 }, stripe: { count: 2, cents: 500 }, deletion: { count: 0, cents: 0 } },
      disputes: { count: 1, cents: 1000 },
      expiredCredits: 90,
      grantedCredits: 1,
    });
    expectSentences(lines);
    expect(lines).toContain(
      "In the 7 days to December 11, people spent 5 credits on 5 test jobs. 2 of those credits were granted and brought in nothing. Those credits brought in $0.31, and all 6 test jobs, charged or not, cost $0.21. That leaves a margin of $0.10 with granted credits counted at nothing, and a margin of $0.18 over bought credits alone.",
    );
    expect(lines).toContain("In the 7 days to December 11, people started 2 column draft jobs, and none was charged for. Those jobs cost $0.05, which is a loss of $0.05.");
    expect(lines).toContain("In those 7 days, people paid for 2 purchases worth $60.00, and Stripe's fee on them is about $2.34.");
    expect(lines).toContain("People asked for 1 refund of unused credits, worth $9.77.");
    expect(lines).toContain("Stripe sent 2 refunds that the app didn't ask for, worth $5.00.");
    expect(lines).toContain("People opened 1 dispute, worth $10.00.");
    expect(lines).toContain("90 credits expired, and the builder granted 1 credit.");
    expect(lines.some((line) => line.includes("Stripe's fee is an estimate from its published rate of 2.9% and 30¢ a purchase."))).toBe(true);
  });

  test("M4d-8, K-04: a week with nothing says so in one sentence, and so does a Steelman with no jobs", () => {
    const lines = reportText(nothing);
    expectSentences(lines);
    expect(lines).toContain(
      "Nothing happened in the 7 days to December 11: nobody started an AI job, paid for credits, was refunded, or opened a dispute, and no credits were granted or expired.",
    );
    expect(lines).toContain("Since Steelman began, nobody has started an AI job.");
    expect(lines.filter((line) => line.includes("7 days to December 11"))).toHaveLength(2);
  });

  test("M4d-8, K-04: a kind paid for with granted credits alone has no margin over bought credits, and says why", () => {
    const granted = kind({ jobs: 1, charged: 1, credits: 1, grantedCredits: 1, costUsd: 0.03, marginUsd: -0.03 });
    const lines = reportText({ ...nothing, week: [granted], allTime: [granted], grantedCredits: 1 });
    expectSentences(lines);
    expect(lines).toContain(
      "In the 7 days to December 11, people spent 1 credit on 1 test job. 1 of those credits was granted and brought in nothing. Those credits brought in $0.00, and the job cost $0.03. That leaves a loss of $0.03 with granted credits counted at nothing, and no bought credit was spent on these jobs, so there is no margin over bought credits alone.",
    );
    expect(lines).toContain("No credits expired, and the builder granted 1 credit.");
  });
});
