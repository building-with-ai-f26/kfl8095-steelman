// What a person reads about their AI jobs (K-02, K-04, M4c-5;
// plans/ai-buildout.md §5): the job's name and steps on the progress card, how
// it ended, the button's face and its short-credits hint, a refused start, and
// a refund's note on the account page's usage list. The service sends words
// such as "stopped_by_person"; each is turned into a whole plain sentence here
// (AGENTS.md rule 13), so no prose is stored.

import type { JobView, TestJobAnswer } from "@steelman/shared";
import { WHY } from "../board/display.ts";

const NAMES: Record<string, string> = { test: "Test job" };
const STEPS: Record<string, Record<string, string>> = { test: { first: "First step", second: "Second step", third: "Third step" } };

/** What a queued job shows in place of its steps. */
export const WAITING = "The test job is waiting to start.";

/** What the card says when the service didn't take a Stop. */
export const STOP_FAILED = "Steelman couldn’t stop the test job. Try again.";

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** The job's name as a label: "Test job". A kind this page doesn't know yet is an "AI job". */
export function jobName(kind: string): string {
  return NAMES[kind] ?? "AI job";
}

/** The job's name inside a sentence: "the test job". */
function named(kind: string): string {
  return `the ${jobName(kind).toLowerCase()}`;
}

/** A step's words: "First step". */
export function stepWords(kind: string, step: string): string {
  return STEPS[kind]?.[step] ?? "Next step";
}

/** The card's name for a screen reader while the job runs: "The test job is on the second step." */
export function cardLabel(job: JobView): string {
  const name = named(job.kind);
  const opening = name.charAt(0).toUpperCase() + name.slice(1);
  if (job.state === "queued" || job.step === null) return `${opening} is waiting to start.`;
  return `${opening} is on the ${stepWords(job.kind, job.step).toLowerCase()}.`;
}

/** How a job ended, in one sentence. */
export function outcomeSentence(job: JobView): string {
  const name = named(job.kind);
  if (job.state === "done") return `${name.charAt(0).toUpperCase() + name.slice(1)} finished.`;
  if (job.state === "stopped" && job.endedReason === "stopped_by_person") return `You stopped ${name}, and your credit came back.`;
  if (job.state === "cancelled") return `AI was turned off, so ${name} didn’t run, and your credit came back.`;
  if (job.state === "stopped") return `Steelman stopped ${name}, and your credit came back.`;
  return `${name.charAt(0).toUpperCase() + name.slice(1)} failed, and your credit came back.`;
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
    case "daily_ceiling":
      return "Steelman has reached its AI limit for today. Try again tomorrow.";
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
};

/** A refund's note on the usage list: the reason word as a sentence. A note already written as a sentence stays. */
export function refundNote(note: string): string {
  if (Object.hasOwn(NOTES, note)) return NOTES[note]!;
  return /^[a-z0-9_]+$/.test(note) ? "The AI job ended early." : note;
}
