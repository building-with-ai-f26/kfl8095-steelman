import { expect, test } from "vitest";
import { CHECK_ENDINGS } from "@steelman/shared";
import { NOT_READ_REASONS } from "../../src/ai/limits.ts";
import { RUNNER_REASONS } from "../../src/runner/check.ts";

// Every way a source can end with no verdict is sorted in one place,
// CHECK_ENDINGS (shared/src/check.ts), into a cause that stays and one that
// may pass (K-02; the builder's decision of December 21). This fails when the
// fetcher or the runner gains a reason that isn't sorted there.

test("K-02: every reason the fetcher or the runner gives, and every other outcome with no verdict, is sorted once, and nothing else is", () => {
  const outcomes = ["dead_link", "unavailable", "not_enough", "quote_dropped"];
  const every = new Set<string>([...NOT_READ_REASONS, ...RUNNER_REASONS, ...outcomes]);
  expect(Object.keys(CHECK_ENDINGS).sort()).toEqual([...every].sort());
  for (const ending of every) expect(["stays", "may_pass"], ending).toContain(CHECK_ENDINGS[ending]);
});
