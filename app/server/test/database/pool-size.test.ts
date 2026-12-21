import { expect, test } from "vitest";
import { sql } from "kysely";
import { SERVICE_CONNECTIONS, createDatabase } from "../../src/db/database.ts";
import { useTestDatabase } from "../support/database.ts";

// How many connections a pool may hold (M-01, K-02). The service's is the size used when none is named, and the AI job
// runner names a smaller one, so together they fit the smallest Cloud SQL (app/test/connection-budget.test.ts).

const db = useTestDatabase({ migrated: true });

/** How many different connections 8 queries at once were given. */
async function connectionsUsed(options?: { connections: number }): Promise<number> {
  const database = createDatabase(db.url, options);
  try {
    const answers = await Promise.all(Array.from({ length: 8 }, () => sql<{ pid: number }>`select pg_backend_pid() as pid, pg_sleep(0.1)`.execute(database)));
    return new Set(answers.map((answer) => answer.rows[0]!.pid)).size;
  } finally {
    await database.destroy();
  }
}

test("M-01: a pool holds the service's number of connections unless told otherwise, and queries past it wait their turn", async () => {
  expect(SERVICE_CONNECTIONS).toBe(5);
  expect(await connectionsUsed()).toBe(5);
});

test("K-02, M-01: a pool told to hold 2 connections answers every query with 2", async () => {
  expect(await connectionsUsed({ connections: 2 })).toBe(2);
});
