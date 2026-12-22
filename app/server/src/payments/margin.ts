// The weekly margin report (K-04, M4d-8; plans/ai-buildout.md §7, "What
// keeps it true after launch"; plans/build-plan.md, M4d, "Stripe's fee in the
// report"). The operator job's `margin-report` command prints it.
//
// For the last 7 days and for all time, for each kind of job, it gives:
//   * the jobs started, and those charged for (their spend wasn't refunded,
//     or a smaller one took its place: a draft with Search on that found no
//     source and was written without one, jobs.ts finishForLessIn);
//   * the credits spent on the charged jobs, split into granted and bought;
//   * the dollars those credits brought in: a bought credit is worth what its
//     purchase paid, less Stripe's estimated fee, over the purchase's credits,
//     and a granted credit is worth nothing (creditLots says which purchase
//     each spent credit came from);
//   * the provider dollars of every job of the kind, charged or not;
//   * the margin with granted credits counted at nothing, and the margin over
//     bought credits alone, where the bought credits bear their share of the
//     kind's cost.
// Then the week's purchases, refunds by who started them, disputes, expired
// credits, the credits the builder granted, and the free credits accounts
// started with (K-04, Dec 17). Both kinds count as granted above: they were
// given away, not sold.
//
// Then, for each kind on the price list but the test job, the credits it
// needs (M4j-1; plans/build-plan.md, M4j): over the last 30 days, its jobs,
// the jobs charged, its mean cost, its loaded cost (loadedCostUsd in
// pricing.ts), the credits the multiplier of 3 needs at the cheapest credit's
// net value, rounded up, its price today, and the multiple that price brings
// in. A kind with fewer than 20 jobs in the 30 days is too few to judge.
//
// A job is counted in the period it was started. Stripe's fee is estimated
// from its published rate, not read from Stripe, and the 2% allowance for
// refunds and disputes is left out of what credits brought in, because the
// week's real refunds and disputes are listed. The report is plain numbers:
// it names no person, account, purchase, or job.

import type { Kysely } from "kysely";
import { isStartGrant } from "../credits.ts";
import type { Database } from "../db/database.ts";
import { creditLots } from "./lots.ts";
import type { LedgerRow, SpendSource } from "./lots.ts";
import { PACK_LIST } from "./packs.ts";
import { MULTIPLIER, STRIPE_FIXED_CENTS, STRIPE_SHARE, UNMEASURED_KIND, cheapestCreditNetValueUsd, loadedCostUsd, notChargedShareOf, purchaseNetCentsPerCredit, stripeFeeCents } from "./pricing.ts";
import { PRICE_LIST } from "../runner/prices.ts";
import { currentPrices } from "./current-price.ts";

/** How many days the report's week is. */
export const REPORT_DAYS = 7;
const DAY = 24 * 60 * 60_000;
/** How many days the credits each action needs are worked out over (M4j-1). */
export const NEEDS_DAYS = 30;
/** The fewest jobs of a kind in those days that its line judges. */
export const ENOUGH_JOBS = 20;

/** What a kind's credits need to be, over the last 30 days (M4j-1). The numbers that need enough jobs are null without them. */
export interface KindNeed {
  kind: string;
  /** Every job of the kind started in the 30 days, and those whose spend wasn't refunded. */
  jobs: number;
  charged: number;
  /** The mean provider cost over every job, charged or not, in dollars, or null with no jobs. */
  meanCostUsd: number | null;
  /** The loaded cost (pricing.ts), or null with fewer than 20 jobs or none charged. */
  loadedCostUsd: number | null;
  /** The whole credits the multiplier of 3 needs at the cheapest credit's net value, rounded up. */
  creditsNeeded: number | null;
  /** The kind's price today, in credits. */
  credits: number;
  /** What the price today brings in at the cheapest credit's net value, as a multiple of the loaded cost. */
  multiple: number | null;
}

/** One kind of job over one period. */
export interface KindMargin {
  kind: string;
  /** Every job of the kind started in the period. */
  jobs: number;
  /** The jobs whose spend wasn't refunded. */
  charged: number;
  /** The credits spent on the charged jobs, and how many of them were granted and how many bought. */
  credits: number;
  grantedCredits: number;
  boughtCredits: number;
  /** What the spent credits brought in, in dollars, with granted credits at nothing. */
  broughtInUsd: number;
  /** The provider dollars of every job of the kind, charged or not. */
  costUsd: number;
  /** What was brought in, less the cost. */
  marginUsd: number;
  /** What was brought in, less the bought credits' share of the cost, or null when no bought credit was spent. */
  boughtMarginUsd: number | null;
}

