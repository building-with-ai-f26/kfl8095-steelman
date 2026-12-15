import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { CreditRow } from "@steelman/shared";
import { CreditList } from "../src/Credits.tsx";
import { NO_CREDITS_YET, creditSentence, signedAmount, spokenAmount } from "../src/credits.ts";

// The usage list under Credits on the account page (K-04, M4b-4;
// plans/ai-buildout.md §5, "Afterwards"): each ledger row is said in one
// plain sentence (rule 13) with singular and plural right, and its amount is
// signed as a bank statement signs it, with a real minus sign, and spoken in
// full to a screen reader.

const row = (reason: CreditRow["reason"], amount: number, note?: string): CreditRow => ({ id: "1", reason, amount, at: "2026-12-10T12:00:00.000Z", ...(note ? { note } : {}) });
const sentence = /^[A-Z][^.]*\.$/;

test("M4b-4, K-04: a grant says the builder gave you credits, with one credit singular", () => {
  expect(creditSentence(row("grant", 50))).toBe("The builder gave you 50 credits.");
  expect(creditSentence(row("grant", 1))).toBe("The builder gave you 1 credit.");
});

test("M4b-4, K-04: a spend says you spent credits, with one credit singular", () => {
  expect(creditSentence(row("spend", -1))).toBe("You spent 1 credit.");
  expect(creditSentence(row("spend", -10))).toBe("You spent 10 credits.");
});

test("M4b-4, K-04: a refund says Steelman gave credits back, with one credit singular", () => {
  expect(creditSentence(row("refund", 1, "The check failed."))).toBe("Steelman gave 1 credit back.");
  expect(creditSentence(row("refund", 3))).toBe("Steelman gave 3 credits back.");
});

test("M4b-4, K-04: a write-off, which its person never sees, is still a whole sentence", () => {
  expect(creditSentence(row("write_off", -1))).toBe("Steelman wrote off 1 credit when the account was deleted.");
  expect(creditSentence(row("write_off", -12))).toBe("Steelman wrote off 12 credits when the account was deleted.");
});

test("M4b-4, K-04: every sentence starts with a capital and ends with a full stop", () => {
  for (const each of [row("grant", 5), row("spend", -5), row("refund", 5), row("write_off", -5)]) expect(creditSentence(each)).toMatch(sentence);
});

test("M4b-4, K-04: an amount is signed with a plus or a real minus sign, and spoken as a sentence", () => {
  expect(signedAmount(50)).toBe("+50");
  expect(signedAmount(-1)).toBe("−1");
  expect(spokenAmount(50)).toBe("Your balance went up by 50 credits.");
  expect(spokenAmount(-1)).toBe("Your balance went down by 1 credit.");
});

test("M4b-4, K-04: with no rows the list says you haven’t used any credits yet", () => {
  expect(NO_CREDITS_YET).toBe("You haven’t used any credits yet.");
  const html = renderToString(<CreditList rows={[]} more={false} busy={false} onMore={() => {}} />);
  expect(html).toContain("You haven’t used any credits yet.");
  expect(html).not.toContain("<li");
  expect(html).not.toContain("Show more");
});

test("M4b-4, K-04: a row shows its date, its sentence, its refund's reason, and its signed amount, and Show more shows only when there are more", () => {
  const html = renderToString(<CreditList rows={[row("refund", 1, "The check failed.")]} more={true} busy={false} onMore={() => {}} now={new Date("2026-12-15T12:00:00.000Z")} />);
  // Since M4d-13 History shows the year only when it isn't this year; the full date stays the date's title.
  expect(html).toContain(">Dec 10</time>");
  expect(renderToString(<CreditList rows={[row("grant", 1)]} more={false} busy={false} onMore={() => {}} now={new Date("2027-01-02T12:00:00.000Z")} />)).toContain(">Dec 10, 2026</time>");
  expect(html).toContain("December 10, 2026");
  expect(html).toContain("Steelman gave 1 credit back.");
  expect(html).toContain("The check failed.");
  expect(html).toContain("+1");
  expect(html).toContain("Your balance went up by 1 credit.");
  expect(html).toContain("Show more");
  expect(renderToString(<CreditList rows={[row("grant", 1)]} more={false} busy={false} onMore={() => {}} />)).not.toContain("Show more");
});
