// The notice of a rise (K-04, M4j-7; plans/build-plan.md, M4j, "The notice in
// the app"). The job list carries each raise waiting to take effect, and in
// the 30 days before one does, the action's button adds one sentence to its
// hint, and the account page's Credits card shows the same sentence. As
// GitHub's Copilot docs announce a change of rate, it is one dated sentence
// that names the action and its new price: "AI wording will cost 12 credits
// from January 20." The date is the day in UTC, as the builder's weekly email
// gives it.

import type { PriceChange } from "@steelman/shared";

/** What each kind is called in the sentence. The drafts without sources are the ones started with Search off (M4g-8). */
const NOTICE_NAMES: Readonly<Record<string, string>> = {
  check: "AI check",
  wording_draft: "AI wording",
  argument_draft: "AI argument",
  wording_sketch: "AI wording without Search",
  argument_sketch: "AI argument without Search",
};

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** "AI wording will cost 12 credits from January 20." */
export function priceChangeSentence(change: PriceChange): string {
  return `${NOTICE_NAMES[change.kind] ?? "AI help"} will cost ${credits(change.credits)} from ${dayOf(change.from)}.`;
}

/** The sentence for a kind's waiting raise, or null when none is waiting. */
export function noticeFor(changes: readonly PriceChange[] | undefined, kind: string): string | null {
  const change = changes?.find((one) => one.kind === kind);
  return change ? priceChangeSentence(change) : null;
}

/** Whether the job list names the kind as switched off because it loses money (M4j-8), so its button isn't drawn. */
export function isPaused(jobs: { paused?: readonly string[] } | null | undefined, kind: string): boolean {
  return jobs?.paused?.includes(kind) ?? false;
}
