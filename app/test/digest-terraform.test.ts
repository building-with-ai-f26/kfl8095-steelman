import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The daily email's settings in Terraform (L-07, M3e-6). Beside the margin
// email's (margin-email-terraform.test.ts, left as it is), the daily job gets
// the site's address as APP_ORIGIN and the sign-in secret the service already
// reads as BETTER_AUTH_SECRET, which seals the unsubscribe link, in locals of
// their own behind the same switch: only where Cloud Scheduler runs the job.
// Staging's job gets neither, so it sends no daily email. No account gains a
// role. Read from the Terraform as written; no plan and no apply.

const ROOT = join(import.meta.dirname, "..", "..");
const MODULE = readFileSync(join(ROOT, "infra/modules/steelman/main.tf"), "utf8");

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

describe("the daily email's settings", () => {
  test("L-07, M-07: the daily job gets APP_ORIGIN and the sign-in secret only where a schedule runs it, in locals of their own", () => {
    const body = block(MODULE, 'resource "google_cloud_run_v2_job" "daily"');
    const fixed = body.replace(/dynamic "env" \{[\s\S]*?\n {8}\}\n/g, "");
    expect(fixed).not.toMatch(/"APP_ORIGIN"|"BETTER_AUTH_SECRET"/);
    expect(body).toMatch(/dynamic "env" \{\s*for_each = local\.daily_digest_secrets\b/);
    expect(body).toMatch(/dynamic "env" \{\s*for_each = local\.daily_digest_settings\b/);
    expect(MODULE).toMatch(
      /daily_digest_secrets\s*=\s*var\.stop_database_nightly \? \{\} : \{\s*BETTER_AUTH_SECRET\s*=\s*google_secret_manager_secret\.made\["better-auth-secret"\]\.secret_id\s*\}/,
    );
    expect(MODULE).toMatch(/daily_digest_settings\s*=\s*var\.stop_database_nightly \? \{\} : \{\s*APP_ORIGIN\s*=\s*local\.origin\s*\}/);
  });

  test("L-07: no account gains a role: the service's account already reads the sign-in secret, and the job runs as it", () => {
    expect(block(MODULE, 'resource "google_cloud_run_v2_job" "daily"')).toMatch(/service_account\s*=\s*google_service_account\.service\.email/);
    expect(MODULE).toMatch(/"service\/better-auth-secret"\s*=\s*\["service", google_secret_manager_secret\.made\["better-auth-secret"\]\.id\]/);
    expect(MODULE).not.toMatch(/daily_digest[\s\S]{0,200}iam/);
  });
});
