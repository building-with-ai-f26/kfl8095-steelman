// The weekly email to the builder (K-04, M4j-3; plans/build-plan.md, M4j,
// "What the email says"; plans/ai-buildout.md §7, "Prices that follow
// costs"). It puts together, in this order:
//
//   * one sentence for each decision the builder needs to make, or one that
//     says nothing needs a decision;
//   * the price check's sentences (price-watch.ts, M4j-2), which each need a
//     decision, or one that says no watched price moved;
//   * the margin report as the operator command prints it (margin.ts), which
//     begins with the credits each action needs (M4j-1).
//
// A decision is needed when an action's price is at its ceiling and brings in
// under 3 times its loaded cost, when the price check says anything, or when
// an action's mean loaded cost passes what its credits bring in. Each action's
// band (its floor, ceiling, and step) arrived with M4j-5: the email that goes
// out takes each kind's ceiling from it, and marginEmail's own default, for a
// report put together by hand, still treats every price as its own ceiling.
// With the week's reprice (M4j-6), it also says each price that moved.
//
// The daily job sends it on Mondays (UTC), and the operator's
// `margin-report --email` sends it at once. With MARGIN_REPORT_TO, the Resend
// key, or the sender missing, it is printed to the log and not sent. Like the
// report, it names no person, and the builder's address is read from the
// environment and never written in code or printed.

import type { Db } from "../db/database.ts";
import { resendEmail } from "../email.ts";
import type { MarginReportSender } from "../email.ts";
import { CHECK } from "../runner/check-model.ts";
import { DRAFTS } from "../runner/draft-model.ts";
import { PRICE_BANDS, PRICE_LIST } from "../runner/prices.ts";
import type { BandedKind } from "../runner/prices.ts";
import { repriceText } from "./reprice.ts";
import type { RepriceResult } from "./reprice.ts";
import { PACK_LIST } from "./packs.ts";
import { MULTIPLIER, cheapestCreditNetValueUsd } from "./pricing.ts";
import { kindName, marginReport, reportText } from "./margin.ts";
import type { WorkedMarginReport } from "./margin.ts";
import { watchPrices } from "./price-watch.ts";

/** The first line of an email with nothing to decide. */
export const NO_DECISION = "Nothing in this week's report needs a decision.";
/** The line in place of the price check's sentences when it has none. */
export const PRICES_HELD = "No watched model's list price on OpenRouter moved by more than 10%.";

/** The email, before it is sent: its subject, its lines in order, and which of them are decisions. */
export interface MarginEmail {
  subject: string;
  lines: string[];
  decisions: string[];
}

/** Where the email goes: an address and a sender, or null when it can only be printed. */
export type MarginDelivery = { to: string; sender: MarginReportSender } | null;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The models the features name (record 007): the evidence check's and the AI drafts', each once. */
export const NAMED_MODELS: readonly string[] = [...new Set([CHECK.model, ...Object.values(DRAFTS).map((draft) => draft.model)])];

/** Whether the daily job sends the email today: on Mondays, in UTC. */
export function isReportDay(now: Date): boolean {
  return now.getUTCDay() === 1;
}

/** Each kind's ceiling in credits. Until M4j-5 writes the bands, a kind's ceiling is its price today. */
function priceToday(kind: string): number {
  return Object.hasOwn(PRICE_LIST.kinds, kind) ? PRICE_LIST.kinds[kind as keyof typeof PRICE_LIST.kinds].credits : Number.POSITIVE_INFINITY;
}

const cents = (usd: number, places: number) => `${(Math.round(usd * 100 * 10 ** places) / 10 ** places).toFixed(places)}¢`;
const dayOf = (at: Date) => at.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** Each kind's ceiling in its band (M4j-5), which the weekly email uses. A kind with no band can't move, so its ceiling is its price. */
export function bandCeiling(kind: string): number {
  return Object.hasOwn(PRICE_BANDS, kind) ? PRICE_BANDS[kind as BandedKind].ceiling : priceToday(kind);
}

/**
 * Puts the email together from a worked report and the price check's sentences. With the week's reprice (M4j-6), the
 * sentences for each price it moved, and for a list it couldn't read, come after the decisions.
 */
