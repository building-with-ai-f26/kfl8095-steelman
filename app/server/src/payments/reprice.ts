// The weekly reprice (K-04, M4j-6; plans/build-plan.md, M4j, "What sets the
// price", "When it moves", and "Notice"; plans/ai-buildout.md §7, "Prices
// that follow costs"). The daily job runs it on Mondays (UTC), and the
// operator's `reprice` runs it at once, on staging.
//
// For each kind with a band (prices.ts), over the jobs started in the last 30
// days that have ended:
//
//   * its cost is the higher of the jobs' mean measured cost and the mean of
//     their counts priced at OpenRouter's list on the day (a job with no counts,
//     or whose model the list leaves out, counts its measured cost). A draft
//     with Search on that was written without sources in the end counts its
//     whole cost, and as charged only for the part of the price it paid;
//   * its loaded cost and the multiple its price today brings in follow the
//     pricing rule (pricing.ts), with the cheapest credit's net value;
//   * it writes one ai_price row: a raise by one step under 3 times, taking
//     effect at 12:00 UTC on the first day at least 30 days later, so the rise
//     begins on the day the notice names from UTC−12 to UTC+12; a fall by one step, at once, when this run's
//     multiple and the one the kind's last row measured are both over 4.5;
//     and otherwise a hold. A price never leaves its band, a raise already
//     waiting is never raised again, and a hold keeps the price in effect.
//     With fewer than 20 jobs, or none charged, the row holds with an empty
//     multiple.
//   * a kind whose loaded cost passes what its credits bring in, with at least
//     20 jobs, gets a `pause` row instead (M4j-8), and so does a kind with at
//     least 20 jobs, none of them charged, that cost something: its starts are refused until
//     the builder's `resume`, and the alert line ai_kind_paused is printed.
//     While it is paused each run holds it paused, and after a resume a run
//     judges only the jobs started since, so it can't flap on old jobs.
//
// A list that can't be read leaves the measured cost alone, and the email
// says so (LIST_NOT_USED). The whole run takes one advisory lock in one
// transaction, and a kind whose newest row a run wrote is less than 6 days
// old gets no new one (REPRICE_GAP_DAYS), so two runs on one Monday, or the
// operator's reprice on the Tuesday after, never move a price twice in a
// week. The builder's `resume` row doesn't count, and works at any time.
// A start that races the run reads the price before or after its row, and
// either way its job keeps the price it read (current-price.ts).

import { sql } from "kysely";
import type { Db } from "../db/database.ts";
import { PRICE_BANDS, PRICE_LIST } from "../runner/prices.ts";
import type { BandedKind } from "../runner/prices.ts";
import { capFor, currentPrice } from "./current-price.ts";
import type { PriceReason } from "./current-price.ts";
import { kindName } from "./margin.ts";
import { PACK_LIST } from "./packs.ts";
import { readList } from "./price-watch.ts";
import { MULTIPLIER, cheapestCreditNetValueUsd, loadedCostUsd, notChargedShareOf } from "./pricing.ts";
import { printAlert } from "../runner/jobs.ts";
import type { AlertLog } from "../runner/jobs.ts";

/** The days of jobs a run judges. */
export const REPRICE_DAYS = 30;
/** The fewest jobs a run judges. */
export const REPRICE_ENOUGH_JOBS = 20;
/** Over this multiple twice running, a price falls by one step. */
export const LOWER_OVER = 4.5;
/** A raise takes effect after this many days' notice in the app. */
export const NOTICE_DAYS = 30;
/** A kind whose newest row a run wrote is younger than this gets no new row. */
export const REPRICE_GAP_DAYS = 6;
/** The advisory lock a run takes. Any fixed number no other code uses. */
export const REPRICE_LOCK = 4_242_002;

/** The email's sentence when the list couldn't be read. */
export const LIST_NOT_USED = "Steelman couldn't read OpenRouter's list of models, so this week's reprice used the measured costs alone.";

const DAY = 86_400_000;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What a run did for one kind. */
export interface RepriceLine {
  kind: BandedKind;
  /** The ended jobs judged, and how many of them were charged. */
  jobs: number;
  charged: number;
  /** The multiple the price today brings in, or null with too few jobs. */
  multiple: number | null;
  /** The price in effect today, and the price the row sets. */
  from: number;
  to: number;
  reason: PriceReason;
  /** When the row's price takes effect. */
  effectiveAt: Date;
  /** Whether the price is at its band's ceiling. */
  atCeiling: boolean;
  /** The loaded cost the multiple was worked out from, or null with too few jobs or none charged. */
  loadedUsd: number | null;
  /** With enough jobs and none charged, their mean measured cost, which a pause then names. */
  meanUsd?: number;
  /** Whether the kind is switched off after this run (M4j-8). */
  paused: boolean;
  /** False when a row was already written today, so this run wrote none. */
  written: boolean;
}