/** A count of refunds or disputes and the cents they gave back. */
export interface MoneyBack {
  count: number;
  cents: number;
}

export interface MarginReport {
  now: Date;
  days: number;
  /** Each kind's line for the last 7 days, and for all time, in the kinds' order. */
  week: KindMargin[];
  allTime: KindMargin[];
  /**
   * The days the credits each action needs are worked out over, and each kind's line (M4j-1). marginReport always gives
   * both; a report put together by hand may leave them out, and then it prints no such line.
   */
  needsDays?: number;
  needs?: KindNeed[];
  /** The week's paid purchases, what they paid, and Stripe's estimated fee on them. */
  purchases: { count: number; cents: number; feeCents: number };
  /** The week's refunds that didn't fail, by who started them. `deletion` is a payment that came after its account was deleted. */
  refunds: { person: MoneyBack; stripe: MoneyBack; deletion: MoneyBack };
  /** The week's disputes. */
  disputes: MoneyBack;
  /** The credits that expired in the week, and those the builder granted in it. */
  expiredCredits: number;
  grantedCredits: number;
  /** The free credits accounts started with in the week. marginReport always gives it; a report put together by hand may leave it out. */
  startCredits?: number;
}

/** The report as marginReport works it out, with the credits each action needs always given. */
export type WorkedMarginReport = MarginReport & Required<Pick<MarginReport, "needs" | "needsDays">>;

interface Job {
  kind: string;
  /** The credits it cost in the end, when a smaller spend took the place of the one it started with. */
  less: number | null;
  createdAt: Date;
  costUsd: number;
  /** Where the job's credits came from, or null when it wasn't charged for. */
  paid: SpendSource | null;
}

/** Works the report out from the database, as of `now`. It reads and locks nothing else. */
export async function marginReport(db: Kysely<Database>, { now }: { now: Date }): Promise<WorkedMarginReport> {
  const weekStart = new Date(now.getTime() - REPORT_DAYS * DAY);
  const needsStart = new Date(now.getTime() - NEEDS_DAYS * DAY);
  const inWeek = (at: Date | null) => at !== null && at > weekStart && at <= now;

  const [ledger, purchases, jobRows, refundRows] = await Promise.all([
    db.selectFrom("credit_ledger").select(["id", "account_id", "caused_by", "amount", "reason", "refund_of", "purchase_id", "job_id", "at"]).orderBy("account_id").orderBy("id").execute(),
    db.selectFrom("credit_purchase").select(["id", "cents", "credits", "state", "paid_at"]).execute(),
    db.selectFrom("ai_job").select(["id", "kind", "spend_entry", "cost_usd", "created_at"]).where("created_at", "<=", now).execute(),
    db.selectFrom("credit_refund").select(["cents", "started_by", "state", "created_at"]).execute(),
  ]);

  // Each person's spends, with where their credits came from, read from their own ledger in order.
  const sources = new Map<string, SpendSource>();
  const byPerson = new Map<string, LedgerRow[]>();
  for (const row of ledger) {
    if (row.at > now) continue;
    const rows = byPerson.get(row.account_id) ?? [];
    rows.push({ id: String(row.id), amount: row.amount, reason: row.reason, refundOf: row.refund_of === null ? null : String(row.refund_of), purchase: row.purchase_id });
    byPerson.set(row.account_id, rows);
  }
  for (const rows of byPerson.values()) for (const spend of creditLots(rows).spends) sources.set(spend.spend, spend);

  const netCents = new Map(purchases.map((purchase) => [purchase.id, purchaseNetCentsPerCredit(purchase)]));
  // The spend a job kept: the one it started with, or the smaller one that took its place, which only names the job.
  const kept = new Map<string, { source: SpendSource; less: number | null }>();
  const spendOf = new Map(jobRows.filter((row) => row.spend_entry !== null).map((row) => [String(row.spend_entry), row.id]));
  for (const row of ledger) {
    const source = row.reason === "spend" ? sources.get(String(row.id)) : undefined;
    const first = spendOf.get(String(row.id));
    const job = first ?? row.job_id;
    if (source && !source.refunded && job !== null) kept.set(job, { source, less: first === undefined ? -row.amount : null });
  }
  const jobs: Job[] = jobRows.map((row) => {
    const spend = kept.get(row.id);
    return { kind: row.kind, less: spend?.less ?? null, createdAt: row.created_at, costUsd: row.cost_usd === null ? 0 : Number(row.cost_usd), paid: spend?.source ?? null };
  });
  const lines = (period: Job[]) => kindLines(period, netCents);

  const weekRefunds = refundRows.filter((row) => inWeek(row.created_at));
  // A row with no cents holds credits a dashboard refund took late (webhook.ts), and the refund's own row counts it.
  const back = (startedBy: string): MoneyBack => {
    const rows = weekRefunds.filter((row) => row.started_by === startedBy && row.state !== "failed" && row.cents > 0);
    return { count: rows.length, cents: rows.reduce((sum, row) => sum + row.cents, 0) };
  };
  const paid = purchases.filter((purchase) => purchase.state === "paid" && inWeek(purchase.paid_at));
  const weekLedger = ledger.filter((row) => inWeek(row.at));
  const credits = (reason: string) => weekLedger.filter((row) => row.reason === reason).reduce((sum, row) => sum + Math.abs(row.amount), 0);
  const startCredits = weekLedger.filter(isStartGrant).reduce((sum, row) => sum + row.amount, 0);

  return {
    now,
    days: REPORT_DAYS,
    week: lines(jobs.filter((job) => inWeek(job.createdAt))),
    allTime: lines(jobs),
    needsDays: NEEDS_DAYS,
    needs: kindNeeds(jobs.filter((job) => job.createdAt > needsStart), await currentPrices(db, now)),
    purchases: {
      count: paid.length,
      cents: paid.reduce((sum, purchase) => sum + purchase.cents, 0),
      feeCents: Math.round(paid.reduce((sum, purchase) => sum + stripeFeeCents(purchase.cents), 0)),
    },
    refunds: { person: back("person"), stripe: back("stripe"), deletion: back("deletion") },
    disputes: { count: weekRefunds.filter((row) => row.started_by === "dispute").length, cents: weekRefunds.filter((row) => row.started_by === "dispute").reduce((sum, row) => sum + row.cents, 0) },
    expiredCredits: credits("expiry"),
    grantedCredits: credits("grant") - startCredits,
    startCredits,
  };
}

