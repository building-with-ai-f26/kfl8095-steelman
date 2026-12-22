// What a person reads about the AI mark (K-01, K-03, J-02, M4f-5): the
// byline "lin.zhao’s AI", as the prototype's aiByline names the person who
// asked, and the robot's hint, which code writes from the job's kind, model,
// date, and counts (VersionRow.ai), never from anything the model wrote. Each
// line of the hint is a whole plain sentence (AGENTS.md rule 13). "AI draft"
// is a hide reason only on a wording with the mark.

import { REPORT_REASONS } from "@steelman/shared";
import type { HideReason, VersionAi, VersionRow } from "@steelman/shared";
import type { IconName } from "../icons.tsx";
import { shortDate } from "../when.ts";

/** The name the service sends for someone who has deleted their account (server/src/account.ts). */
const DELETED_ACCOUNT = "deleted_account";

/** The byline of a wording AI wrote: the person who asked, and their AI. */
export const aiByline = (name: string): string => `${name}’s AI`;

/**
 * The robot's hint: when and who asked, what the model read, and a caution, in three sentences. The first starts with
 * the date, so it starts with a capital whatever the username. The runner always reads at least one wording, so a 0
 * means the job's counts are missing, and the sentence then gives no number.
 */
export function aiHint(asker: string, ai: VersionAi): string {
  const who = asker === DELETED_ACCOUNT ? "a deleted account" : asker;
  const when = shortDate(ai.at);
  // One sentence for every kind: the byline and the robot already say it is AI's (the builder's decision of Dec 12).
  const asked = `On ${when}, ${who} asked AI to write this.`;
  // A draft without sources read the steelman's wordings and nothing else (M4g-8).
  if (ai.kind === "wording_sketch" || ai.kind === "argument_sketch") return `${asked} It read this steelman and no sources. AI can be wrong, so check it before you vote.`;
  // A draft with Search on that no source backed was written like one without (Dec 21), so no page is behind it.
  if (ai.counts.withoutSources) return `${asked} It searched the web and found no source to use, so it wrote this from the steelman alone. AI can be wrong, so check it before you vote.`;
  // An argument draft read no row: it searched, and cites only what its evidence check kept (M4g-5).
  if (ai.kind === "argument_draft") return [asked, argumentSentence(ai), "AI can be wrong, so read the sources before you vote."].join(" ");
  const { wordings, sources, sourcesRead } = ai.counts;
  // A draft reads the sources of the row's top three wordings (the builder's decision of Dec 12).
  const cites = wordings === 1 ? "it cites" : wordings > 3 ? "the top three cite" : "they cite";
  const theSources = sources === 1 ? "the source" : `the ${sources} sources`;
  const read =
    sources === 0
      ? ""
      : sourcesRead >= sources
        ? ` and ${theSources} ${cites}`
        : sourcesRead === 0
          ? ` but couldn’t read ${theSources} ${cites}`
          : ` and ${sourcesRead} of the ${sources} sources ${cites}`;
  const theWordings = wordings === 0 ? "the wordings" : wordings === 1 ? "the only wording" : `the ${wordings} wordings`;
  const what = `${ai.model} read ${theWordings} in this row${read}.`;
  const searched = searchSentence(ai.counts);
  // Since Dec 17 a draft with no sources of the row's own has the pages its search added.
  const caution = sources === 0 && !ai.counts.citationsKept ? "AI can be wrong, so read it closely before you vote." : "AI can be wrong, so read the sources before you vote.";
  return [asked, what, searched, caution].filter((one) => one !== "").join(" ");
}

const pagesWord = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

/** What the evidence check found of the pages a draft added: "found to support this wording", and how many of them only partly do (Dec 17). */
function found({ citationsKept = 0, citationsPartly = 0 }: VersionAi["counts"]): string {
  if (citationsPartly === 0) return "found to support this wording";
  if (citationsPartly >= citationsKept) return "found to partly support this wording";
  return `found to support this wording, and ${citationsPartly} of them ${citationsPartly === 1 ? "supports" : "support"} it only partly`;
}

/** What an argument draft did: "Claude Haiku 5.5 searched the web, read 5 pages, and cites the 2 that …" (M4g-5). */
function argumentSentence({ model, counts }: VersionAi): string {
  const { newPagesRead = 0, citationsKept = 0 } = counts;
  return `${model} searched the web, read ${pagesWord(newPagesRead)}, and cites the ${citationsKept} that its evidence check ${found(counts)}.`;
}

/** The hover's sentence on a draft's search (M4f-9), or nothing for a draft from before M4f-8. */
function searchSentence(counts: VersionAi["counts"]): string {
  const { searches, newPagesRead = 0, citations, citationsKept = 0 } = counts;
  if (searches === undefined) return "";
  if (newPagesRead === 0) return "It searched the web and found no page it could read.";
  // The model cited none of the pages, so no check ran.
  if (citations === 0) return `It searched the web and read ${pagesWord(newPagesRead)}, but cited none of them.`;
  if (citationsKept === 0) return `It searched the web and read ${pagesWord(newPagesRead)}, but its evidence check found none that supports this wording.`;
  return `It searched the web, read ${pagesWord(newPagesRead)}, and added the ${citationsKept} that its evidence check ${found(counts)}.`;
}

/** The hide reason only a wording with the AI mark offers, with the robot (J-02, M4f-5). */
export const AI_DRAFT_REASON: { icon: IconName; label: string } = { icon: "bot", label: "AI draft" };

/** The reasons the Hide menu lists for this wording: the report reasons, and "AI draft" when it carries the mark. */
export function hideReasonsFor(version: Pick<VersionRow, "ai">): HideReason[] {
  return version.ai ? [...REPORT_REASONS, "ai_draft"] : [...REPORT_REASONS];
}

/** The name and hover of the robot History shows after the first edit of a wording AI wrote, in place of a sentence. */
export const STARTED_FROM_AI = "This wording started as an AI draft.";
