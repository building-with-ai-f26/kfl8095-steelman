// The builder's operator commands (J-06, L-01, M3d-36; finding F8 of
// plans/reviews/public-spaces-security-review.md; plans/architecture.md §7,
// "Sign-in and sessions"), which the steelman-operator Cloud Run job runs by
// hand (operator-cli.ts; infra/README.md, "Taking something down"):
//
//   suspend <username>       sets account.suspended_at and ends the account's
//                            sessions, in one transaction, so the person is
//                            signed out everywhere and can't sign back in;
//   unsuspend <username>     clears it, so they can sign in again;
//   make-private <space id>  makes a public space private (spaces.ts);
//   grant-credits <username> <amount>
//                            gives the person credits with one ledger row
//                            caused by the `steelman` stand-in (K-04, M4b-5;
//                            credits.ts);
//   margin-report            prints the weekly margin report, which names no
//                            person and changes nothing (K-04, M4d-8;
//                            payments/margin.ts);
//   margin-report --email    emails the weekly email to the builder at once
//                            (K-04, M4j-3; payments/report-email.ts), with the
//                            check on each model's list price, and prints it,
//                            or only prints it when it has nowhere to go;
//   reprice                  reprices each AI action within its band at once,
//                            as the daily job does on Mondays, and prints each
//                            price it moved (K-04, M4j-6; payments/reprice.ts);
//                            a second run on the same day writes nothing;
//   resume <kind>            turns an AI action back on after the reprice
//                            switched it off because it lost money (K-04,
//                            M4j-8), with one `resume` price row; the next
//                            reprice judges only the jobs started since;
//   check-report             prints the evidence check's report for the last
//                            7 days, which names no person, wording, or address
//                            and changes nothing (K-02, M4e-7; check-report.ts).
//
// Each but the two reports says one plain sentence. All but grant-credits change nothing when run
// twice; a grant run twice grants twice, and the usage line says so. Only a
// name or ID that matches nothing fails, and a grant also fails for a bad
// amount or a deleted or suspended account. What a suspended person wrote stays, and
// Editors hide it with the tools they already have. The output names a
// username or a space ID, never an email address.
//
// Here, apart from the command line, so the tests can run each command.

import { sql } from "kysely";
import type { Clock } from "@steelman/shared";
import type { Db } from "../db/database.ts";
import { OPERATOR_ACCOUNT } from "../account.ts";
import { checkReport, checkReportText } from "../check-report.ts";
import { grantCredits } from "../credits.ts";
import { kindName, marginReport, reportText } from "../payments/margin.ts";
import { buildMarginEmail, deliverMarginEmail } from "../payments/report-email.ts";
import type { MarginDelivery } from "../payments/report-email.ts";
import { REPRICE_LOCK, reprice, repriceText } from "../payments/reprice.ts";
import { currentPrice } from "../payments/current-price.ts";
import { hasBand, isJobKind } from "../runner/prices.ts";
import { makeSpacePrivate } from "../spaces.ts";

export type OperatorCommand =
  | { command: "suspend" | "unsuspend"; username: string }
  | { command: "make-private"; space: string }
  | { command: "grant-credits"; username: string; amount: number }
  | { command: "margin-report"; email?: true }
  | { command: "reprice" }
  | { command: "resume"; kind: string }
  | { command: "check-report" };

/** What `margin-report --email` needs (M4j-3): a fetch for OpenRouter's list of models, and where the email goes, or null. */
export interface OperatorDependencies {
  marginEmail?: { fetch: (url: string, init?: RequestInit) => Promise<Response>; delivery: MarginDelivery };
  /** What `reprice` needs (M4j-6): a fetch for OpenRouter's list of models. */
  reprice?: { fetch: (url: string, init?: RequestInit) => Promise<Response> };
}

/** What a command did, before it's put in a sentence. `ended` is how many sessions a suspend deleted. */
export type OperatorOutcome =
  | { command: "suspend"; result: "done" | "already"; username: string; ended: number }
  | { command: "unsuspend"; result: "done" | "already"; username: string }
  | { command: "suspend" | "unsuspend"; result: "unknown"; username: string }
  | { command: "make-private"; result: "done" | "already" | "unknown"; space: string }
  | { command: "grant-credits"; result: "done"; username: string; before: number; after: number }
  | { command: "grant-credits"; result: "unknown" | "deleted" | "suspended"; username: string };

const USAGE =
  "Run one command: suspend <username>, unsuspend <username>, make-private <space ID>, grant-credits <username> <amount>, margin-report, margin-report --email, reprice, resume <kind>, or check-report. Running grant-credits twice grants the credits twice.";

/** The most credits one grant may give (M4b-5). */
const MOST_GRANTED = 10_000;
const AMOUNT = "The amount must be a whole number from 1 to 10,000.";

