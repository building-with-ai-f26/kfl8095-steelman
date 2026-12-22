// Staging's database is on from 9:00 in the morning until midnight, New York
// time (the builder, December 22). A start takes 9 to 12 minutes, so it is
// asked for at 8:40. Its backup has to run while it is on: Cloud SQL takes
// none of a stopped database.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const INFRA = join(import.meta.dirname, "..", "..", "infra");
const MODULE = readFileSync(join(INFRA, "modules", "steelman", "main.tf"), "utf8");
const VARIABLES = readFileSync(join(INFRA, "modules", "steelman", "variables.tf"), "utf8");
const STAGING = readFileSync(join(INFRA, "staging", "main.tf"), "utf8");
const PRODUCTION = readFileSync(join(INFRA, "production", "main.tf"), "utf8");

function job(name: string): string {
  const from = MODULE.indexOf(`resource "google_cloud_scheduler_job" "${name}" {`);
  expect(from, name).toBeGreaterThan(-1);
  return MODULE.slice(from, MODULE.indexOf("\n}\n", from));
}

const setting = (text: string, name: string) => new RegExp(`^\\s*${name}\\s*=\\s*"([^"]*)"`, "m").exec(text)?.[1];

test.each([
  ["stop_database", "0 0 * * *", "NEVER"],
  ["start_database", "40 8 * * *", "ALWAYS"],
])("%s runs on staging only, in New York time", (name, schedule, policy) => {
  const text = job(name);
  expect(setting(text, "schedule")).toBe(schedule);
  expect(setting(text, "time_zone")).toBe("America/New_York");
  expect(text).toMatch(/^\s*count\s*=\s*var\.stop_database_nightly \? 1 : 0$/m);
  expect(text).toContain(`activationPolicy = "${policy}"`);
  expect(text).toMatch(/http_method\s*=\s*"PATCH"/);
  expect(text).toMatch(/service_account_email\s*=\s*google_service_account\.scheduler\.email/);
});

test("staging's backup starts two hours or more before the stop, in winter and summer, and production's keeps its hour", () => {
  expect(MODULE).toMatch(/^\s*start_time\s*=\s*var\.backup_start_time\b/m);
  expect(VARIABLES).toMatch(/variable "backup_start_time" \{[^}]*default\s*=\s*"08:00"/);
  expect(PRODUCTION).not.toContain("backup_start_time");
  const backup = setting(STAGING, "backup_start_time");
  expect(backup).toMatch(/^\d\d:00$/);
  for (const day of ["2026-01-15", "2026-07-15"]) {
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(`${day}T${backup}:00Z`)));
    expect(hour).toBeGreaterThanOrEqual(9);
    expect(hour).toBeLessThanOrEqual(22);
  }
});