/** Each kind's line over these jobs, in the kinds' alphabetical order. */
function kindLines(jobs: readonly Job[], netCents: ReadonlyMap<string, number>): KindMargin[] {
  const kinds = [...new Set(jobs.map((job) => job.kind))].sort();
  return kinds.map((kind) => {
    const ofKind = jobs.filter((job) => job.kind === kind);
    let charged = 0;
    let grantedCredits = 0;
    let boughtCredits = 0;
    let broughtInCents = 0;
    for (const { paid } of ofKind) {
      if (!paid) continue;
      charged += 1;
      grantedCredits += paid.granted;
      for (const from of paid.purchases) {
        boughtCredits += from.credits;
        broughtInCents += from.credits * (netCents.get(from.purchase) ?? 0);
      }
    }
    const credits = grantedCredits + boughtCredits;
    const costUsd = ofKind.reduce((sum, job) => sum + job.costUsd, 0);
    const broughtInUsd = broughtInCents / 100;
    return {
      kind,
      jobs: ofKind.length,
      charged,
      credits,
      grantedCredits,
      boughtCredits,
      broughtInUsd,
      costUsd,
      marginUsd: broughtInUsd - costUsd,
      boughtMarginUsd: boughtCredits === 0 ? null : broughtInUsd - costUsd * (boughtCredits / credits),
    };
  });
}

