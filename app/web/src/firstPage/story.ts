// What the first page tells, and when (M6-3, L-10): the example's question, its arguments, its votes, and the moment
// of each step. Nothing here draws. The picture is drawn from one number, how many screens the reader has scrolled,
// so scrolling back up plays the story backward.
//
// The example was written for this page. Its votes and percentages are made up, and the page says so. Its one source
// is real: the International AI Safety Report 2026, read on Dec 16, 2026. Its executive summary says it has become
// more common for models to tell test settings from real deployment, and that current systems lack the capabilities
// for loss of control. So it backs the first claim below and not the second.

/** Something people vote on. `pace` shapes when its votes arrive: below 1 early, above 1 late. */
export interface Voted {
  votes: number;
  pace: number;
}
export interface Argument extends Voted {
  id: string;
  text: string;
  /** The share who say the sources support it, shown in the result. */
  support: number;
  /** The wording that leads in the result, when the argument has several. */
  best?: string;
}
export interface Side {
  name: string;
  /** In the order they start, before anyone votes. */
  args: readonly Argument[];
}
export interface Wording extends Voted {
  id: string;
  text: string;
}
export interface Claim {
  id: string;
  text: string;
  yes: Voted;
  no: Voted;
}

export const QUESTION = "Should we slow down AI?";
export const PURPOSE = "Build the strongest case for every side.";

const TESTED = "We check that AI is safe by testing it, but some models can already tell when they are being tested.";
const UNSAFE = "We can’t yet tell whether a powerful AI is safe.";

export const SIDES: readonly [Side, Side] = [
  {
    name: "Slow it down",
    args: [
      { id: "laws", text: "AI is changing faster than we can write laws for it.", votes: 33, pace: 0.5, support: 67 },
      { id: "undo", text: "A few lost years would cost less than a mistake we can’t undo.", votes: 40, pace: 1, support: 50 },
      { id: "test", text: UNSAFE, votes: 61, pace: 1.3, support: 88, best: TESTED },
    ],
  },
  {
    name: "Keep going",
    args: [
      { id: "race", text: "If careful countries stop, less careful ones will build it first.", votes: 30, pace: 0.5, support: 58 },
      { id: "cars", text: "We made cars and planes safe by using them and fixing what went wrong.", votes: 37, pace: 0.95, support: 80 },
      { id: "cure", text: "AI could help us find cures sooner.", votes: 52, pace: 1.25, support: 72, best: "If AI can speed up cures, every year of delay is a year that patients wait." },
    ],
  },
];

/** The first side's leading argument, worded three ways, in the order they start. */
export const WORDINGS: readonly Wording[] = [
  { id: "w0", text: UNSAFE, votes: 4, pace: 0.5 },
  { id: "w1", text: "Testing may not be enough to keep AI safe.", votes: 11, pace: 0.9 },
  { id: "w2", text: TESTED, votes: 18, pace: 1.35 },
];

export const SOURCE = { name: "International AI Safety Report 2026", url: "https://internationalaisafetyreport.org/publication/international-ai-safety-report-2026" };
/** Two claims with the same source, which supports the first and not the second. */
export const CLAIMS: readonly [Claim, Claim] = [
  { id: "e0", text: TESTED, yes: { votes: 21, pace: 1 }, no: { votes: 3, pace: 0.8 } },
  { id: "e1", text: "AI models are already plotting to escape our control.", yes: { votes: 2, pace: 0.6 }, no: { votes: 19, pace: 1 } },
];

/** The sentence under each step. */
export const CAPTIONS = ["The most important arguments rise to the top.", "The best wording moves to the front.", "The evidence shows which claims hold up.", "This leaves the strongest case for each side."] as const;

// ---------- When, in screens scrolled ----------

