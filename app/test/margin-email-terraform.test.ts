import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The weekly margin email's settings in Terraform (K-04, M4j-3;
// plans/build-plan.md, M4j, "Where the builder's address lives"). The daily
// job and the operator job get the Resend key from the secret the service
// already reads, the sender from email_from, and the builder's address as
// MARGIN_REPORT_TO from alert_email, which lives only in the uncommitted
// terraform.tfvars. No account gains a role, and no variable or output holds an
// address. Read from the Terraform and the README as written.

const ROOT = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const MODULE = read("infra/modules/steelman/main.tf");
const VARIABLES = read("infra/modules/steelman/variables.tf");
const OUTPUTS = read("infra/modules/steelman/outputs.tf");
const STAGING = read("infra/staging/main.tf");
const PRODUCTION = read("infra/production/main.tf");
const README = read("infra/README.md");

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

/** Every Terraform block of a kind (resource, variable, output), by its names, with its body. */
function blocks(source: string, kind: string): { names: string; body: string }[] {
  return [...source.matchAll(new RegExp(`^${kind} ((?:"[\\w-]+" ?)+) \\{`, "gm"))].map((match) => ({ names: match[1]!.trim(), body: block(source, `${kind} ${match[1]!.trim()}`) }));
}

/** Each env block in a job's body: its name, and the rest of the block. */
function envs(body: string): Map<string, string> {
  const found = new Map<string, string>();
  let at = body.indexOf("env {");
  while (at >= 0) {
    const env = block(body.slice(at), "env");
    const name = /name\s*=\s*"(\w+)"/.exec(env)?.[1];
    if (name) found.set(name, env);
    at = body.indexOf("env {", at + env.length);
  }
  return found;
}

describe("the margin email's settings", () => {
  test("M4j-3, K-04: the operator job gets the Resend key from its secret, the sender, and MARGIN_REPORT_TO from alert_email, in every environment", () => {
    const body = block(MODULE, 'resource "google_cloud_run_v2_job" "operator"');
    const settings = envs(body);
    expect(settings.get("RESEND_API_KEY")).toMatch(/secret\s*=\s*google_secret_manager_secret\.builder\["resend-api-key"\]\.secret_id/);
    expect(settings.get("MARGIN_REPORT_TO")).toMatch(/value\s*=\s*var\.alert_email\b/);
    expect(settings.get("EMAIL_FROM")).toMatch(/value\s*=\s*var\.email_from\b/);
    expect(body).not.toMatch(/dynamic "env"/);
    // Still the service's account, which already reads that secret.
    expect(body).toMatch(/service_account\s*=\s*google_service_account\.service\.email/);
  });

  test("M4j-3, K-04: the daily job gets the three settings only where a schedule runs it, so staging's deploys send no email", () => {
    const body = block(MODULE, 'resource "google_cloud_run_v2_job" "daily"');
    // None of the three is given to the daily job unconditionally.
    const fixed = envs(body.replace(/dynamic "env" \{[\s\S]*?\n {8}\}\n/g, ""));
    for (const name of ["RESEND_API_KEY", "EMAIL_FROM", "MARGIN_REPORT_TO"]) expect(fixed.has(name), name).toBe(false);
    expect(body).toMatch(/dynamic "env" \{\s*for_each = local\.daily_email_secrets\b/);
    expect(body).toMatch(/dynamic "env" \{\s*for_each = local\.daily_email_settings\b/);

    // The same switch that leaves out the daily schedule leaves out the settings.
    expect(block(MODULE, 'resource "google_cloud_scheduler_job" "daily"')).toMatch(/count\s*=\s*var\.stop_database_nightly \? 0 : 1/);
    expect(MODULE).toMatch(
      /daily_email_secrets\s*=\s*var\.stop_database_nightly \? \{\} : \{\s*RESEND_API_KEY\s*=\s*google_secret_manager_secret\.builder\["resend-api-key"\]\.secret_id\s*\}/,
    );
    expect(MODULE).toMatch(/daily_email_settings\s*=\s*var\.stop_database_nightly \? \{\} : \{\s*EMAIL_FROM\s*=\s*var\.email_from\s*MARGIN_REPORT_TO\s*=\s*var\.alert_email\s*\}/);
    // Staging turns the schedule off, and production leaves it on.
    expect(STAGING).toMatch(/stop_database_nightly\s*=\s*true\b/);
    expect(PRODUCTION).not.toMatch(/stop_database_nightly/);
    expect(VARIABLES).toMatch(/variable "stop_database_nightly" \{[^}]*default\s*=\s*false/);
  });

  test("M4j-3, K-04: infra/README.md says staging's daily job sends no email, and the builder sends it by hand there", () => {
    expect(README).toMatch(/staging's daily job[^.]*doesn't email/i);
  });

  test("M4j-3, K-04: no account gains a role: the service already reads the Resend key, and no IAM grant names the jobs, the address, or the setting", () => {
    expect(MODULE).toMatch(/"service\/resend-api-key"\s*=\s*\["service", google_secret_manager_secret\.builder\["resend-api-key"\]\.id\]/);
    const grants = blocks(MODULE, "resource").filter(({ names }) => /iam/.test(names));
    expect(grants.length).toBeGreaterThan(0);
    for (const { names, body } of grants) {
      expect(body, names).not.toMatch(/alert_email|MARGIN_REPORT_TO|google_cloud_run_v2_job\.operator\b/);
    }
    // Only the scheduler may run the daily job, as before.
    expect(grants.filter(({ body }) => /google_cloud_run_v2_job\.daily\b/.test(body)).map(({ names }) => names)).toEqual(['"google_cloud_run_v2_job_iam_member" "scheduler_runs_daily"']);
  });

  test("M4j-3, K-04: no variable or output holds an address: alert_email has no default anywhere, and no output gives it", () => {
    for (const [file, source] of [
      ["variables.tf", VARIABLES],
      ["staging/main.tf", STAGING],
      ["production/main.tf", PRODUCTION],
    ] as const) {
      expect(block(source, 'variable "alert_email"'), file).not.toMatch(/default/);
    }
    for (const { names, body } of blocks(OUTPUTS, "output")) expect(body, names).not.toMatch(/alert_email|MARGIN_REPORT_TO|@/);
    for (const source of [MODULE, VARIABLES, OUTPUTS, STAGING, PRODUCTION]) expect(source).not.toMatch(/MARGIN_REPORT_TO\s*=\s*"/);
  });

  test("M4j-3, K-04: infra/README.md gives the exact command to email the report from staging", () => {
    expect(README).toContain("gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=margin-report,--email --wait");
  });
});