export function marginEmail(
  report: WorkedMarginReport,
  priceSentences: readonly string[],
  { ceilingOf = priceToday, reprice }: { ceilingOf?: (kind: string) => number; reprice?: RepriceResult } = {},
): MarginEmail {
  const netUsd = cheapestCreditNetValueUsd(PACK_LIST.packs);
  const decisions: string[] = [];
  // The kinds the reprice switched off (M4j-8): this week's pause says what it cost, and a pause that holds says it is
  // still off. Either takes the place of the report's own sentence about that kind.
  const off = new Set<string>();
  for (const line of reprice?.lines ?? []) {
    if (!line.paused) continue;
    off.add(line.kind);
    const one = kindName(line.kind);
    if (line.reason === "pause" && line.written && line.loadedUsd !== null) {
      const bringsInUsd = line.from * netUsd;
      const its = line.from === 1 ? "its credit brings" : `its ${line.from} credits bring`;
      decisions.push(`The ${one}'s mean loaded cost of ${cents(line.loadedUsd, 1)} is more than the ${cents(bringsInUsd, 2)} ${its} in, so Steelman turned the ${one} off.`);
    } else if (line.reason === "pause" && line.written && line.meanUsd !== undefined) {
      // Every job gave its credits back, so there is no loaded cost to name (M4j-8).
      decisions.push(`The ${one} gave back the credits of all ${line.jobs} of its jobs, which cost ${cents(line.meanUsd, 1)} each on average, so Steelman turned the ${one} off.`);
    } else {
      decisions.push(`The ${one} is still turned off until the builder runs resume ${line.kind}.`);
    }
  }
  for (const line of report.needs) {
    if (line.loadedCostUsd === null || line.multiple === null || off.has(line.kind)) continue;
    const one = kindName(line.kind);
    const bringsInUsd = line.credits * netUsd;
    if (line.loadedCostUsd > bringsInUsd) {
      const its = line.credits === 1 ? "its credit brings" : `its ${line.credits} credits bring`;
      decisions.push(`The ${one}'s mean loaded cost of ${cents(line.loadedCostUsd, 1)} is more than the ${cents(bringsInUsd, 2)} ${its} in, so each ${one} loses money.`);
    } else if (line.multiple < MULTIPLIER && line.credits >= ceilingOf(line.kind)) {
      const credits = line.credits === 1 ? "1 credit" : `${line.credits} credits`;
      decisions.push(`The ${one} costs ${credits}, which is its ceiling, and it brings in only ${line.multiple.toFixed(1)} times its loaded cost.`);
    }
  }
  decisions.push(...priceSentences);

  const subject = decisions.length > 0 ? "Steelman's margin report needs a decision." : `Steelman's margin report for the week to ${dayOf(report.now)}.`;
  const lines = [...(decisions.length > 0 ? decisions : [NO_DECISION]), ...(reprice ? repriceText(reprice) : []), ...(priceSentences.length > 0 ? [] : [PRICES_HELD]), ...reportText(report)];
  return { subject, lines, decisions };
}

/** Works the report out and checks the list prices, then puts the email together. */
export async function buildMarginEmail({ db, now, fetch, named = NAMED_MODELS, reprice }: { db: Db; now: Date; fetch: Fetch; named?: readonly string[]; reprice?: RepriceResult }): Promise<MarginEmail> {
  const [report, priceSentences] = await Promise.all([marginReport(db, { now }), watchPrices({ fetch, named })]);
  // Each kind's ceiling is its band's (M4j-5), so a draft below its ceiling asks for no decision: the reprice raises it.
  return marginEmail(report, priceSentences, { ceilingOf: bandCeiling, ...(reprice ? { reprice } : {}) });
}

/**
 * Where the email goes, from the environment: MARGIN_REPORT_TO, RESEND_API_KEY, and EMAIL_FROM, each trimmed. With any
 * of them missing it answers null, and the email is printed instead.
 */
export function marginDelivery(env: Readonly<Record<string, string | undefined>>, fetch?: typeof globalThis.fetch): MarginDelivery {
  const to = env.MARGIN_REPORT_TO?.trim();
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim();
  if (!to || !apiKey || !from) return null;
  return { to, sender: resendEmail({ apiKey, from, ...(fetch ? { fetch } : {}) }) };
}

/** What became of the email. */
export type MarginEmailOutcome = "sent" | "printed" | "failed";

/** Sends the email, or prints it when there is nowhere to send it. A refusal is said without the address, and isn't thrown. */
export async function deliverMarginEmail(email: MarginEmail, delivery: MarginDelivery, print: (line: string) => void): Promise<MarginEmailOutcome> {
  if (!delivery) {
    for (const line of [email.subject, ...email.lines]) print(line);
    return "printed";
  }
  try {
    await delivery.sender.sendMarginReport(delivery.to, email.subject, email.lines);
    return "sent";
  } catch {
    return "failed";
  }
}
