import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Staging's database is stopped every night, so each deploy starts it first
// (M2-13 in plans/build-plan.md). On December 13 the start took 11 minutes 39
// seconds, longer than the 10 minutes gcloud waits on its own, and the re-run
// was refused because the start was still under way. Read from the workflow as
// written, so a change that drops the retry or the job's room fails here.

const ROOT = join(import.meta.dirname, "..", "..");
const STAGING = readFileSync(join(ROOT, ".github/workflows/deploy-staging.yml"), "utf8");

const STEP_NAME = "Start staging's database (it's stopped every night)";

/** Where a line first appears in the workflow, failing with a sentence when it is missing. */
function position(text: string): number {
  const at = STAGING.indexOf(text);
  if (at < 0) expect.fail(`The workflow has no line containing ${text}.`);
  return at;
}

/** A workflow step's YAML, from its `- name:` line up to the next step or the end of the file. */
function step(name: string): string {
  const start = position(`- name: ${name}`);
  const next = STAGING.indexOf("- name:", start + 1);
  return STAGING.slice(start, next < 0 ? undefined : next);
}

/** The step's shell lines, without its comments. */
function shell(name: string): string {
  return step(name)
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

/** How many seconds the step keeps trying before it gives up. */
function retryLimitSeconds(): number {
  const limit = /"\$SECONDS" -lt (\d+)/.exec(shell(STEP_NAME))?.[1];
  if (limit === undefined) expect.fail("The database step states no limit on how long it keeps trying.");
  return Number(limit);
}

describe("the staging deploy waits out a slow database start", () => {
  test("M2-13: the step tries the start again while gcloud says the start is still under way, and fails on any other error", () => {
    const run = shell(STEP_NAME);

    expect(run).toMatch(/until gcloud sql instances patch steelman-staging --project "\$PROJECT" --activation-policy ALWAYS --quiet\b/);
    expect(run, "gcloud's 10-minute wait ran out").toContain("taking longer than expected");
    expect(run, "a second start was refused").toContain("another operation was already in progress");
    expect(run, "any other error stops the deploy").toMatch(/grep -Eq "[^"]+" [\w.]+ \|\| exit 1/);
    expect(step(STEP_NAME), "The step runs on every deploy and fails the run when it fails").not.toMatch(/^\s*(if|continue-on-error):/m);
  });

  test("M2-13: the step keeps trying for longer than the 11 minutes 39 seconds the start took, and says so in a sentence when it gives up", () => {
    expect(retryLimitSeconds()).toBeGreaterThan(12 * 60);
    expect(shell(STEP_NAME)).toMatch(/echo "Staging's database [^"]+\."; exit 1/);
  });

  test("M2-13: the database has started before the migrations run", () => {
    expect(position(`- name: ${STEP_NAME}`)).toBeLessThan(position("- name: Run the migrations"));
  });

  test("M2-13: the job's time limit leaves room for the longest start, one last wait by gcloud, and the rest of the deploy", () => {
    const minutes = Number(/^\s*timeout-minutes:\s*(\d+)\s*$/m.exec(STAGING)?.[1] ?? expect.fail("The deploy job has no timeout-minutes."));
    const lastGcloudWait = 10 * 60;
    const restOfDeploy = 8 * 60;

    expect(minutes * 60).toBeGreaterThanOrEqual(retryLimitSeconds() + lastGcloudWait + restOfDeploy);
  });
});
