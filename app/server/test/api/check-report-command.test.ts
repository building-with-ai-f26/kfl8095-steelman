import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock } from "@steelman/shared/testing";
import { checkReport, checkReportText } from "../../src/check-report.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { parseOperatorArgs, runOperator } from "../../src/jobs/operator.ts";
import { useTestDatabase } from "../support/database.ts";

// The operator's check-report command (K-02, M4e-7): it takes no other word,
// prints the evidence check's report (check-report.test.ts checks its numbers
// and words), and succeeds. It waits for the builder with the usage sentence
// that names it, which operator-cli.test.ts and operator-cli-process.test.ts pin.

const db = useTestDatabase({ migrated: true });
const NOW = new Date("2026-12-11T12:00:00Z");
let appDb: Db;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

describe("the operator's check-report command", () => {
  test("M4e-7, K-02: check-report takes no other word, prints the report, and succeeds", async () => {
    expect(parseOperatorArgs(["check-report"])).toEqual({ command: "check-report" });
    expect(parseOperatorArgs([" check-report "])).toEqual({ command: "check-report" });
    expect(parseOperatorArgs(["check-report", "extra"])).toEqual({ error: expect.stringContaining("check-report") });

    const printed = await runOperator(appDb, createFakeClock(NOW), { command: "check-report" });

    expect(printed).toEqual({ ok: true, sentence: checkReportText(await checkReport(appDb, { now: NOW })).join("\n") });
  });
});
