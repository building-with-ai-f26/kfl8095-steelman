import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The staging deploy sets the runner's image and start command (M4c-6 in
// plans/build-plan.md; K-02; plans/decisions/010-runner-and-fetcher.md).
// Terraform creates the runner on Google's sample image and leaves its image,
// command, and args to the deploy, so the staging deploy must set all three,
// from the image the app is deployed from. Production's release sets them too,
// for the runner and the fetcher, since the builder put AI in production
// (December 21). Read from the workflows and the Terraform as written, so a change
// that drops one fails here. Nothing here proves what Google holds.

const ROOT = join(import.meta.dirname, "..", "..");
const STAGING = readFileSync(join(ROOT, ".github/workflows/deploy-staging.yml"), "utf8");
const RELEASE = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
const MODULE = readFileSync(join(ROOT, "infra/modules/steelman/main.tf"), "utf8");

/** Where a line first appears in a workflow, failing with a sentence when it is missing. */
function position(source: string, text: string): number {
  const at = source.indexOf(text);
  if (at < 0) expect.fail(`The workflow has no line containing ${text}.`);
  return at;
}

/** The lines a workflow runs, without its comments. */
function commandLines(source: string): string[] {
  return source.split("\n").filter((line) => !line.trim().startsWith("#"));
}

/** The one line that deploys the runner. */
function runnerDeploy(): string {
  const lines = commandLines(STAGING).filter((line) => /gcloud run deploy steelman-runner\b/.test(line));
  expect(lines, "The staging deploy deploys the runner exactly once").toHaveLength(1);
  return lines[0]!;
}

/** The body of a Terraform block, from its opening brace to the one that closes it. */
function block(source: string, opening: string): string {
  const start = source.indexOf(`${opening} {`);
  if (start < 0) expect.fail(`No block ${opening}`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  return expect.fail(`Block ${opening} never closes`);
}

describe("the staging deploy deploys the runner", () => {
  test("M4c-6, K-02: the staging deploy deploys steelman-runner from the same digest as the app, with the runner's start command", () => {
    const app = commandLines(STAGING).find((line) => /gcloud run deploy steelman /.test(line)) ?? expect.fail("The staging deploy doesn't deploy the app");
    const runner = runnerDeploy();

    expect(app).toContain('--image "$DIGEST"');
    expect(runner).toContain('--image "$DIGEST"');
    expect(runner).toMatch(/ --command=node( |$)/);
    expect(runner).toMatch(/ --args=server\/dist\/runner\.mjs( |$)/);
    expect(runner).toContain('--project "$PROJECT" --region "$REGION"');
    expect(runner).toContain("--quiet");
    // The runner takes no test address and no traffic split: its deploy's readiness check is its smoke test.
    expect(runner).not.toMatch(/--no-traffic|--tag|--allow-unauthenticated/);
  });

  test("M4c-6, K-02: the runner is deployed after the migrations and the app's smoke test, and before the app's traffic moves", () => {
    const runner = position(STAGING, "gcloud run deploy steelman-runner");

    expect(runner).toBeGreaterThan(position(STAGING, "gcloud run jobs execute steelman-migrate"));
    expect(runner).toBeGreaterThan(position(STAGING, "server/src/smoke-cli.ts"));
    expect(runner).toBeLessThan(position(STAGING, "gcloud run services update-traffic steelman "));
  });

  test("M4c-6, K-02: the production release deploys the runner and the fetcher with the staging deploy's own commands, after its smoke test and before its traffic moves", () => {
    for (const name of ["steelman-runner", "steelman-fetcher"]) {
      const deploys = (source: string) => commandLines(source).filter((line) => line.includes(`gcloud run deploy ${name} `));
      expect(deploys(RELEASE), `The release deploys ${name} exactly once`).toHaveLength(1);
      expect(deploys(RELEASE), name).toEqual(deploys(STAGING));

      const at = position(RELEASE, `gcloud run deploy ${name} `);
      expect(at, name).toBeGreaterThan(position(RELEASE, "gcloud run jobs execute steelman-migrate"));
      expect(at, name).toBeGreaterThan(position(RELEASE, "server/src/smoke-cli.ts"));
      expect(at, name).toBeLessThan(position(RELEASE, "gcloud run services update-traffic steelman "));
    }
    // A failed step stops the release, so nothing may let it go on.
    expect(RELEASE).not.toMatch(/continue-on-error|\|\| true/);
  });
});

describe("the deploy account's right to deploy the runner", () => {
  test("M4c-6, M4e-9, K-02: the deploy account's new rights are to act as the runner account and the fetcher account, and it names no other new account", () => {
    const actsAs = block(MODULE, 'resource "google_service_account_iam_member" "deploy_acts_as"');
    const entries = /for_each\s*=\s*\{([^}]*)\}/.exec(actsAs)?.[1] ?? expect.fail("deploy_acts_as has no for_each map");

    expect(actsAs).toMatch(/role\s*=\s*"roles\/iam\.serviceAccountUser"/);
    expect(actsAs).toMatch(/member\s*=\s*"serviceAccount:\$\{google_service_account\.deploy\.email\}"/);
    expect(entries.split(",").map((entry) => entry.trim())).toEqual([
      "service = google_service_account.service.name",
      "migrate = google_service_account.migrate.name",
      "runner = google_service_account.runner.name",
      "fetcher = google_service_account.fetcher.name",
    ]);
    // The deploy account's Cloud Run role is on the project, so it needs none on the runner service itself.
    expect(MODULE).not.toMatch(/resource "google_cloud_run_v2_service_iam_member" "deploy\w*"/);
  });
});
