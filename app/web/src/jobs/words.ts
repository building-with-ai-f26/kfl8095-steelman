// What a person reads about their AI jobs (K-02, K-04, M4c-5;
// plans/ai-buildout.md §5): the job's name and steps on the progress card, how
// it ended, the button's face and its short-credits hint, a refused start, and
// a refund's note on the account page's usage list. The service sends words
// such as "stopped_by_person"; each is turned into a whole plain sentence here
// (AGENTS.md rule 13), so no prose is stored.

import { JOB_STEPS } from "@steelman/shared";
import type { JobView, TestJobAnswer } from "@steelman/shared";
import { WHY } from "../board/display.ts";
import { noVerdictSentence } from "../ending-words.ts";

const NAMES: Record<string, string> = { test: "Test job", check: "Evidence check", wording_draft: "AI wording", argument_draft: "AI argument", wording_sketch: "AI wording", argument_sketch: "AI argument" };
const STEPS: Record<string, Record<string, string>> = {
  test: { first: "First step", second: "Second step", third: "Third step" },
  // The evidence check (M4e-8): its steps are things it does, so the card says "is reading the sources".
  check: { read: "Reading the sources", judge: "Checking each source", save: "Saving the result" },
  // A row's wording draft, with research since M4f-8 (the M4f backlog's steps of December 15); the AI mark's hover says what it read.
  wording_draft: {
    read: "Reading the wordings in this row",
    search: "Searching the web for sources on this idea",
    open: "Reading the sources and what it found",
    write: "Writing a clearer wording",
    check: "Checking each new source against the wording",
  },
  // A side's argument draft (M4g-1), with the M4g backlog's steps.
  argument_draft: {
    search: "Searching the web for a reason none of these arguments makes",
    open: "Reading what it found",
    write: "Writing the argument",
    check: "Checking each source against the wording",
  },
  // A draft without sources (M4g-7, M4g-8): one step.
  wording_sketch: { write: "Writing" },
  argument_sketch: { write: "Writing" },
};

/** What a queued job shows in place of its steps. */
export const WAITING = "The test job is waiting to start.";

/** What the card says when the service didn't take a Stop. */
export const STOP_FAILED = "Steelman couldn’t stop the test job. Try again.";

/** The reason of a job that deleting its steelman ended, queued or running (I-08; runner/jobs.ts cancelJobsOfDeletedBoard). */
const DELETED = "steelman_deleted";

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** The job's name as a label: "Test job". A kind this page doesn't know yet is an "AI job". */
export function jobName(kind: string): string {
  return NAMES[kind] ?? "AI job";
}

/** The job's name inside a sentence: "the test job", and "the AI wording", whose "AI" stays in capitals. */
export function jobNamed(kind: string): string {
  const name = jobName(kind);
  return `the ${name.startsWith("AI ") ? name : name.toLowerCase()}`;
}

/** A step's words: "First step". */
export function stepWords(kind: string, step: string): string {
  return STEPS[kind]?.[step] ?? "Next step";
}

/** The keys of a job's steps, in order. A draft that found no source and is written without one reads and checks no page after its search. */
export function stepsOfJob(job: JobView): readonly string[] {
  const steps: readonly string[] = Object.hasOwn(JOB_STEPS, job.kind) ? JOB_STEPS[job.kind as keyof typeof JOB_STEPS] : [];
  return job.withoutSources ? steps.filter((step) => step !== "open" && step !== "check") : steps;
}

const opening = (kind: string) => {
  const name = jobNamed(kind);
  return name.charAt(0).toUpperCase() + name.slice(1);
};

/** What a queued job shows in place of its steps: "The evidence check is waiting to start." */
export function waitingSentence(kind: string): string {
  return `${opening(kind)} is waiting to start.`;
}

/** What the card says when the service didn't take a Stop. */
export function stopFailedSentence(kind: string): string {
  return `Steelman couldn’t stop ${jobNamed(kind)}. Try again.`;
}

/** The card's name for a screen reader while the job runs: "The test job is on the second step.", "The evidence check is reading the sources." */
export function cardLabel(job: JobView): string {
  if (job.state === "queued" || job.step === null) return waitingSentence(job.kind);
  // A draft without sources has one step, so the card says what is happening to the draft.
  if (job.kind === "wording_sketch" || job.kind === "argument_sketch") return `${opening(job.kind)} is being written.`;
  const step = stepWords(job.kind, job.step).toLowerCase();
  // The check's and the drafts' steps say what they are doing, so the card says "is reading the sources".
  return job.kind === "check" || job.kind === "wording_draft" || job.kind === "argument_draft" ? `${opening(job.kind)} is ${step}.` : `${opening(job.kind)} is on the ${step}.`;
}

