import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SERVICE_CONNECTIONS } from "../server/src/db/database.ts";
import { RUNNER_CONNECTIONS } from "../server/src/runner/settings.ts";

// The database connections that the app and the AI job runner can hold at once (K-02, M-01; the second reader's finding
// of December 21). Production and staging run the smallest Cloud SQL, which takes about 25 connections and keeps about 3
// of them for its own administrator, so about 22 can be used. The daily job and a migration need some of those too. Each
// process opens at most its pool's size, and Terraform sets how many of each may run.

const ROOT = join(import.meta.dirname, "..", "..");
const VARIABLES = readFileSync(join(ROOT, "infra/modules/steelman/variables.tf"), "utf8");
const USABLE = 22;

function ceiling(name: string): number {
  const block = new RegExp(`variable "${name}" \\{[\\s\\S]*?\\n\\}`).exec(VARIABLES)?.[0] ?? expect.fail(`No ${name}`);
  return Number(/default\s*=\s*(\d+)/.exec(block)?.[1] ?? expect.fail(`${name} has no default`));
}

describe("the database's connections", () => {
  test("K-02, M-01: every copy of the app and the runner together leaves connections for the daily job and a migration", () => {
    const most = ceiling("max_instances") * SERVICE_CONNECTIONS + ceiling("runner_max_instances") * RUNNER_CONNECTIONS;
    expect(most).toBeLessThanOrEqual(USABLE - 3);
  });

  test("K-02: the runner opens its pool at its own size", () => {
    expect(readFileSync(join(ROOT, "app/server/src/runner-main.ts"), "utf8")).toContain("createDatabase(databaseUrl, { connections: RUNNER_CONNECTIONS })");
  });
});
