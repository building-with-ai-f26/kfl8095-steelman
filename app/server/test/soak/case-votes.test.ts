import { expect, test } from "vitest";
import { useTestDatabase } from "../support/database.ts";
import { soak } from "./soak.ts";

// The soak's scripted voters also cast the two votes on a side's whole case
// (B-10, M5-2): they agree with sides, move between them, and answer whether
// the side they agree with has its strongest case. The recount covers each
// side's three totals.

const db = useTestDatabase({ migrated: true });

test("M5-2, B-10, B-08: the soak's voters cast both votes, and every side's totals equal a recount", async () => {
  const result = await soak({ databaseUrl: db.url, voters: 6, stop: { actionsPerVoter: 40 }, pauseMs: [0, 0], seed: 2 });

  expect(result.errors).toEqual([]);
  expect(result.drifted).toEqual([]);
  expect(result.disagreeing).toEqual([]);
  const { rows } = await db.client.query("select count(*)::int as agreed, count(strongest)::int as answered from case_vote");
  expect(rows[0].agreed).toBeGreaterThan(0);
  expect(rows[0].answered).toBeGreaterThan(0);
}, 60_000);
