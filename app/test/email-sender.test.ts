import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// Who Steelman's emails come from (L-01). Resend has verified steelman-argument.com, and the
// sending keys may send only from that domain. The send. subdomain is where Resend takes
// bounces, not an address to send from: with it as the sender, Resend refused every
// sign-in email with 403 "API key not authorized for this domain" (the builder, Nov 29).

const ROOT = join(import.meta.dirname, "..", "..");
const VARIABLES = readFileSync(join(ROOT, "infra/modules/steelman/variables.tf"), "utf8");

function emailFromDefault(): string {
  const block = VARIABLES.slice(VARIABLES.indexOf('variable "email_from"'));
  const match = /default\s*=\s*"([^"]+)"/.exec(block);
  if (!match) expect.fail("variable email_from has no default");
  return match[1]!;
}

test("L-01: deployed emails come from an address at steelman-argument.com itself, the domain Resend verified", () => {
  const from = emailFromDefault();
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  expect(address.split("@")[1]).toBe("steelman-argument.com");
});

test("L-01: no deployed setting or example sends from the send. subdomain, which Resend uses for bounces", () => {
  for (const file of ["infra/modules/steelman/variables.tf", "app/.env.example", "infra/README.md"]) {
    expect(readFileSync(join(ROOT, file), "utf8"), file).not.toContain("@send.steelman-argument.com");
  }
});
