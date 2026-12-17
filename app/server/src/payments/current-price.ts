// A kind's price at a time (K-04, M4j-5; plans/build-plan.md, M4j, "Where the
// price lives", "The bands", and "The cap above the floor"; plans/ai-buildout.md
// §7, "Prices that follow costs").
//
// A kind's price is its latest ai_price row in effect that moved it, a raise or
// a fall (the row with the latest effective_at that has come, the newest of
// them on a tie), or its floor in prices.ts when none has. A hold, a pause, or
// a resume keeps the price in effect and never sets one, so when the builder
// changes a floor, the weekly holds written at the old floor don't keep the old
// price (December 17). Whether the kind is paused (M4j-8) is read from
// the newest row written that is in effect, so a pause written while a raise
// waits still holds once the raise's date comes. The test job has no band and
// is always its floor.
//
// The cost cap. At the floor a kind keeps its decided cap (54¢ for a draft,
// 9.5¢ for a check, 9¢ for a draft without sources). Above the floor the cap
// grows in proportion to the price and stops at the break-even cap: what the
// credits bring in at the cheapest credit's net value, after OpenRouter's fee.
// A row stores the cap it was written with, as a record, but a start never
// takes it: the row's credits are held inside the kind's band in prices.ts
// (a row above a ceiling narrowed since is read at the ceiling), and the cap
// is the one capFor gives those credits today. So an edit to a floor, a
// ceiling, or a cap in prices.ts holds from the next start (the second
// reader's finding).
//
// A start reads its price once, inside its own transaction (jobs.ts), and the
// job keeps the credits, the cap, and the version: the list's version, and the
// row's ID when a row set it. A later row never changes a job already started,
// and a refund gives back what that job's own spend took.
//
// checkPriceBands is the price guard's band (test/price-bands.test.ts).

import type { Kysely } from "kysely";
import type { Database } from "../db/database.ts";
import { PRICE_BANDS, PRICE_LIST, hasBand } from "../runner/prices.ts";
import type { BandedKind, JobKind, PriceBand } from "../runner/prices.ts";
import type { Pack } from "./packs.ts";
import { PACK_LIST } from "./packs.ts";
import { MULTIPLIER, OPENROUTER_SHARE, cheapestCreditNetValueUsd, loadedCostUsd, priceHolds } from "./pricing.ts";
import type { PriceListToCheck } from "./pricing.ts";

/** Why a price row was written. The database doesn't list these words (Q24). */
export type PriceReason = "raise" | "lower" | "hold" | "pause" | "resume";

/** A kind's price at a time, as a start charges it and a button shows it. */
export interface CurrentPrice {
  kind: JobKind;
  credits: number;
  costCapUsd: number;
  /** What the job records as its list's version: the list's, with the row's ID when a row set the price. */
  version: string;
  /** The ai_price row that set the price, or null at the floor with no row. */
  row: string | null;
  /** Whether the kind is switched off because it loses money (M4j-8). */
  paused: boolean;
}

/** What `credits` bring in at the cheapest credit's net value, less OpenRouter's fee: the most a job may cost without a loss. */
export function breakEvenCapUsd(credits: number, packs: readonly Pack[] = PACK_LIST.packs): number {
  return (credits * cheapestCreditNetValueUsd(packs)) / (1 + OPENROUTER_SHARE);
}

/** Dollars cut down to a hundredth of a cent, so a cap is never rounded up past what it may be. */
const cutUsd = (usd: number) => Math.floor(usd * 10_000 + 1e-6) / 10_000;

/**
 * A kind's cost cap at a price: its decided cap at the floor, and above it the cap in proportion to the price, never
 * past the break-even cap. `given` replaces the floor and its cap, for the guard's tests.
 */
export function capFor(kind: JobKind, credits: number, given?: { floor: number; floorCapUsd: number }): number {
  const floor = given?.floor ?? PRICE_LIST.kinds[kind].credits;
  const floorCapUsd = given?.floorCapUsd ?? PRICE_LIST.kinds[kind].costCapUsd;
  if (credits === floor) return floorCapUsd;
  return cutUsd(Math.min((floorCapUsd * credits) / floor, breakEvenCapUsd(credits)));
}

/** The floor's price, with no row. */
function floorPrice(kind: JobKind): CurrentPrice {
  const listed = PRICE_LIST.kinds[kind];
  return { kind, credits: listed.credits, costCapUsd: listed.costCapUsd, version: PRICE_LIST.version, row: null, paused: false };
}

type Row = { id: string; kind: string; credits: number; cost_cap_usd: string; effective_at: Date; reason: string; paused: boolean };

/** The reasons that set a price. Every other row keeps the price in effect. */
const MOVES: readonly string[] = ["raise", "lower"] satisfies PriceReason[];

/** Credits held inside the kind's band in prices.ts: never under its floor or over its ceiling. */
export function inBand(kind: BandedKind, credits: number): number {
  return Math.min(Math.max(credits, PRICE_LIST.kinds[kind].credits), PRICE_BANDS[kind].ceiling);
}