/** The job's arguments, such as `--args=suspend,lin_zhao`, as a command. */
export function parseOperatorArgs(args: readonly string[]): OperatorCommand | { error: string } {
  const words = args.map((word) => word.trim());
  const [command, target, amount] = words;
  if (command === "margin-report" && words.length === 2 && target === "--email") return { command, email: true };
  if (command === "margin-report" || command === "check-report" || command === "reprice") return words.length === 1 ? { command } : { error: USAGE };
  if (command === "grant-credits") {
    if (words.length !== 3 || !target) return { error: USAGE };
    // Digits only, so "1.5", "1e3", and "10,000" are refused rather than read as some other number.
    const credits = /^\d+$/.test(amount ?? "") ? Number(amount) : NaN;
    if (!(credits >= 1 && credits <= MOST_GRANTED)) return { error: AMOUNT };
    return { command, username: target, amount: credits };
  }
  if (words.length !== 2 || !target) return { error: USAGE };
  if (command === "suspend" || command === "unsuspend") return { command, username: target };
  if (command === "make-private") return { command, space: target };
  if (command === "resume") return { command, kind: target };
  return { error: USAGE };
}

const sessions = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`;
const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** The one sentence a command prints, and whether the job succeeded. */
export function report(outcome: OperatorOutcome): { ok: boolean; sentence: string } {
  if (outcome.command === "make-private") {
    if (outcome.result === "unknown") return { ok: false, sentence: `No space has the ID ${outcome.space}.` };
    return { ok: true, sentence: outcome.result === "done" ? `Space ${outcome.space} is now private, and its members stay in it.` : `Space ${outcome.space} is already private.` };
  }
  if (outcome.command === "grant-credits") return grantReport(outcome);
  const name = outcome.username;
  if (outcome.result === "unknown") return { ok: false, sentence: `No account has the username ${name}.` };
  if (outcome.command === "unsuspend") return { ok: true, sentence: outcome.result === "done" ? `${name} is no longer suspended and can sign in again.` : `${name} isn’t suspended.` };
  if (outcome.result === "done") return { ok: true, sentence: outcome.ended > 0 ? `${name} is now suspended, and Steelman signed them out of ${sessions(outcome.ended)}.` : `${name} is now suspended, and they had no sessions to end.` };
  return { ok: true, sentence: outcome.ended > 0 ? `${name} is already suspended, and Steelman signed them out of ${sessions(outcome.ended)}.` : `${name} is already suspended.` };
}

/** The sentence after the email's lines, for each way it can end, which never names the address. */
const EMAILED = {
  sent: "Steelman emailed this report to the builder.",
  printed: "MARGIN_REPORT_TO, RESEND_API_KEY, or EMAIL_FROM isn't set, so Steelman printed this report here and didn't email it.",
  failed: "Resend refused the margin report's email, so it wasn't sent.",
} as const;

/** `margin-report --email` (M4j-3): sends the weekly email at once, on any day, and prints its subject and lines. */
async function emailMarginReport(db: Db, clock: Clock, { marginEmail }: OperatorDependencies): Promise<{ ok: boolean; sentence: string }> {
  const fetch = marginEmail?.fetch ?? globalThis.fetch;
  const email = await buildMarginEmail({ db, now: clock.now(), fetch });
  // Printed below with the rest, so nothing is printed twice.
  const outcome = await deliverMarginEmail(email, marginEmail?.delivery ?? null, () => {});
  return { ok: outcome !== "failed", sentence: [email.subject, ...email.lines, EMAILED[outcome]].join("\n") };
}

/** The sentence when every kind already had today's row. */
export const ALREADY_REPRICED = "Steelman repriced less than 6 days ago, so it wrote no new price.";

/** `reprice` (M4j-6): reprices at once, on any day, and prints each price it moved, or that none moved. */
async function repriceNow(db: Db, clock: Clock, { reprice: setUp }: OperatorDependencies): Promise<{ ok: boolean; sentence: string }> {
  const result = await reprice(db, { now: clock.now(), fetch: setUp?.fetch ?? globalThis.fetch });
  const moved = repriceText(result);
  const written = result.lines.filter((line) => line.written).length;
  const summary = written === 0 ? ALREADY_REPRICED : `Steelman wrote this week's price for ${written === 1 ? "1 AI action" : `${written} AI actions`}.`;
  return { ok: true, sentence: [...moved, summary].join("\n") };
}

/**
 * `resume <kind>` (M4j-8): writes one `resume` row at the kind's price now, which turns the kind back on. It takes the
 * reprice's lock, so it never lands between a run's read and its row. A kind that isn't paused gets no row.
 */
