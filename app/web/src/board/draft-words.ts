// What a person reads about a row's AI draft on the board (K-03, K-04, M4f-4;
// plans/ai-buildout.md §2 and §5): the robot's hint on the form's toggle, the
// AI form's field, Start's description, the running card, the landing's
// announcement, and a refused start. The service sends words such as
// "already_drafting"; each becomes one whole plain sentence here (AGENTS.md
// rule 13). How a draft ends is said by the progress card (jobs/words.ts).

import type { DraftStartAnswer } from "@steelman/shared";
import { refusalSentence, shortSentence } from "../jobs/words.ts";
import { aiByline } from "./ai-words.ts";
import { WHY } from "./display.ts";

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** What an AI draft does and costs: the robot's description for a screen reader, and its hint after "AI draft:". */
export function draftAbout(price: number): string {
  return `AI reads the wordings in this row and writes a clearer one of the same idea. It costs ${credits(price)}.`;
}

/** The robot's hint on the form's toggle: what an AI draft does, and its price. */
export function draftHint(price: number): string {
  return `AI draft: ${draftAbout(price)}`;
}

export const DRAFT_FOCUS_PLACEHOLDER = "What should it improve? (optional)";
/** The note's visible label above the field, which is also its name. */
export const DRAFT_FOCUS_LABEL = "What to improve (optional)";

/** Start's description for a screen reader: what it does. Its name is its face, which already says the price. */
export const DRAFT_START_WHAT = "AI writes a clearer wording of this row.";

/** Whose AI: "lin_zhao’s AI", or "Your AI" before the reader's username is known. */
const whose = (name: string | null) => (name === null ? "Your AI" : aiByline(name));

/** The running card's title: "lin_zhao’s AI is drafting." */
export function draftRunningTitle(name: string | null): string {
  return `${whose(name)} is drafting.`;
}

/** The running card's name for a screen reader, which says what it drafts. */
export function draftRunningLabel(name: string | null): string {
  return `${whose(name)} is drafting a clearer wording.`;
}

/** The person's note on the running card, as text. */
export function draftFocusSentence(focus: string): string {
  return `You asked it to improve “${focus}”.`;
}

/**
 * Said by the board when the asker's draft shows in the row. The progress card already says "AI added a wording at the
 * end of the row." (jobs/words.ts), so the board adds only what that doesn't say, and each is heard once.
 */
export const DRAFT_LANDED = "The new wording starts with no articulation votes.";

/** Why Start was refused, where the person pressed, with the price the draft would have cost. */
export function draftRefusal(answer: Exclude<DraftStartAnswer, { status: "started" }> | "not_found" | "invalid" | "unreachable", price: number, canBuy = false): string {
  if (answer === "not_found") return "Steelman can’t draft a wording for this row.";
  if (answer === "invalid") return "Steelman couldn’t start the AI draft. Try again.";
  if (answer === "unreachable") return refusalSentence("unreachable");
  if (answer.status === "queue_refused") return `Steelman couldn’t start the AI draft, and your ${credits(price)} came back.`;
  switch (answer.reason) {
    case "already_drafting":
      return "Your AI is already drafting a wording for this row.";
    case "draft_hourly_limit":
      return `You’ve started ${answer.limit} AI drafts in the last hour. Try again later.`;
    case "argument_deleted":
      return "This argument was deleted, so AI can’t draft a wording for it.";
    case "no_wording":
      return "This row has no wording AI can read, so AI can’t draft one.";
    case "not_allowed":
      return "Only people who can add wordings can ask for an AI draft.";
    case "board_closed":
      return WHY.closed.why;
    case "no_access":
      return "You no longer have access to this steelman.";
    case "short":
      return shortSentence(answer.price, answer.balance, canBuy);
    case "new_buyer_limit":
      return `In the week after your first purchase, you can spend up to ${answer.limit} bought credits a day. Try again tomorrow.`;
    case "signed_out":
    case "ai_off":
    case "hourly_limit":
    case "daily_ceiling":
      return refusalSentence(answer, canBuy);
    default:
      return "Steelman couldn’t start the AI draft. Try again.";
  }
}