/** How a check that failed ended (M4e-8): its own reasons, or AI couldn't check it. */
const CHECK_FAILED: Record<string, string> = {
  wording_gone: "The wording was deleted, so the check wasn’t saved, and your credit came back.",
  // Asked again while it ran (server/src/runner/check.ts whyStop).
  ai_turned_off: "AI was turned off while the check ran, so it wasn’t saved, and your credit came back.",
  wording_hidden: "The wording was hidden while the check ran, so it wasn’t saved, and your credit came back.",
  no_longer_allowed: "You can no longer ask for checks on this steelman, so the check wasn’t saved, and your credit came back.",
};

/** A draft with Search on that found no source, so AI added one without (K-04, Dec 21): `one` is what it looked to support. */
function withoutSourcesOutcome(job: JobView, one: string, added: string): string {
  const paid = job.paid ?? job.price;
  const cost = `It cost ${credits(paid)}${paid < job.price ? `, and ${job.price - paid} came back` : ""}.`;
  return job.endedReason === "nothing_found" ? `AI found no page it could read, so it added ${added} without sources. ${cost}` : `AI found no source that supports ${one}, so it added one without sources. ${cost}`;
}

/** How a row's wording draft ended (M4f-4), with the price it was started with: every ending but done gives it back. */
function draftOutcome(job: JobView): string {
  const back = `your ${credits(job.price)} came back`;
  const notPosted = (why: string) => `${why}, so AI’s wording wasn’t posted, and ${back}.`;
  if (job.state === "done") return job.withoutSources ? withoutSourcesOutcome(job, "a clearer wording", "a wording") : "AI added a wording at the end of the row.";
  if (job.endedReason === DELETED) return notPosted("The steelman was deleted");
  // A switch cancels only a queued draft (runner/jobs.ts cancelQueuedJobs): ai_off_reader is the asker's own switch.
  if (job.state === "cancelled") return job.endedReason === "ai_off_reader" ? `You turned your AI off before the draft started, and ${back}.` : `AI was turned off before the draft started, and ${back}.`;
  // Only a person's Stop stops a job the card shows: Delete account's stop (account_deleted) never shows.
  if (job.state === "stopped") return `You stopped the AI draft, and ${back}.`;
  switch (job.endedReason) {
    case "no_citation":
      return `AI found no source that supports a clearer wording, so it posted none, and ${back}.`;
    case "draft_same":
      return `AI’s wording matched one already in the row, so it wasn’t posted, and ${back}.`;
    case "argument_gone":
      return notPosted("The argument was deleted");
    case "no_longer_allowed":
      return notPosted("You can no longer add to this steelman");
    case "ai_turned_off":
      return notPosted("AI was turned off here");
    case "ran_too_long":
      return `AI took too long to write a wording, and ${back}.`;
    case "queued_too_long":
      return `The AI draft waited too long to start, and ${back}.`;
    case "queue":
      return `Steelman couldn’t start the AI draft, and ${back}.`;
    default:
      // draft_unusable, a refusal, a failed or over-cap call, or an error.
      return `AI couldn’t write a wording, and ${back}.`;
  }
}

/** How a side's argument draft ended (M4g-5), with the price it was started with: every ending but done gives it back. */
function argumentOutcome(job: JobView): string {
  const back = `your ${credits(job.price)} came back`;
  const notPosted = (why: string) => `${why}, so AI’s argument wasn’t posted, and ${back}.`;
  if (job.state === "done") return job.withoutSources ? withoutSourcesOutcome(job, "a new argument", "an argument") : "AI added an argument at the bottom of the side.";
  if (job.endedReason === DELETED) return notPosted("The steelman was deleted");
  if (job.state === "cancelled") return job.endedReason === "ai_off_reader" ? `You turned your AI off before the draft started, and ${back}.` : `AI was turned off before the draft started, and ${back}.`;
  if (job.state === "stopped") return `You stopped the AI draft, and ${back}.`;
  switch (job.endedReason) {
    case "nothing_found":
      return `AI’s search found no page it could read, so it wrote no argument, and ${back}.`;
    case "no_citation":
      return `AI found no source that supports a new argument, so it wrote none, and ${back}.`;
    case "not_new":
      return `AI’s argument repeats one already on this side, so it wasn’t posted, and ${back}.`;
    case "option_gone":
      return notPosted("The option was deleted");
    case "no_longer_allowed":
      return notPosted("You can no longer add to this steelman");
    case "ai_turned_off":
      return notPosted("AI was turned off here");
    case "ran_too_long":
      return `AI took too long to write an argument, and ${back}.`;
    case "queued_too_long":
      return `The AI draft waited too long to start, and ${back}.`;
    case "queue":
      return `Steelman couldn’t start the AI draft, and ${back}.`;
    default:
      return `AI couldn’t write an argument, and ${back}.`;
  }
}

