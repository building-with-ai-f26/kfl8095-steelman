// The service with a queue, for the tests of POST
// /api/boards/:board/arguments/:argument/drafts (M4f-1, K-03, K-04). The
// queue is a fake that remembers the jobs it was given and runs none, so a
// started draft stays queued.

import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { afterAll, beforeAll } from "vitest";
import type { IdSource } from "@steelman/shared";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import type { FakeClock } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import type { Environment } from "../../src/runner/settings.ts";
import { jobsWith } from "../../src/runner/start.ts";
import { NOON, seedBoard } from "./board.ts";
import type { SeededBoard } from "./board.ts";
import type { TestDatabase } from "./database.ts";

/** A response body. Loosely typed on purpose: tests check its shape with expect(). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

export interface DraftApi {
  readonly clock: FakeClock;
  /** The service's own database connection, as the app's role, for startJob and grants. */
  readonly db: Db;
  readonly services: JobServices;
  /** The jobs the queue was given, in order. */
  readonly queued: string[];
  /** Asks for a draft of the argument's wording with this body, as `as` or signed out. */
  draft(board: string, argument: string, body: unknown, as?: string): Promise<{ status: number; body: Body }>;
  /** Asks for an argument draft at the bottom of the option's side with this body, as `as` or signed out (M4g-1). */
  sideDraft(board: string, option: string, body: unknown, as?: string): Promise<{ status: number; body: Body }>;
  call(method: "GET" | "POST", url: string, as?: string): Promise<{ status: number; body: Body }>;
  /** Gives the person credits, as an operator's grant does. */
  grant(account: string, amount: number): Promise<void>;
}

/** Call once at the top of a test file, after `useTestDatabase`. The environment is staging unless named. */
export function useDraftApi(database: TestDatabase, seed: number, environment: Environment = "staging"): DraftApi {
  const clock = createFakeClock(new Date(NOON));
  const queued: string[] = [];
  let app: FastifyInstance | undefined;
  let db: Db | undefined;
  let services: JobServices | undefined;

  beforeAll(async () => {
    const url = new URL(database.url);
    url.searchParams.set("options", "-c role=steelman_app");
    db = createDatabase(url.href);
    services = { db, clock, ids: createSeededIds(seed) };
    const queue = {
      async add(job: string) {
        queued.push(job);
        return { status: "added" as const };
      },
    };
    app = buildApp({ clock, ids: createSeededIds(seed + 1), database: createDatabase(database.url), mode: "test", jobs: jobsWith(services, queue, environment) });
    await app.ready();
  });
  afterAll(async () => {
    await app?.close();
    await db?.destroy();
  });

  const call = async (method: "GET" | "POST", url: string, as?: string, body?: unknown) => {
    if (!app) throw new Error("The app exists only while the file's tests are running");
    const response = await app.inject({ method, url, headers: as ? { "x-steelman-test-user": as } : {}, ...(body === undefined ? {} : { payload: body as object }) });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };
  const appDb = () => {
    if (!db) throw new Error("The database exists only while the file's tests are running");
    return db;
  };

  return {
    clock,
    queued,
    get db() {
      return appDb();
    },
    get services() {
      if (!services) throw new Error("The services exist only while the file's tests are running");
      return services;
    },
    draft: (board, argument, body, as) => call("POST", `/api/boards/${board}/arguments/${argument}/drafts`, as, body),
    sideDraft: (board, option, body, as) => call("POST", `/api/boards/${board}/options/${option}/drafts`, as, body),
    call: (method, url, as) => call(method, url, as),
    grant: async (account, amount) => {
      await appDb()
        .transaction()
        .execute((trx) => grantCredits(trx, { account, amount, causedBy: null, at: clock.now() }));
    },
  };
}

/** A steelman with AI on, where Ben, a Contributor, has `credits` granted credits. */
export async function draftBoard(client: pg.Client, api: DraftApi, ids: IdSource, credits = 5): Promise<SeededBoard> {
  const b = await seedBoard(client, ids);
  await client.query("update board set ai_on = true where id = $1", [b.board]);
  await api.grant(b.ben, credits);
  return b;
}
