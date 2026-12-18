import { afterAll, beforeAll, expect, test } from "vitest";
import * as order from "../../src/order.ts";
import * as read from "../../src/read.ts";
import * as votes from "../../src/votes.ts";
import * as writing from "../../src/writing.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { useTestDatabase } from "../support/database.ts";
import { emptyTally, playSequence } from "./world.ts";
import type { Step } from "./world.ts";

// Who resolves a thread, in the simulation (D-01, J-02; the second reader of
// the class simulation's fixes, December 17): a fixed sequence, with every
// check after each step. Ben starts a thread on the question. Cy, a
// Contributor who isn't its author, the author of what it's on, or a
// moderator, is refused as not_author when resolving it and again when
// reopening it; Ana, the Owner, resolves it, and Ben, its author, reopens
// it. This needs the simulation's model of the `resolve` rule, which the
// builder's patch to world.ts adds; until then the model expects Cy's
// resolve to be done.

const db = useTestDatabase({ migrated: true });
let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

const SEQUENCE: Step[] = [
  { kind: "comment", reader: 1, on: "question", target: 0 },
  { kind: "minutePasses" },
  { kind: "poll", reader: 0 },
  { kind: "poll", reader: 2 },
  { kind: "resolve", reader: 2, target: 0, reopen: false },
  { kind: "resolve", reader: 0, target: 0, reopen: false },
  { kind: "poll", reader: 2 },
  { kind: "resolve", reader: 2, target: 0, reopen: true },
  { kind: "resolve", reader: 1, target: 0, reopen: true },
  { kind: "update", reader: 0 },
  { kind: "update", reader: 1 },
  { kind: "update", reader: 2 },
];

test("D-01, J-02, M0-5: someone who isn't the thread's author, the subject's author, or a moderator gets not_author, and every check holds", async () => {
  const tally = emptyTally();

  await playSequence({ order, read, votes, writing }, { db: kysely, client: db.client }, SEQUENCE, tally);

  expect(tally.commentsAdded).toBe(1);
  expect(tally.commentRefused.not_author).toBe(2);
  expect(tally.resolves).toBe(1);
  expect(tally.reopens).toBe(1);
});