/** The price from a kind's rows in effect, or its floor: the credits of the last row that moved it, held inside the band, and the bands' cap for them. */
function priceFrom(kind: JobKind, rows: readonly Row[]): CurrentPrice {
  if (!hasBand(kind) || rows.length === 0) return floorPrice(kind);
  const byId = (a: Row, b: Row) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);
  const newest = [...rows].sort(byId).at(-1)!;
  const setter = rows
    .filter((row) => MOVES.includes(row.reason))
    .sort((a, b) => a.effective_at.getTime() - b.effective_at.getTime() || byId(a, b))
    .at(-1);
  if (!setter) return { ...floorPrice(kind), paused: newest.paused };
  const credits = inBand(kind, setter.credits);
  return { kind, credits, costCapUsd: capFor(kind, credits), version: `${PRICE_LIST.version}+ai_price-${setter.id}`, row: setter.id, paused: newest.paused };
}

const ROW_COLUMNS = ["id", "kind", "credits", "cost_cap_usd", "effective_at", "reason", "paused"] as const;

/** A kind's price at `at`. Pass a transaction to read it inside one. */
export async function currentPrice(db: Kysely<Database>, kind: JobKind, at: Date): Promise<CurrentPrice> {
  if (!hasBand(kind)) return floorPrice(kind);
  const rows = await db.selectFrom("ai_price").select(ROW_COLUMNS).where("kind", "=", kind).where("effective_at", "<=", at).execute();
  return priceFrom(kind, rows);
}

/** Every kind's price at `at`, in one read. */
export async function currentPrices(db: Kysely<Database>, at: Date): Promise<Record<JobKind, CurrentPrice>> {
  const rows = await db.selectFrom("ai_price").select(ROW_COLUMNS).where("effective_at", "<=", at).execute();
  const kinds = Object.keys(PRICE_LIST.kinds) as JobKind[];
  return Object.fromEntries(kinds.map((kind) => [kind, priceFrom(kind, rows.filter((row) => row.kind === kind))])) as Record<JobKind, CurrentPrice>;
}

/**
 * Each kind's raise that is written and waiting to take effect at `at` (M4j-7), with its new credits and its date. The
 * reprice never raises a waiting raise again (reprice.ts), so a kind has one at most; the earliest is taken.
 */
export async function waitingRaises(db: Kysely<Database>, at: Date): Promise<{ kind: JobKind; credits: number; from: Date }[]> {
  const rows = await db.selectFrom("ai_price").select(["kind", "credits", "effective_at"]).where("reason", "=", "raise").where("effective_at", ">", at).orderBy("effective_at").orderBy("id").execute();
  const seen = new Set<string>();
  const raises: { kind: JobKind; credits: number; from: Date }[] = [];
  for (const row of rows) {
    if (seen.has(row.kind) || !Object.hasOwn(PRICE_LIST.kinds, row.kind)) continue;
    seen.add(row.kind);
    const kind = row.kind as JobKind;
    raises.push({ kind, credits: hasBand(kind) ? inBand(kind, row.credits) : row.credits, from: row.effective_at });
  }
  return raises;
}

const usd = (value: number): string => `$${value.toFixed(4)}`;
const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/**
 * Every way the bands break the rules, each as one plain sentence: each floor meets the multiplier at its measured
 * cost, each ceiling is at least its floor, each step is a whole number of credits that divides the distance between
 * them, and for a kind whose price can move, the cap at the ceiling, in proportion to the floor's cap, is no more than
 * the break-even cap. An empty list means they pass.
 */
export function checkPriceBands(
  packs: readonly Pack[],
  priceList: PriceListToCheck,
  bands: Readonly<Record<string, PriceBand>> = PRICE_BANDS,
  { capAtCeiling }: { capAtCeiling?: (kind: string, ceiling: number) => number } = {},
): string[] {
  const problems: string[] = [];
  const netUsd = cheapestCreditNetValueUsd(packs);
  for (const [kind, band] of Object.entries(bands)) {
    const listed = priceList.kinds[kind];
    if (!listed) {
      problems.push(`The kind ${kind} has a band but no price on the list.`);
      continue;
    }
    const floor = listed.credits;
    if (listed.measured && !priceHolds(floor, netUsd, loadedCostUsd(listed.measured))) {
      problems.push(`The kind ${kind}'s floor of ${credits(floor)} brings in less than ${MULTIPLIER} times its loaded cost of ${usd(loadedCostUsd(listed.measured))}.`);
    }
    if (band.ceiling < floor) {
      problems.push(`The kind ${kind} has a ceiling of ${credits(band.ceiling)}, which is under its floor of ${floor}.`);
      continue;
    }
    if (!(Number.isInteger(band.step) && band.step >= 1) || (band.ceiling - floor) % band.step !== 0) {
      problems.push(`The kind ${kind} moves by ${credits(band.step)}, which doesn't divide the ${credits(band.ceiling - floor)} between its floor and its ceiling.`);
      continue;
    }
    if (band.ceiling > floor) {
      const cap = capAtCeiling ? capAtCeiling(kind, band.ceiling) : (listed.costCapUsd * band.ceiling) / floor;
      const breakEven = breakEvenCapUsd(band.ceiling, packs);
      if (cap > breakEven) {
        problems.push(`The kind ${kind} has a cost cap of ${usd(cap)} at its ceiling of ${credits(band.ceiling)}, which is more than its break-even cap of ${usd(breakEven)}.`);
      }
    }
  }
  return problems;
}

export type { BandedKind };
