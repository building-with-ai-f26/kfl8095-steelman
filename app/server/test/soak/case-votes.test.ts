import { expect, test } from "vitest";
import { useTestDatabase } from "../support/database.ts";
import { soak } from "./soak.ts";

// The soak's scripted voters also cast the two votes on a side's whole case
// (B-10, M5-2): they agree with sides, move between them, and answer whether
// the side they agree with has its strongest case. The recount covers each
// side's three totals.
//
// The test counts the votes the service accepted during the run, not the rows
// left at the end: a voter's answer goes away when the voter moves to another
// side, takes its agreement back, or takes the answer back itself, so the end
// state varies from run to run. With 120 actions each, the chance that none of
// the six voters has a "strongest" answer accepted is about 1 in 14 million.

const db = useTestDatabase({ migrated: true });

test("M5-2, B-10, B-08: the soak's voters cast both votes, and every side's totals equal a recount", async () => {
  const result = await soak({ databaseUrl: db.url, voters: 6, stop: { actionsPerVoter: 120 }, pauseMs: [0, 0], seed: 2 });

  expect(result.errors).toEqual([]);
  expect(result.drifted).toEqual([]);
  expect(result.disagreeing).toEqual([]);
  expect(result.accepted.agreement ?? 0).toBeGreaterThan(0);
  expect(result.accepted.strongest ?? 0).toBeGreaterThan(0);
}, 60_000);
