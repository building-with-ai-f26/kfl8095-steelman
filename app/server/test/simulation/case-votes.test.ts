import { afterAll, beforeAll, expect, test } from "vitest";
import * as order from "../../src/order.ts";
import * as read from "../../src/read.ts";
import * as votes from "../../src/votes.ts";
import * as writing from "../../src/writing.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { useTestDatabase } from "../support/database.ts";
import { emptyTally, playSequence, runSimulation } from "./world.ts";
import type { Step } from "./world.ts";

// The two votes on a side's whole case (B-10, B-08, M5-2) in the simulation.
// After an offline reader comes back, world.ts checks that their queued case
// votes leave the service where their screen showed them, whatever the service
// held before. These sequences start with Ben (reader 1) already agreeing with
// the first side (A) on the service, then play his offline presses.

const db = useTestDatabase({ migrated: true });
let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

const code = { order, read, votes, writing };
const agree = (option: number, value = true): Step => ({ kind: "agreement", reader: 1, option, agree: value });
const answer = (option: number, strongest: boolean | null): Step => ({ kind: "strongest", reader: 1, option, strongest });
const offline: Step = { kind: "offline", reader: 1 };
const online: Step = { kind: "online", reader: 1 };

async function play(steps: Step[]) {
  const tally = emptyTally();
  await playSequence(code, { db: kysely, client: db.client }, steps, tally);
  return tally;
}

test("M5-2, M-02, B-10, B-08: on A, offline the thumbs-up on B and then B's take-back leave Ben agreeing with nothing", async () => {
  const tally = await play([agree(0), offline, agree(1), agree(1, false), online]);

  expect(tally.caseVoteReplaysCompared).toBe(1);
});

test("M5-2, M-02, B-10, B-08: on A with a Yes, offline the thumbs-up on B and then on A again leave Ben on A with no answer", async () => {
  const tally = await play([agree(0), answer(0, true), offline, agree(1), agree(0), online]);

  expect(tally.caseVoteReplaysCompared).toBe(1);
});

test("M5-2, M-02, B-10, B-08: on A, offline a Yes on A, then B, then A again leave Ben on A with no answer", async () => {
  const tally = await play([agree(0), offline, answer(0, true), agree(1), agree(0), online]);

  expect(tally.caseVoteReplaysCompared).toBe(1);
});

test("M5-2, M-02, B-10, B-08: on A with a Yes, offline taking A back and agreeing with A again leave Ben on A with no answer", async () => {
  const tally = await play([agree(0), answer(0, true), offline, agree(0, false), agree(0), online]);

  expect(tally.caseVoteReplaysCompared).toBe(1);
});

test("M5-2, M-02, B-10: from nothing, offline agreeing with A and a Yes on A leave Ben on A with a Yes", async () => {
  const tally = await play([offline, agree(0), answer(0, true), online]);

  expect(tally.caseVoteReplaysCompared).toBe(1);
  expect(tally.refused.not_agreed).toBeUndefined();
});

test("M5-2, B-10, B-08: random sequences cast both votes, online and offline, and every check holds", async () => {
  const tally = await runSimulation(code, { db: kysely, client: db.client }, { numRuns: 60, seed: 5 });

  // Answers refused because the reader didn't agree with that side show both votes were cast against each other.
  // The replays of queued case votes are exercised by the sequences above, which random ones reach only now and then.
  expect(tally.refused.not_agreed).toBeGreaterThan(0);
  expect(tally.acceptedAfterReopen.agreement).toBeGreaterThan(0);
}, 300_000);