export type Span = readonly [from: number, to: number];
export interface Times {
  markOut: Span;
  purposeIn: Span;
  /** "Together." arrives, after a pause. */
  together: Span;
  purposeOut: Span;
  /** The camera tips up until it looks straight down at the board's canvas. */
  flat: Span;
  board: Span;
  rank: Span;
  /** The column turns into a row. */
  turn: Span;
  word: Span;
  /** The canvas tilts away, so the evidence has a near and a far. */
  tilt: Span;
  weigh: Span;
  back: Span;
  /** On a phone, the switch moves to the other side. */
  swap: Span;
  end: Span;
  last: number;
}
const NEVER: Span = [99, 100];
const SHARED = {
  markOut: [0.12, 0.62],
  purposeIn: [0.5, 1.1],
  together: [1.4, 1.95],
  purposeOut: [2.3, 2.65],
  flat: [2.3, 3.15],
  board: [2.8, 3.5],
  rank: [3.6, 5.2],
  turn: [5.5, 6.1],
  word: [6.15, 7.25],
  tilt: [7.55, 8.25],
  weigh: [8.3, 9.5],
  back: [9.85, 10.5],
} as const;

/** A phone shows one side at a time, as the board does, so its result takes a little longer. */
export function times(phone: boolean): Times {
  return phone ? { ...SHARED, swap: [11, 11.35], end: [11.85, 12.55], last: 12.85 } : { ...SHARED, swap: NEVER, end: [11, 11.7], last: 12 };
}

/** The moments drawn as still pictures under reduced motion. The third is the one "How it works" leads to. */
export function stills(phone: boolean): number[] {
  const { last } = times(phone);
  return [0, 2.1, 5.35, 7.4, 9.7, 10.75, ...(phone ? [11.6] : []), last];
}

/** How fast the page moves by itself (drift.ts), in screens a second: slower where a step is done and can be read. */
export function pace(t: Times, at: number): number {
  const rests: Span[] = [[t.together[1], t.purposeOut[0]], [t.rank[1], t.turn[0]], [t.word[1], t.tilt[0]], [t.weigh[1], t.back[0]], [t.back[1], t.swap === NEVER ? t.end[0] : t.swap[0]], ...(t.swap === NEVER ? [] : [[t.swap[1], t.end[0]] as const])];
  return rests.some(([from, to]) => at >= from && at < to) ? 0.14 : 0.36;
}

// ---------- Small maths ----------

export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** How far p is through a span, from 0 to 1. */
export const span = (p: number, [a, b]: Span) => clamp((p - a) / (b - a));
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const ease = (t: number) => 1 - (1 - t) ** 3;
export const inout = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
/** A fixed number from 0 to 1 for a pair of whole numbers, so every visit draws the same picture. */
export function scatter(a: number, b: number): number {
  let h = Math.imul(a + 4096, 374761393) + Math.imul(b + 4096, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ---------- Votes decide the order ----------

/** An item's votes after a share u of the voting. */
export const score = (item: Voted, u: number) => (u <= 0 ? 0 : item.votes * Math.min(1, u) ** item.pace);

/** For items in the order they start, the share of the voting at which each passes each one above it (2 when it never does). */
export type Crossings = readonly (readonly number[])[];
export function crossings(items: readonly Voted[]): Crossings {
  return items.map((item, i) =>
    items.slice(0, i).map((above) => {
      for (let u = 0.01; u <= 1; u += 0.005) if (score(item, u) > score(above, u) + 0.5) return u;
      return 2;
    }),
  );
}

/** How long two items take to trade places, as a share of the voting each way. */
const TRADE = 0.05;
/** How far item j is ahead of item i at u: 1 when it's above, 0 when it's below, and between while they trade. */
export function ahead(when: Crossings, i: number, j: number, u: number): number {
  const at = (i > j ? when[i]?.[j] : when[j]?.[i]) ?? 2;
  const traded = smooth(clamp((u - at + TRADE) / (2 * TRADE)));
  return i > j ? 1 - traded : traded;
}
/** How far item i is lifted off the board at u, as it passes one above it. */
export function lift(when: Crossings, i: number, u: number): number {
  return Math.max(0, ...(when[i] ?? []).map((at) => 1 - Math.abs(u - at) / (TRADE * 1.6)));
}
/** Each item's place at u, counting from 0 at the front. */
export const place = (when: Crossings, count: number, i: number, u: number) => Array.from({ length: count }, (_, j) => (j === i ? 0 : ahead(when, i, j, u))).reduce((sum, each) => sum + each, 0);
