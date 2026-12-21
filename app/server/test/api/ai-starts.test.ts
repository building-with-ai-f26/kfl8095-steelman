import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import { jobsWith } from "../../src/runner/start.ts";
import type { Environment } from "../../src/runner/settings.ts";
import { useTestDatabase } from "../support/database.ts";

// What the page is told AI can do here (K-04, Dec 17): the web app shows AI's
// controls only where the service would take their start, so the answer of
// /api/config and the routes that start a job must never disagree. A route
// that isn't offered answers 404 before it asks who is there, and one that is
// answers 401 to someone signed out.

const db = useTestDatabase({ migrated: true });
const clock = createFakeClock(new Date("2026-12-17T12:00:00Z"));

/** Each way a service can be set up, and what it can start. */
const SERVICES: { name: string; environment: Environment | null; ai: { checks: boolean; drafts: boolean } | undefined }[] = [
  { name: "with no queue", environment: null, ai: undefined },
  { name: "in production with a queue", environment: "production", ai: { checks: true, drafts: true } },
  { name: "on staging", environment: "staging", ai: { checks: true, drafts: true } },
  { name: "on a developer's computer", environment: "local", ai: { checks: true, drafts: true } },
];

const STARTS = [
  { feature: "checks", url: "/api/boards/aaaaaaaaaaaa/versions/bbbbbbbbbbbb/checks" },
  { feature: "drafts", url: "/api/boards/aaaaaaaaaaaa/arguments/bbbbbbbbbbbb/drafts" },
  { feature: "drafts", url: "/api/boards/aaaaaaaaaaaa/options/bbbbbbbbbbbb/drafts" },
] as const;
/** The test job runs a fake model, so the page isn't told about it here, and it starts only outside production. */
const TEST_JOB = "/api/boards/aaaaaaaaaaaa/test-jobs";

describe.each(SERVICES)("a service $name", ({ environment, ai }) => {
  let app: FastifyInstance;
  beforeAll(() => {
    const database = createDatabase(db.url);
    const services = { db: database, clock, ids: createSeededIds(1) };
    const queue = { add: async () => ({ status: "added" as const }) };
    app = buildApp({ clock, ids: createSeededIds(2), database, mode: "production", ...(environment ? { jobs: jobsWith(services, queue, environment) } : {}) });
  });
  afterAll(() => app.close());

  test("K-04: tells the page which AI it can start, and leaves it out when it can start none", async () => {
    const response = await app.inject({ method: "GET", url: "/api/config" });
    expect(response.json()).toEqual({ analytics: null, ...(ai ? { ai } : {}) });
  });

  test("K-04: takes a start exactly where the page is told it would", async () => {
    for (const { feature, url } of STARTS) {
      const response = await app.inject({ method: "POST", url, payload: {} });
      expect(response.statusCode, url).toBe(ai?.[feature] ? 401 : 404);
    }
    const test = await app.inject({ method: "POST", url: TEST_JOB, payload: {} });
    expect(test.statusCode, TEST_JOB).toBe(environment !== null && environment !== "production" ? 401 : 404);
  });
});