/** Each priced kind's credits needed over these jobs, in the price list's order, the test job left out (M4j-1). */
function kindNeeds(jobs: readonly Job[], prices: Readonly<Record<string, { credits: number }>>): KindNeed[] {
  const netUsd = cheapestCreditNetValueUsd(PACK_LIST.packs);
  const kinds = Object.keys(PRICE_LIST.kinds).filter((kind) => kind !== UNMEASURED_KIND) as (keyof typeof PRICE_LIST.kinds)[];
  return kinds.map((kind) => {
    const ofKind = jobs.filter((job) => job.kind === kind);
    const charged = ofKind.filter((job) => job.paid !== null).length;
    const less = ofKind.map((job) => job.less).filter((credits): credits is number => credits !== null);
    // The kind's price today, from the price table (M4j-5), which is its floor on the list until a reprice moves it.
    const credits = prices[kind]?.credits ?? PRICE_LIST.kinds[kind].credits;
    const meanCostUsd = ofKind.length === 0 ? null : ofKind.reduce((sum, job) => sum + job.costUsd, 0) / ofKind.length;
    if (ofKind.length < ENOUGH_JOBS || charged === 0 || meanCostUsd === null) {
      return { kind, jobs: ofKind.length, charged, meanCostUsd, loadedCostUsd: null, creditsNeeded: null, credits, multiple: null };
    }
    const loaded = loadedCostUsd({ meanUsd: meanCostUsd, notChargedShare: notChargedShareOf({ jobs: ofKind.length, whole: charged - less.length, lessCredits: less.reduce((sum, credits) => sum + credits, 0), price: credits }) });
    // A hair under a whole number is that number: sums of cents in floating point mustn't add a credit.
    const creditsNeeded = Math.max(0, Math.ceil((MULTIPLIER * loaded) / netUsd - 1e-9));
    return { kind, jobs: ofKind.length, charged, meanCostUsd, loadedCostUsd: loaded, creditsNeeded, credits, multiple: loaded > 0 ? (credits * netUsd) / loaded : null };
  });
}

// The words.

/** What a person calls each kind, one and many, for the report's sentences. An unlisted kind reads as its words and "job". */
const KIND_NAMES: Readonly<Record<string, { one: string; many: string }>> = {
  check: { one: "evidence check", many: "evidence checks" },
  wording_draft: { one: "wording draft", many: "wording drafts" },
  argument_draft: { one: "argument draft", many: "argument drafts" },
  wording_sketch: { one: "wording draft without sources", many: "wording drafts without sources" },
  argument_sketch: { one: "argument draft without sources", many: "argument drafts without sources" },
};

/** A kind's name for a person, as one of it or as many. */
export function kindName(kind: string, count: "one" | "many" = "one"): string {
  const named = KIND_NAMES[kind];
  if (named) return named[count];
  const words = kind.replaceAll("_", " ");
  return count === "one" ? `${words} job` : `${words} jobs`;
}

