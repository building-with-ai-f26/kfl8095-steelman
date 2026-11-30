import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Terraform sets how long request logs are kept (M3d-46 in plans/build-plan.md;
// answer 18 of Nov 29; plans/architecture.md §7 Retention). The privacy page
// says how many days Google Cloud keeps request logs and Steelman's own log.
// Both land in the project's _Default log bucket, so the module sets that
// bucket's retention, and this test reads the number from the Terraform and
// the days from web/src/Privacy.tsx as written, the way privacy-periods.test.ts
// reads the backups' days. The page is read as text because this project's
// TypeScript settings don't compile JSX.

const ROOT = join(import.meta.dirname, "..", "..");
const MODULE = readFileSync(join(ROOT, "infra/modules/steelman/main.tf"), "utf8");
const PRIVACY = readFileSync(join(ROOT, "app/web/src/Privacy.tsx"), "utf8").replace(/\s+/g, " ");

const BUCKET = 'resource "google_logging_project_bucket_config" "default"';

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

/** A whole-number setting inside a block, failing with a sentence when the block doesn't set it. */
function days(body: string, key: string): number {
  const match = body.match(new RegExp(`^\\s*${key}\\s*=\\s*(\\d+)\\s*$`, "m"));
  if (!match) expect.fail(`The log bucket's block doesn't set ${key}.`);
  return Number(match[1]);
}

/** The two day counts in the privacy page's sentence about request logs. */
function pageDays(): { requests: number; own: number } {
  const match = PRIVACY.match(
    /Google Cloud keeps request logs, which hold your IP address, your browser, and the address of each page you visit, for (\d+) days\. It keeps Steelman’s own log for (\d+) days too\./,
  );
  if (!match) expect.fail("The privacy page has no sentence saying how many days Google Cloud keeps request logs.");
  return { requests: Number(match[1]), own: Number(match[2]) };
}

describe("the log bucket keeps request logs as long as the privacy page says", () => {
  test("M3d-46, M-07: the module sets the _Default bucket in global for the project, and doesn't lock it", () => {
    const body = block(MODULE, BUCKET);
    expect(body).toMatch(/^\s*project\s*=\s*var\.project_id\s*$/m);
    expect(body).toMatch(/^\s*location\s*=\s*"global"\s*$/m);
    expect(body).toMatch(/^\s*bucket_id\s*=\s*"_Default"\s*$/m);
    expect(body).not.toMatch(/^\s*locked\s*=\s*true\b/m);
  });

  test("M3d-46, M-07: the bucket keeps logs for as many days as the page says Google Cloud keeps request logs", () => {
    expect(days(block(MODULE, BUCKET), "retention_days")).toBe(pageDays().requests);
  });

  test("M3d-46, M-07: the bucket keeps logs for as many days as the page says Steelman's own log is kept", () => {
    expect(days(block(MODULE, BUCKET), "retention_days")).toBe(pageDays().own);
  });
});
