// The daily call, run as a Cloud Run job: `node server/dist/daily-cli.mjs`
// in the container, or `npx tsx server/src/jobs/daily-cli.ts` here.
//
// On Mondays (UTC) it also reprices each AI action (M4j-6) and emails the weekly margin report to MARGIN_REPORT_TO
// through Resend (M4j-3), or prints it here when that address, RESEND_API_KEY,
// or EMAIL_FROM isn't set.

import { createDatabase } from "../db/database.ts";
import { marginDelivery } from "../payments/report-email.ts";
import { systemClock } from "../system.ts";
import { dailyRun } from "./daily.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("Set DATABASE_URL first (see app/.env.example).");
  process.exit(1);
}
const db = createDatabase(databaseUrl);
try {
  const marginEmail = { fetch: globalThis.fetch, delivery: marginDelivery(process.env), print: (line: string) => console.log(line) };
  // On Mondays it also reprices each AI action within its band (M4j-6), reading OpenRouter's public list of models.
  const result = await dailyRun(db, systemClock, undefined, { marginEmail, reprice: { fetch: globalThis.fetch } });
  console.log(JSON.stringify({ severity: result.marginEmail === "failed" ? "WARNING" : "INFO", message: "daily clean-up", ...result }));
} finally {
  await db.destroy();
}
