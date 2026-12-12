// The service with a queue, for the tests of POST
// /api/boards/:board/versions/:version/checks (M4e-6, K-02, K-04). The
// queue is a fake that remembers the jobs it was given and runs none, so a
// test that needs a finished check runs it with runJob and M4e-5's helpers.

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import type { FakeClock } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { jobsWith } from "../../src/runner/start.ts";
import { NOON } from "./board.ts";
import type { TestDatabase } from "./database.ts";

/** A response body. Loosely typed on purpose: tests check its shape with expect(). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

export interface CheckApi {
  readonly clock: FakeClock;
  /** The service's own database connection, as the app's role, for startJob, runJob, and grants. */
  readonly db: Db;
  readonly services: JobServices;
  /** The jobs the queue was given, in order. */
  readonly queued: string[];
  /** Asks for a check of the wording's revision `rev`, as `as` or signed out. */
  check(board: string, version: string, rev: unknown, as?: string): Promise<{ status: number; body: Body }>;
  call(method: "GET" | "POST", url: string, as?: string): Promise<{ status: number; body: Body }>;
}

/** Call once at the top of a test file, after `useTestDatabase`. */
export function useCheckApi(database: TestDatabase, seed: number): CheckApi {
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
    app = buildApp({ clock, ids: createSeededIds(seed + 1), database: createDatabase(database.url), mode: "test", jobs: jobsWith(services, queue, "staging") });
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

  return {
    clock,
    queued,
    get db() {
      if (!db) throw new Error("The database exists only while the file's tests are running");
      return db;
    },
    get services() {
      if (!services) throw new Error("The services exist only while the file's tests are running");
      return services;
    },
    check: (board, version, rev, as) => call("POST", `/api/boards/${board}/versions/${version}/checks`, as, { rev }),
    call: (method, url, as) => call(method, url, as),
  };
}