export interface RepriceResult {
  now: Date;
  /** Whether OpenRouter's list was read, so the counts were priced at it. */
  listRead: boolean;
  lines: RepriceLine[];
}

/** A model's prices on the list, in dollars a token and a search. */
type ListPrice = { prompt: number; completion: number; search: number };

function listPrices(data: readonly unknown[]): Map<string, ListPrice> {
  const read = (value: unknown) => (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null);
  const prices = new Map<string, ListPrice>();
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, pricing } = entry as { id?: unknown; pricing?: Record<string, unknown> };
    if (typeof id !== "string" || typeof pricing !== "object" || pricing === null) continue;
    const prompt = read(pricing.prompt);
    const completion = read(pricing.completion);
    if (prompt === null || completion === null) continue;
    prices.set(id, { prompt, completion, search: read(pricing.web_search) ?? 0 });
  }
  return prices;
}

const startOfDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/**
 * When a raise written at `now` takes effect: 12:00 UTC on the first day at least NOTICE_DAYS after it. The notice names
 * that UTC day, and at 12:00 UTC it is that day's date everywhere from UTC−12 to UTC+11 (and midnight starting the next
 * day at UTC+12), so the rise never begins before the day named.
 */
export function effectiveDayOfRaise(now: Date): Date {
  const earliest = new Date(now.getTime() + NOTICE_DAYS * DAY);
  const noon = new Date(startOfDay(earliest).getTime() + DAY / 2);
  return noon < earliest ? new Date(noon.getTime() + DAY) : noon;
}

