// What a person reads about a row's AI draft on the board (K-03, K-04, M4f-4;
// plans/ai-buildout.md §2 and §5): the robot's hint on the form's toggle, the
// AI form's field, Start's description, the running card, the landing's
// announcement, and a refused start. The service sends words such as
// "already_drafting"; each becomes one whole plain sentence here (AGENTS.md
// rule 13). By the builder's decision of Dec 12, a line the controls already
// make clear is cut, or moved to a hover title and an accessible name: the
// field has a label and no placeholder, Start has no sentence of its own (its
// form's name says what it does), the running card's title is the byline, and
// the note shows in quotes after an icon named "Your note". How a draft ends is
// said by the progress card (jobs/words.ts). Since the builder's note of Dec 16
// (M7-1), the field's name is its placeholder, in the written draft's style,
// and the price shows beside Search in the footer, so ✓'s name says it too.

import type { DraftStartAnswer, SideDraftStartAnswer } from "@steelman/shared";
import { priceChangedSentence, refusalSentence, shortSentence } from "../jobs/words.ts";
import { aiByline } from "./ai-words.ts";
import { WHY } from "./display.ts";

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/**
 * What an AI draft does: the robot's hover, and its description for a screen reader. Its name says "AI draft", and
 * Start's face says the price, so the price isn't said here (M4f-9, the builder's rule of Dec 12). The globe's hover
 * says what Search adds, so this says nothing of sources or search (M4g-8).
 */
export function draftAbout(): string {
  return "AI reads this row and writes a clearer wording of the same idea.";
}

/** The globe's hover and description: what a draft with Search on does besides (M4g-8). */
export const SEARCH_ABOUT = "AI also reads the sources, searches the web for more, and checks each one it cites.";

/**
 * What Start costs and starts (M4g-8). With the globe drawn, `price` is the draft without sources' and `searchPrice`
 * the researched draft's, and the globe chooses. With no globe, `price` is the one kind the service offers: the
 * draft without sources when `sources` is false, and otherwise the researched draft, as before M4g-8.
 */
export function draftChoice({ search, price, searchPrice, sources = true }: { search: boolean; price: number; searchPrice: number | undefined; sources?: boolean }): { price: number; research: boolean } {
  if (searchPrice !== undefined) return search ? { price: searchPrice, research: true } : { price, research: false };
  return { price, research: sources };
}

/** The note field's placeholder, which is also its name (M7-1). */
export const DRAFT_FOCUS_LABEL = "What to improve (optional)";

/** Whose AI: "lin_zhao’s AI", or "Your AI" before the reader's username is known. */
const whose = (name: string | null) => (name === null ? "Your AI" : aiByline(name));

/** The running card's title, the byline alone: "lin_zhao’s AI". Its steps and the card's name say what it does. */
export function draftRunningTitle(name: string | null): string {
  return whose(name);
}

/** The running card's name for a screen reader, which says what it drafts. */
export function draftRunningLabel(name: string | null): string {
  return `${whose(name)} is drafting a clearer wording.`;
}

/** The name and hover of the icon before the person's note on the running card, which shows in quotes. */
export const YOUR_NOTE = "Your note";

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
    case "kind_paused":
      // The weekly reprice switched this kind off because it loses money (M4j-8); the job list then leaves its button out.
      return "Steelman has turned this AI draft off for now, and your credits are untouched.";
    case "price_changed":
      return priceChangedSentence(answer.price);
    case "signed_out":
    case "ai_off":
    case "hourly_limit":
    case "running_limit":
    case "daily_ceiling":
    case "unpaid_limit":
      return refusalSentence(answer, canBuy);
    default:
      return "Steelman couldn’t start the AI draft. Try again.";
  }
}

/** Why a start was refused: the row's own, or the side's. */
export type DraftRefused = Exclude<DraftStartAnswer | SideDraftStartAnswer, { status: "started" }> | "not_found" | "invalid" | "unreachable";

/** What the shared form and running card say for one kind of draft: a row's wording, or a side's argument (M4g-5). */
export interface DraftWords {
  /** The AI form's name. */
  formLabel: string;
  /** The name of the pen and the robot's group. */
  groupLabel: string;
  /** The robot's hover and description. */
  about: string;
  /** The note field's placeholder and name. */
  fieldLabel: string;
  /** The globe's hover and description: what Search adds to this kind of draft (M4g-8). */
  searchAbout: string;
  runningLabel(name: string | null): string;
  refusal(answer: DraftRefused, price: number, canBuy?: boolean): string;
  /** The job kinds the form starts, with Search off and on, whose waiting rise Start's hint says (M4j-7). */
  kinds?: { plain: string; researched: string };
}

/** A row's wording draft (M4f-4). */
export const ROW_DRAFT_WORDS: DraftWords = {
  kinds: { plain: "wording_sketch", researched: "wording_draft" },
  formLabel: "AI draft of a clearer wording",
  groupLabel: "How to add the wording",
  about: draftAbout(),
  fieldLabel: DRAFT_FOCUS_LABEL,
  searchAbout: SEARCH_ABOUT,
  runningLabel: draftRunningLabel,
  refusal: (answer, price, canBuy) => draftRefusal(answer as Parameters<typeof draftRefusal>[0], price, canBuy),
};

/** Why a side's draft was refused, where the person pressed (M4g-5): the side's own reasons, and the rest as a row's. */
export function sideDraftRefusal(answer: DraftRefused, price: number, canBuy = false): string {
  if (answer === "not_found") return "Steelman can’t draft an argument for this side.";
  if (typeof answer === "object" && answer.status === "refused") {
    if (answer.reason === "already_drafting") return "Your AI is already drafting an argument for this side.";
    if (answer.reason === "option_deleted") return "This option was deleted, so AI can’t draft an argument for it.";
    if (answer.reason === "not_allowed") return "Only people who can add arguments can ask for an AI draft.";
  }
  return draftRefusal(answer as Parameters<typeof draftRefusal>[0], price, canBuy);
}

/**
 * A side's argument draft (M4g-5). The robot's hover leaves the price to Start's face, as the row's does since M4f-9.
 */
export const SIDE_DRAFT_WORDS: DraftWords = {
  kinds: { plain: "argument_sketch", researched: "argument_draft" },
  formLabel: "AI draft of a new argument",
  groupLabel: "How to add the argument",
  about: "AI reads the arguments on this side, looks for a reason none of them makes, and writes it.",
  fieldLabel: "What should it look into? (optional)",
  // A side's draft reads no source the side already cites, so its globe says only what Search adds.
  searchAbout: "AI also searches the web and checks each source it cites.",
  runningLabel: (name) => `${whose(name)} is drafting a new argument.`,
  refusal: sideDraftRefusal,
};

/** Said by the board when the asker's new argument shows; the progress card says where it went (jobs/words.ts). */
export const SIDE_LANDED = "The new argument starts with no votes.";