/** How a job ended, in one sentence. */
export function outcomeSentence(job: JobView): string {
  if (job.kind === "wording_draft" || job.kind === "wording_sketch") return draftOutcome(job);
  if (job.kind === "argument_draft" || job.kind === "argument_sketch") return argumentOutcome(job);
  const name = jobNamed(job.kind);
  if (job.endedReason === DELETED) return job.kind === "check" ? "The steelman was deleted, so the check wasn’t saved, and your credit came back." : `The steelman was deleted, so ${name} stopped, and your credit came back.`;
  if (job.kind === "check" && job.state === "failed" && job.endedReason === "read_nothing") return noVerdictSentence(job.why, "your credit came back");
  if (job.kind === "check" && job.state === "failed") return (job.endedReason !== null && Object.hasOwn(CHECK_FAILED, job.endedReason) ? CHECK_FAILED[job.endedReason] : undefined) ?? "AI couldn’t check this wording, and your credit came back.";
  if (job.state === "done") return `${name.charAt(0).toUpperCase() + name.slice(1)} finished.`;
  if (job.state === "stopped" && job.endedReason === "stopped_by_person") return `You stopped ${name}, and your credit came back.`;
  if (job.state === "cancelled") return `AI was turned off, so ${name} didn’t run, and your credit came back.`;
  if (job.state === "stopped") return `Steelman stopped ${name}, and your credit came back.`;
  return `${name.charAt(0).toUpperCase() + name.slice(1)} failed, and your credit came back.`;
}

/**
 * On a phone, two or more ended jobs' notes collapse into one card (K-02, M-15), as Android groups notifications
 * ("2 new messages") and Google Drive groups uploads ("2 uploads complete"): its heading counts them, "2 AI notes".
 * It names what's counted, not how they ended, since one may have finished and another failed.
 */
export function notesHeading(count: number): string {
  return `${count} AI notes`;
}

/** The collapsed card's chevron, closed: "Show the 2 notes". */
export function showNotesLabel(count: number): string {
  return `Show the ${count} notes`;
}

/** The collapsed card's chevron, open: "Hide the 2 notes". */
export function hideNotesLabel(count: number): string {
  return `Hide the ${count} notes`;
}

/** The collapsed card's X, which closes every note on it: "Close both notes" for two, "Close all 3 notes" for more. */
export function closeAllNotesLabel(count: number): string {
  return count === 2 ? "Close both notes" : `Close all ${count} notes`;
}

/** Said when a start is refused because the price moved since its button was drawn (M4j-5). Nothing was spent. */
export function priceChangedSentence(price: number): string {
  return `The price is now ${price} ${price === 1 ? "credit" : "credits"}, so Steelman spent nothing.`;
}

/** The button's face, which always shows the price: "Start · 1 credit". */
export function startFace(price: number): string {
  return `Start · ${credits(price)}`;
}

/** Where a person can buy more credits, said only where buying is on (M4d-7). */
const BUY_MORE = " You can buy more in your account.";

/** What a button's hint says when the credits can't cover it (plans/ai-buildout.md §5), and where to buy more when `canBuy`. */
export function shortSentence(price: number, balance: number, canBuy = false): string {
  return (balance > 0 ? `This costs ${credits(price)}, and you have ${balance}.` : "You’re out of AI credits.") + (canBuy ? BUY_MORE : "");
}

const OFF_BY = { steelman: "AI is off for this steelman.", space: "AI is off for this space.", reader: "AI is off for you." } as const;

/** Why a start was refused, in one sentence, where the person pressed. */
export function refusalSentence(answer: Exclude<TestJobAnswer, { status: "started" }> | "unreachable", canBuy = false): string {
  if (answer === "unreachable") return "Steelman couldn’t be reached. Try again.";
  if (answer.status === "queue_refused") return "Steelman couldn’t start the test job, and your credit came back.";
  switch (answer.reason) {
    case "ai_off":
      return OFF_BY[answer.offBy];
    case "short":
      return shortSentence(answer.price, answer.balance, canBuy);
    case "hourly_limit":
      return `You’ve started ${answer.limit} AI jobs in the last hour. Try again later.`;
    case "running_limit":
      return `You can have ${answer.limit} AI jobs running at once. Try again when one finishes.`;
    case "daily_ceiling":
      return "Steelman has reached its AI limit for today. Try again tomorrow.";
    case "unpaid_limit":
      return "Too many of your AI jobs stopped or failed today. Try again tomorrow.";
    case "not_allowed":
      return WHY.vote.why;
    case "board_closed":
      return WHY.closed.why;
    case "signed_out":
      return "You’re signed out. Sign in to try again.";
    default:
      return "You can’t start a job on this steelman.";
  }
}

