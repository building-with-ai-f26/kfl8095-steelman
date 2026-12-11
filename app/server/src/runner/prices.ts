// The price list (K-04, M4c-2; plans/ai-buildout.md §4, "Credits, step by
// step", and §7). For each kind of AI job: what it costs the person in
// credits, the most it may cost us in dollars, and how long it may run
// before the sweep calls it dead. A job records the list's version when it
// starts, so a later price change never changes what an old job cost.
//
// The only kind so far is `test`, a job with a fake model that exists outside
// production only (M4c). Its numbers are placeholders that M4d replaces.

export interface Price {
  /** What the person pays, in whole credits. */
  credits: number;
  /** The most the job may cost us, in dollars. */
  costCapUsd: number;
  /** How long the job may run, from its claim, before the sweep fails it. */
  timeCapMinutes: number;
}

export const PRICE_LIST = {
  version: "2026-12-10-placeholder",
  kinds: {
    test: { credits: 1, costCapUsd: 0.01, timeCapMinutes: 2 },
  },
} as const satisfies { version: string; kinds: Record<string, Price> };

export type JobKind = keyof typeof PRICE_LIST.kinds;

/** Whether a stored word names a kind on the list. */
export function isJobKind(kind: string): kind is JobKind {
  return Object.hasOwn(PRICE_LIST.kinds, kind);
}

/** A kind's price, its cost cap, and its time cap. */
export function priceOf(kind: JobKind): Price {
  return PRICE_LIST.kinds[kind];
}
