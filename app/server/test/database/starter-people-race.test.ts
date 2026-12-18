import { afterAll, beforeAll, expect, test } from "vitest";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { addExamplePeople } from "../../src/starter-board.ts";
import { STARTER_PEOPLE } from "../../src/starter-content.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The starter steelman's example people, added by two first copies at once
// (M-09): "ten requests at once give one copy" in starter-board.test.ts failed
// about one run in three with `account_username_unique`. Each request added
// the example people with `on conflict (id) do nothing`; when two inserts of
// the same person passed the id check together, the second one hit the
// username's unique index, which that clause doesn't cover, and threw. Here a
// fresh database has no example people, and ten requests add them at once,
// forty times over.

const db = useTestDatabase({ migrated: true });
let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

test("M-09: ten first copies at once add the eleven example people once, and none of them fails on either unique constraint", async () => {
  const now = new Date(NOON);
  for (let round = 0; round < 40; round++) {
    await db.client.query("delete from account where id = any($1)", [STARTER_PEOPLE]);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => addExamplePeople(kysely, now)));
    const failed = results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
    expect(failed, `round ${round}`).toEqual([]);
    expect((await db.client.query("select count(*)::int as n from account where id = any($1)", [STARTER_PEOPLE])).rows[0].n).toBe(STARTER_PEOPLE.length);
  }
});
