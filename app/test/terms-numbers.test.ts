import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { START_CREDITS } from "../server/src/credits.ts";
import { CREDITS_LAST_MONTHS, REFUND_DAYS } from "../server/src/payments/expiry.ts";
import { MONTHLY_REFUNDS } from "../server/src/payments/refunds.ts";

// The numbers the terms state about credits (M-11, K-04): each one equals the
// constant in the server that sets it, so the page can't drift from the code,
// as test/log-retention.test.ts does for the privacy page. The page is read as
// text because this project's TypeScript settings don't compile JSX.

const TERMS = readFileSync(join(import.meta.dirname, "..", "web", "src", "Terms.tsx"), "utf8").replace(/\s+/g, " ");

test("M-11, K-04: the terms give the free credits every account starts with", () => {
  expect(TERMS).toContain(`Every new account gets ${START_CREDITS} free credits once.`);
});

test("M-11, K-04: the terms give the days a pack's unused credits can be refunded, and how many refunds a person gets", () => {
  expect(TERMS).toContain(`For ${REFUND_DAYS} days after you buy a pack, you can refund the credits from it that you haven’t used`);
  expect(TERMS).toContain(`You can make at most ${MONTHLY_REFUNDS} refunds in 30 days.`);
  expect(TERMS).toContain(`refund any pack that is still within its ${REFUND_DAYS} days.`);
});

test("M-11, K-04: the terms give how long bought credits last", () => {
  expect(CREDITS_LAST_MONTHS).toBe(12);
  expect(TERMS).toContain(`Credits you buy expire ${CREDITS_LAST_MONTHS} months after you buy them`);
});
