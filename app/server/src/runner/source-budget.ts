// The limit on a draft's source text (K-03, K-04, M4f-7; plans/ai-buildout.md
// §7 and §13, answer 26). A draft's write step reads at most about 120,000
// characters of source text in all, which keeps the most a job can cost
// under its cap.
//
// fitSources takes the sources a write step may read, in groups, in order:
// for a row's wording draft, the first wording's sources, then the other top
// wordings' sources (M4f-7), then the new pages its search found (M4f-8); for
// a side's argument draft, the pages it opened (M4g-3). Each source has
// already been cut to 20,000 characters. It keeps each one whole while the
// total stays within the limit, and leaves out each one that doesn't fit, so
// a smaller source after a long one may still be kept. A pure function: it
// reads only what it is handed.

/** The most characters of source text a draft's write step reads, in all. */
export const MAX_WRITE_SOURCE_CHARS = 120_000;

/** The sources a write step reads, in order, and how many were left out because they didn't fit. */
export interface FittedSources<T> {
  kept: T[];
  leftOut: number;
}

/** Keeps the sources, group by group and in order, whose texts together stay within `limit` characters. */
export function fitSources<T extends { text: string }>(groups: readonly (readonly T[])[], limit: number = MAX_WRITE_SOURCE_CHARS): FittedSources<T> {
  const kept: T[] = [];
  let leftOut = 0;
  let total = 0;
  for (const group of groups) {
    for (const source of group) {
      if (total + source.text.length > limit) {
        leftOut++;
        continue;
      }
      kept.push(source);
      total += source.text.length;
    }
  }
  return { kept, leftOut };
}