async function resume(db: Db, clock: Clock, kind: string): Promise<{ ok: boolean; sentence: string }> {
  if (!isJobKind(kind) || !hasBand(kind)) return { ok: false, sentence: `No AI action is called ${kind}.` };
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${REPRICE_LOCK})`.execute(trx);
    const now = clock.now();
    const price = await currentPrice(trx, kind, now);
    if (!price.paused) return { ok: true, sentence: `The ${kindName(kind)} isn’t turned off, so Steelman changed nothing.` };
    await trx
      .insertInto("ai_price")
      .values({ kind, credits: price.credits, cost_cap_usd: String(price.costCapUsd), effective_at: now, multiple: null, reason: "resume", paused: false, created_at: now })
      .execute();
    return { ok: true, sentence: `Steelman turned the ${kindName(kind)} back on, and the next reprice judges it again.` };
  });
}

/** What a grant says. Only a grant that went through succeeds. */
function grantReport(outcome: Extract<OperatorOutcome, { command: "grant-credits" }>): { ok: boolean; sentence: string } {
  const name = outcome.username;
  if (outcome.result === "done") return { ok: true, sentence: `${name} had ${credits(outcome.before)} and now has ${outcome.after}.` };
  if (outcome.result === "deleted") return { ok: false, sentence: `The account ${name} is deleted, so Steelman granted no credits.` };
  if (outcome.result === "suspended") return { ok: false, sentence: `${name} is suspended, so Steelman granted no credits.` };
  return { ok: false, sentence: `No account has the username ${name}.` };
}

/** Runs one command against the database, at the clock's time. */
export async function runOperator(db: Db, clock: Clock, command: OperatorCommand, dependencies: OperatorDependencies = {}): Promise<{ ok: boolean; sentence: string }> {
  if (command.command === "make-private") {
    const result = await makeSpacePrivate(db, clock, command.space);
    return report({ command: "make-private", result: result === "done" ? "done" : result === "already_private" ? "already" : "unknown", space: command.space });
  }
  if (command.command === "grant-credits") return report(await grant(db, clock, command.username, command.amount));
  if (command.command === "margin-report" && command.email) return emailMarginReport(db, clock, dependencies);
  // Several lines of plain sentences, printed together.
  if (command.command === "margin-report") return { ok: true, sentence: reportText(await marginReport(db, { now: clock.now() })).join("\n") };
  if (command.command === "reprice") return repriceNow(db, clock, dependencies);
  if (command.command === "resume") return resume(db, clock, command.kind);
  if (command.command === "check-report") return { ok: true, sentence: checkReportText(await checkReport(db, { now: clock.now() })).join("\n") };
  const { command: which, username: typed } = command;
  return report(
    await db.transaction().execute(async (trx): Promise<OperatorOutcome> => {
      // Capitals don't count, as they don't when a username is picked. Locked, as a deletion locks it, so a deletion
      // or a second command waits.
      const account = await trx
        .selectFrom("account")
        .select(["id", "username", "suspended_at"])
        .where(sql<string>`lower(username)`, "=", typed.toLowerCase())
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!account) return { command: which, result: "unknown", username: typed };
      const username = account.username ?? typed;
      if (which === "unsuspend") {
        if (account.suspended_at === null) return { command: which, result: "already", username };
        // Replies made while suspended never reach the daily email (M3e-6).
        await trx.updateTable("account").set({ suspended_at: null, replies_through: clock.now() }).where("id", "=", account.id).execute();
        return { command: which, result: "done", username };
      }
      if (account.suspended_at === null) await trx.updateTable("account").set({ suspended_at: clock.now() }).where("id", "=", account.id).execute();
      // Every time, so a session written as an earlier suspend ran ends too.
      const ended = await trx.deleteFrom("sign_in.session").where("account_id", "=", account.id).executeTakeFirst();
      return { command: which, result: account.suspended_at === null ? "done" : "already", username, ended: Number(ended.numDeletedRows) };
    }),
  );
}

/**
 * Gives a person credits (K-04, M4b-5): one grant row caused by the `steelman` stand-in, which the first operator change
 * makes, as make-private's does. The account row is locked first, as a deletion locks it, so a deletion running now
 * waits or finishes first; credits.ts then locks the credit account row, in the order it documents. A deleted or
 * suspended account gets nothing.
 */
async function grant(db: Db, clock: Clock, typed: string, amount: number): Promise<OperatorOutcome> {
  return db.transaction().execute(async (trx): Promise<OperatorOutcome> => {
    // Capitals don't count. A deleted account keeps its username while it is held, so it is found and named as deleted.
    const account = await trx
      .selectFrom("account")
      .select(["id", "username", "suspended_at", "deleted_at"])
      .where(sql<string>`lower(username)`, "=", typed.toLowerCase())
      .forUpdate()
      .executeTakeFirst();
    if (!account) return { command: "grant-credits", result: "unknown", username: typed };
    const username = account.username ?? typed;
    if (account.deleted_at !== null) return { command: "grant-credits", result: "deleted", username };
    if (account.suspended_at !== null) return { command: "grant-credits", result: "suspended", username };
    const now = clock.now();
    await trx
      .insertInto("account")
      .values({ id: OPERATOR_ACCOUNT, username: OPERATOR_ACCOUNT, created_at: now, deleted_at: now })
      .onConflict((c) => c.column("id").doNothing())
      .execute();
    const { balance } = await grantCredits(trx, { account: account.id, amount, causedBy: OPERATOR_ACCOUNT, at: now });
    return { command: "grant-credits", result: "done", username, before: balance - amount, after: balance };
  });
}