/** Reprices every kind with a band, as of `now`. It never throws for a list that can't be read. */
export async function reprice(db: Db, { now, fetch, log = printAlert }: { now: Date; fetch: Fetch; log?: AlertLog }): Promise<RepriceResult> {
  // The list is read before the transaction, so no lock is held while the network answers.
  const list = await readList(fetch);
  const prices = list ? listPrices(list.data) : null;
  const netUsd = cheapestCreditNetValueUsd(PACK_LIST.packs);
  const since = new Date(now.getTime() - REPRICE_DAYS * DAY);

  const lines = await db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${REPRICE_LOCK})`.execute(trx);
    const done: RepriceLine[] = [];
    for (const kind of Object.keys(PRICE_BANDS) as BandedKind[]) {
      const band = PRICE_BANDS[kind];
      const floor = PRICE_LIST.kinds[kind].credits;
      const today = await currentPrice(trx, kind, now);
      // After the builder turns a kind back on (M4j-8), only the jobs started since are judged, so the jobs that switched
      // it off can't switch it off again at once.
      const resumed = await trx.selectFrom("ai_price").select("created_at").where("kind", "=", kind).where("reason", "=", "resume").orderBy("id", "desc").executeTakeFirst();
      const from = resumed && resumed.created_at > since ? resumed.created_at : since;
      const jobs = await trx
        .selectFrom("ai_job")
        .select(["id", "spend_entry", "cost_usd", "model", "input_tokens", "output_tokens", "searches"])
        .where("kind", "=", kind)
        .where("created_at", ">", from)
        .where("created_at", "<=", now)
        .where("state", "not in", ["queued", "running"])
        .execute();
      const spends = jobs.map((job) => job.spend_entry).filter((entry): entry is string => entry !== null);
      // A draft that was written without sources gave its spend back and kept a smaller one, which names the job
      // (jobs.ts finishForLessIn). It was charged for, at that price.
      const smaller = spends.length === 0 ? [] : await trx.selectFrom("credit_ledger").select("amount").where("reason", "=", "spend").where("job_id", "in", jobs.map((job) => job.id)).where("id", "not in", spends).execute();
      const lessCredits = smaller.reduce((sum, row) => sum - row.amount, 0);
      const refunded = new Set(
        spends.length === 0 ? [] : (await trx.selectFrom("credit_ledger").select("refund_of").where("reason", "=", "refund").where("refund_of", "in", spends).execute()).map((row) => String(row.refund_of)),
      );
      const whole = jobs.filter((job) => job.spend_entry !== null && !refunded.has(String(job.spend_entry))).length;
      const charged = whole + smaller.length;

      let multiple: number | null = null;
      let loadedUsd: number | null = null;
      // Enough jobs, none of them charged, that cost something: every credit came back, so each job lost all it cost.
      const allGivenBack = jobs.length >= REPRICE_ENOUGH_JOBS && charged === 0 ? jobs.reduce((sum, job) => sum + Number(job.cost_usd ?? 0), 0) / jobs.length : 0;
      // The measured mean, and the counts priced at the day's list, of jobs that ended: a queued or running job has no cost yet.
      if (jobs.length >= REPRICE_ENOUGH_JOBS && charged > 0) {
        const measured = jobs.reduce((sum, job) => sum + Number(job.cost_usd ?? 0), 0) / jobs.length;
        const listed = prices
          ? jobs.reduce((sum, job) => {
              const price = job.model === null ? undefined : prices.get(job.model);
              if (!price || job.input_tokens === null || job.output_tokens === null) return sum + Number(job.cost_usd ?? 0);
              return sum + job.input_tokens * price.prompt + job.output_tokens * price.completion + (job.searches ?? 0) * price.search;
            }, 0) / jobs.length
          : measured;
        const loaded = loadedCostUsd({ meanUsd: Math.max(measured, listed), notChargedShare: notChargedShareOf({ jobs: jobs.length, whole, lessCredits, price: today.credits }) });
        loadedUsd = loaded;
        multiple = loaded > 0 ? (today.credits * netUsd) / loaded : null;
      }

      // The kind's last row a reprice wrote: a resume is the builder's, not a run's.
      const last = await trx
        .selectFrom("ai_price")
        .select(["credits", "effective_at", "multiple", "reason", "paused", "created_at"])
        .where("kind", "=", kind)
        .where("reason", "!=", "resume")
        .orderBy("id", "desc")
        .executeTakeFirst();
      if (last && now.getTime() - last.created_at.getTime() < REPRICE_GAP_DAYS * DAY) {
        // A run wrote a row less than 6 days ago, so this run repeats what it did, and writes nothing.
        const was = last.reason as PriceReason;
        const before = was === "lower" ? last.credits + band.step : today.credits;
        const multipleThen = last.multiple === null ? null : Number(last.multiple);
        done.push({ kind, jobs: jobs.length, charged, multiple: multipleThen, loadedUsd, from: before, to: last.credits, reason: was, effectiveAt: last.effective_at, atCeiling: before >= band.ceiling, paused: today.paused, written: false });
        continue;
      }
      const waitingRaise = await trx.selectFrom("ai_price").select("id").where("kind", "=", kind).where("reason", "=", "raise").where("effective_at", ">", now).executeTakeFirst();

      let reason: PriceReason = "hold";
      let to = today.credits;
      let effectiveAt = now;
      let paused = today.paused;
      if (!paused && ((loadedUsd !== null && loadedUsd > today.credits * netUsd) || allGivenBack > 0)) {
        // It loses money on each job: it switches itself off until the builder turns it back on (M4j-8).
        reason = "pause";
        paused = true;
      } else if (!paused && multiple !== null && !waitingRaise) {
        if (multiple < MULTIPLIER && today.credits + band.step <= band.ceiling) {
          reason = "raise";
          to = today.credits + band.step;
          effectiveAt = effectiveDayOfRaise(now);
        } else if (multiple > LOWER_OVER && last?.multiple != null && Number(last.multiple) > LOWER_OVER && today.credits - band.step >= floor) {
          reason = "lower";
          to = today.credits - band.step;
        }
      }
      const line: RepriceLine = { kind, jobs: jobs.length, charged, multiple, loadedUsd, ...(allGivenBack > 0 ? { meanUsd: allGivenBack } : {}), from: today.credits, to, reason, effectiveAt, atCeiling: today.credits >= band.ceiling, paused, written: true };
      await trx
        .insertInto("ai_price")
        .values({ kind, credits: to, cost_cap_usd: String(capFor(kind, to)), effective_at: effectiveAt, multiple: multiple === null ? null : String(multiple), reason, paused, created_at: now })
        .execute();
      done.push(line);
    }
    return done;
  });
  // Each pause's alert line, once its row is committed.
  for (const line of lines) if (line.reason === "pause" && line.written) log({ event: "ai_kind_paused", kind: line.kind });
  return { now, listRead: list !== null, lines };
}

const dayOf = (at: Date) => at.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** The sentence for each price that moved, for the email and the operator's command. */
export function repriceText(result: RepriceResult): string[] {
  const sentences: string[] = [];
  if (!result.listRead) sentences.push(LIST_NOT_USED);
  for (const line of result.lines) {
    if (line.reason === "raise") sentences.push(`Steelman raised the ${kindName(line.kind)} from ${line.from} to ${line.to} credits, which takes effect on ${dayOf(line.effectiveAt)}.`);
    if (line.reason === "lower") sentences.push(`Steelman lowered the ${kindName(line.kind)} from ${line.from} to ${line.to} credits, which takes effect at once.`);
  }
  return sentences;
}
