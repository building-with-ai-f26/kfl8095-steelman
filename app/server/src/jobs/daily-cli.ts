// The daily call, run as a Cloud Run job: `node server/dist/daily-cli.mjs`
// in the container, or `npx tsx server/src/jobs/daily-cli.ts` here.
//
// On Mondays (UTC) it also reprices each AI action (M4j-6) and emails the weekly margin report to MARGIN_REPORT_TO
// through Resend (M4j-3), or prints it here when that address, RESEND_API_KEY,
// or EMAIL_FROM isn't set.
//
// Every day it sends the daily email of replies and closing soon (L-07, M3e-6) through Resend. Without APP_ORIGIN,
// BETTER_AUTH_SECRET, RESEND_API_KEY, or EMAIL_FROM it is skipped with a warning that names what's missing.

import { createDatabase } from "../db/database.ts";
import { marginDelivery } from "../payments/report-email.ts";
import { stopwatch, systemClock } from "../system.ts";
import { dailyRun, dailySeverity } from "./daily.ts";
import { digestFromEnv } from "./digest.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("Set DATABASE_URL first (see app/.env.example).");
  process.exit(1);
}
const db = createDatabase(databaseUrl);
try {
  const marginEmail = { fetch: globalThis.fetch, delivery: marginDelivery(process.env), print: (line: string) => console.log(line) };
  // On Mondays it also reprices each AI action within its band (M4j-6), reading OpenRouter's public list of models.
  const found = digestFromEnv(process.env);
  const digest = "missing" in found ? null : { ...found, log: (line: string) => console.log(line), elapsedMs: stopwatch() };
  const warn = (line: string) => console.log(JSON.stringify({ severity: "WARNING", message: line, missing: "missing" in found ? found.missing : [] }));
  const result = await dailyRun(db, systemClock, undefined, { marginEmail, reprice: { fetch: globalThis.fetch }, digest, warn });
  console.log(JSON.stringify({ severity: dailySeverity(result), message: "daily clean-up", ...result }));
} finally {
  await db.destroy();
}
