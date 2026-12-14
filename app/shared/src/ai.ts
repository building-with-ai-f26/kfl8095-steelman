// Whether AI is on (K-04, M4b-1; plans/ai-buildout.md §4, "Credits, step by
// step" step 1, and §5, "Turning it off"). Three switches decide it: the
// steelman's, its space's, and the reader's own. AI is on only when all three
// are on, and a steelman outside a space has no space switch to pass. A space
// also says which AI features it allows.
//
// When AI is off, the answer names one switch that turned it off: the
// space's first, since nobody on the steelman can turn it back on; then the
// steelman's; then the reader's own. Every AI action asks this rule, through
// the service's aiOn (server/src/ai-switches.ts), and nothing else.

/** The AI features a space allows or doesn't. The duplicate check (K-05) gets its own when it is built. */
export type AiFeature = "checks" | "drafts";

/** A space's AI switch and the features it allows. */
export interface SpaceAi {
  on: boolean;
  checks: boolean;
  drafts: boolean;
}

/** The three switches for one steelman and one reader. */
export interface AiSwitches {
  /** The steelman's own switch. */
  steelman: boolean;
  /** Its space's switches, or null for a steelman outside a space. */
  space: SpaceAi | null;
  /** The reader's own switch, or null for a reader who is signed out and so has none. */
  reader: boolean | null;
}

/** Which switch turned AI off. */
export type AiOffBy = "space" | "steelman" | "reader";

export type AiAnswer = { on: true } | { on: false; offBy: AiOffBy };

/** Whether AI is on for this steelman and reader, and for one feature when it is named; when it is off, which switch turned it off. */
export function aiFor(switches: AiSwitches, feature?: AiFeature): AiAnswer {
  const { space } = switches;
  if (space && (!space.on || (feature !== undefined && !space[feature]))) return { on: false, offBy: "space" };
  if (!switches.steelman) return { on: false, offBy: "steelman" };
  if (switches.reader === false) return { on: false, offBy: "reader" };
  return { on: true };
}

/**
 * What a board's snapshot and its change poll say about AI (Standing.ai): the steelman's own switch, for its Owner's
 * row, and whether AI and each feature are on for this reader. Undefined while the steelman's own switch is what keeps
 * AI off, which is every steelman's default, so an ordinary answer keeps its shape.
 */
export interface BoardAi {
  steelman: boolean;
  on: boolean;
  offBy?: AiOffBy;
  checks: boolean;
  drafts: boolean;
}

export function boardAiOf(switches: AiSwitches): BoardAi | undefined {
  const answer = aiFor(switches);
  if (!answer.on && answer.offBy === "steelman") return undefined;
  return {
    steelman: switches.steelman,
    ...answer,
    checks: aiFor(switches, "checks").on,
    drafts: aiFor(switches, "drafts").on,
  };
}