const NOTES: Record<string, string> = {
  // A draft with Search on that was written without sources, whose spend came back and a smaller one was made (Dec 21).
  without_sources: "AI found no source, so it wrote a draft without sources, which costs less.",
  stopped_by_person: "You stopped the AI job.",
  queue: "Steelman couldn’t start the AI job.",
  ai_off_steelman: "AI was turned off for this steelman before the job started.",
  ai_off_space: "AI was turned off for this space before the job started.",
  ai_off_reader: "You turned off your AI before the job started.",
  failed: "The AI job failed.",
  refused: "The AI job failed.",
  over_cap: "The AI job failed.",
  error: "The AI job failed.",
  ran_too_long: "The AI job ran too long.",
  queued_too_long: "The AI job waited too long to start.",
  account_deleted: "The account was deleted.",
  steelman_deleted: "The steelman was deleted, so the AI job stopped.",
  // The evidence check's own reasons (M4e-8).
  read_nothing: noVerdictSentence(undefined, "the check cost nothing"),
  wording_gone: "The wording was deleted, so the check wasn’t saved.",
  ai_turned_off: "AI was turned off while the check ran, so it wasn’t saved.",
  wording_hidden: "The wording was hidden while the check ran, so it wasn’t saved.",
  no_longer_allowed: "You can no longer ask for checks on this steelman, so the check wasn’t saved.",
  // A row's wording draft's own reasons (M4f-4), which no other kind ends with.
  draft_unusable: "AI couldn’t write a wording.",
  draft_same: "AI’s wording matched one already in the row, so it wasn’t posted.",
  argument_gone: "The argument was deleted, so AI’s wording wasn’t posted.",
};

/** Why a row's wording draft gave its credits back (M4f-4), where the reason word alone would say it of a check. */
const DRAFT_NOTES: Record<string, string> = {
  stopped_by_person: "You stopped the AI draft.",
  draft_unusable: "AI couldn’t write a wording.",
  refused: "AI couldn’t write a wording.",
  failed: "AI couldn’t write a wording.",
  over_cap: "AI couldn’t write a wording.",
  error: "AI couldn’t write a wording.",
  no_citation: "AI found no source that supports a clearer wording, so it posted none.",
  no_longer_allowed: "You could no longer add to this steelman, so AI’s wording wasn’t posted.",
  ai_turned_off: "AI was turned off, so AI’s wording wasn’t posted.",
};

/**
 * Why a side's draft gave its credits back, with or without sources (M4g-8, M4j-8), where the reason word alone would
 * say it of a check.
 */
const SIDE_NOTES: Record<string, string> = {
  stopped_by_person: "You stopped the AI draft.",
  draft_unusable: "AI couldn’t write an argument.",
  refused: "AI couldn’t write an argument.",
  failed: "AI couldn’t write an argument.",
  over_cap: "AI couldn’t write an argument.",
  error: "AI couldn’t write an argument.",
  no_citation: "AI found no source that supports a new argument, so it wrote none.",
  not_new: "AI’s argument matched one already on this side, so it wasn’t posted.",
  option_gone: "The option was deleted, so AI’s argument wasn’t posted.",
  no_longer_allowed: "You could no longer add to this steelman, so AI’s argument wasn’t posted.",
  ai_turned_off: "AI was turned off, so AI’s argument wasn’t posted.",
};

/**
 * A refund's note on the usage list: the reason word as a sentence, said of the job's kind when the row names it. A
 * note already written as a sentence stays.
 */
export function refundNote(note: string, kind?: string): string {
  // A wording draft without sources ends for the same reasons as the researched one (M4g-8).
  if ((kind === "wording_draft" || kind === "wording_sketch") && Object.hasOwn(DRAFT_NOTES, note)) return DRAFT_NOTES[note]!;
  if ((kind === "argument_draft" || kind === "argument_sketch") && Object.hasOwn(SIDE_NOTES, note)) return SIDE_NOTES[note]!;
  if (Object.hasOwn(NOTES, note)) return NOTES[note]!;
  return /^[a-z0-9_]+$/.test(note) ? "The AI job ended early." : note;
}