/** A kind's credits-needed line, as one sentence that starts with `when`, such as "In the 30 days to December 21" (M4j-1). */
export function needText(when: string, line: KindNeed): string {
  const many = kindName(line.kind, "many");
  if (line.jobs < ENOUGH_JOBS) {
    const there = line.jobs === 0 ? `there were no ${many}` : line.jobs === 1 ? `there was 1 ${kindName(line.kind)}` : `there were ${line.jobs} ${many}`;
    return `${when}, ${there}, which is too few to judge.`;
  }
  if (line.loadedCostUsd === null || line.creditsNeeded === null) return `${when}, there were ${line.jobs} ${many}, and none was charged for, so their loaded cost can't be worked out.`;
  if (line.multiple === null) return `${when}, ${line.jobs} ${many} had no provider cost, so the rule needs no credits, and they cost ${line.credits}.`;
  const loaded = `${(Math.round(line.loadedCostUsd * 1000) / 10).toFixed(1)}¢`;
  return `${when}, ${line.jobs} ${many} had a loaded cost of ${loaded}, so the rule needs ${plural(line.creditsNeeded, "credit")}, and they cost ${line.credits}, which is ${line.multiple.toFixed(1)} times the loaded cost.`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dollars = (usd: number) => `$${Math.abs(Math.round(usd * 100) / 100).toFixed(2)}`;
const cents = (n: number) => dollars(n / 100);
/** "a margin of $0.10", or "a loss of $0.03" when it rounds below zero. */
const margin = (usd: number) => (Math.round(usd * 100) < 0 ? `a loss of ${dollars(usd)}` : `a margin of ${dollars(usd)}`);
const dayOf = (at: Date) => at.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** One kind's sentences over a period that starts with `when`, such as "In the 7 days to December 11". */
function kindText(when: string, line: KindMargin): string {
  // The kind's name as the credits-needed lines say it (kindName), so a kind has one name in the whole report.
  const jobs = (n: number) => `${n} ${kindName(line.kind, n === 1 ? "one" : "many")}`;
  if (line.charged === 0) {
    const started = line.jobs === 1 ? `${when}, people started ${jobs(1)}, and it wasn't charged for.` : `${when}, people started ${jobs(line.jobs)}, and none was charged for.`;
    return `${started} ${line.jobs === 1 ? "That job" : "Those jobs"} cost ${dollars(line.costUsd)}, which is ${margin(line.marginUsd)}.`;
  }
  const sentences = [`${when}, people spent ${plural(line.credits, "credit")} on ${jobs(line.charged)}.`];
  if (line.grantedCredits > 0) sentences.push(`${line.grantedCredits} of those credits ${line.grantedCredits === 1 ? "was" : "were"} granted and brought in nothing.`);
  const cost = line.jobs === line.charged ? (line.jobs === 1 ? "the job cost" : "the jobs cost") : `all ${jobs(line.jobs)}, charged or not, cost`;
  sentences.push(`Those credits brought in ${dollars(line.broughtInUsd)}, and ${cost} ${dollars(line.costUsd)}.`);
  const bought =
    line.boughtMarginUsd === null
      ? "no bought credit was spent on these jobs, so there is no margin over bought credits alone"
      : `${margin(line.boughtMarginUsd)} over bought credits alone`;
  sentences.push(`That leaves ${margin(line.marginUsd)} with granted credits counted at nothing, and ${bought}.`);
  return sentences.join(" ");
}

/** The lines the operator command prints: whole plain sentences, with dollars to the cent. */
export function reportText(report: MarginReport): string[] {
  const day = dayOf(report.now);
  const week = `In the ${report.days} days to ${day}`;
  const lines = [`This is Steelman's margin report for the ${report.days} days to ${day}, ${report.now.getUTCFullYear()}.`];
  for (const line of report.needs ?? []) lines.push(needText(`In the ${report.needsDays ?? NEEDS_DAYS} days to ${day}`, line));

  const { purchases, refunds, disputes } = report;
  const quiet =
    report.week.length === 0 &&
    purchases.count === 0 &&
    refunds.person.count + refunds.stripe.count + refunds.deletion.count + disputes.count === 0 &&
    report.expiredCredits === 0 &&
    report.grantedCredits === 0 &&
    !report.startCredits;
  if (quiet) {
    lines.push(`Nothing happened in the ${report.days} days to ${day}: nobody started an AI job, paid for credits, was refunded, or opened a dispute, and no credits were granted or expired.`);
  } else {
    if (report.week.length === 0) lines.push(`${week}, nobody started an AI job.`);
    for (const line of report.week) lines.push(kindText(week, line));
    lines.push(
      purchases.count === 0
        ? `In those ${report.days} days, nobody paid for a purchase.`
        : `In those ${report.days} days, people paid for ${plural(purchases.count, "purchase")} worth ${cents(purchases.cents)}, and Stripe's fee on ${purchases.count === 1 ? "it" : "them"} is about ${cents(purchases.feeCents)}.`,
    );
    if (refunds.person.count > 0) lines.push(`People asked for ${plural(refunds.person.count, "refund")} of unused credits, worth ${cents(refunds.person.cents)}.`);
    if (refunds.stripe.count > 0) lines.push(`Stripe sent ${plural(refunds.stripe.count, "refund")} that the app didn't ask for, worth ${cents(refunds.stripe.cents)}.`);
    if (refunds.deletion.count > 0) lines.push(`Payments that came after their accounts were deleted led to ${plural(refunds.deletion.count, "refund")}, worth ${cents(refunds.deletion.cents)}.`);
    if (refunds.person.count + refunds.stripe.count + refunds.deletion.count === 0) lines.push(`Nobody was refunded in those ${report.days} days.`);
    lines.push(disputes.count === 0 ? "Nobody opened a dispute." : `People opened ${plural(disputes.count, "dispute")}, worth ${cents(disputes.cents)}.`);
    const expired = report.expiredCredits === 0 ? "No credits expired" : `${plural(report.expiredCredits, "credit")} expired`;
    lines.push(`${expired}, and the builder granted ${report.grantedCredits === 0 ? "none" : plural(report.grantedCredits, "credit")}.`);
    if (report.startCredits) lines.push(`Steelman gave people ${report.startCredits} free credits to start with.`);
  }

  if (report.allTime.length === 0) lines.push("Since Steelman began, nobody has started an AI job.");
  for (const line of report.allTime) lines.push(kindText("Since Steelman began", line));
  lines.push(
    `Stripe's fee is an estimate from its published rate of ${(STRIPE_SHARE * 100).toFixed(1)}% and ${STRIPE_FIXED_CENTS}¢ a purchase. What credits brought in has that fee taken out but not the 2% allowance for refunds and disputes, because the week's real ones are listed instead.`,
  );
  return lines;
}
