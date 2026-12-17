// What a call to OpenRouter that failed cost, and the line that tells the
// builder the key has failed (K-02, K-03, K-04; plans/decisions/008-payments.md).
// Both of OpenRouter's gateways use it (openrouter.ts, openrouter-drafts.ts).
//
// Cost. A call that OpenRouter turned away before any work, or that never
// reached it, cost nothing, so it counts as nothing toward the job, the
// person's 50 cents of unpaid jobs, and the day's ceiling. Any other failed
// call may have run, so the gateways count its worst case: a timeout, a
// dropped connection, a 5xx, and an error inside a 200. Someone who makes
// calls fail for free is still held to the hourly limits (jobs.ts).
//
// The key. A line is printed for each job that the key fails, and the alert on
// it emails the builder at most once a day (infra/modules/steelman). The line
// holds a fixed sentence, the job, and the status, and never the key or a word
// of OpenRouter's answer. What a person's own text can cause, a moderation flag
// or a guardrail, prints nothing.

/** The statuses OpenRouter answers before it does any work. A 408, like a 5xx, may come after some. */
const BILLED_NOTHING: readonly number[] = [400, 401, 402, 403, 404, 429];

/** Whether a call answered with this status cost nothing for certain. */
export const billedNothing = (status: number): boolean => BILLED_NOTHING.includes(status);

/** The codes of a connection that failed before anything was sent, whatever the system call. */
const NOT_CONNECTED: readonly string[] = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"];
/** The system calls that come before anything is sent. */
const BEFORE_SENDING: readonly string[] = ["connect", "getaddrinfo"];

function failedToConnect(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const { code, syscall, errors } = cause as { code?: unknown; syscall?: unknown; errors?: unknown };
  // Node tries each of a name's addresses and gives all their errors: each has to have failed to connect.
  if (Array.isArray(errors)) return errors.length > 0 && errors.every(failedToConnect);
  return (typeof code === "string" && NOT_CONNECTED.includes(code)) || (typeof syscall === "string" && BEFORE_SENDING.includes(syscall));
}

/** Whether fetch's error says that no connection was made, so nothing was sent. It reads only codes, since a message can hold the key. */
export function neverConnected(error: unknown): boolean {
  return typeof error === "object" && error !== null && failedToConnect((error as { cause?: unknown }).cause);
}

export interface KeyAlertLine {
  event: "ai_key_refused" | "ai_key_out_of_money";
  job: string;
  status: number;
}
export type KeyAlertLog = (line: KeyAlertLine) => void;

export const KEY_ALERT_MESSAGES: Record<KeyAlertLine["event"], string> = {
  ai_key_refused: "OpenRouter refused Steelman's key, so AI jobs are failing.",
  ai_key_out_of_money: "OpenRouter's key or account is out of money, so AI jobs are failing.",
};

/** Prints the line as one JSON line, whose `event` the alert matches. */
export const printKeyAlert: KeyAlertLog = (line) => console.log(JSON.stringify({ severity: "ERROR", message: KEY_ALERT_MESSAGES[line.event], ...line }));

/** What an answer says is wrong with the key, if anything. `json` is undefined when the body couldn't be read. */
export function keyTrouble(status: number, json: unknown): KeyAlertLine["event"] | null {
  if (status === 401) return "ai_key_refused";
  if (status === 402) return "ai_key_out_of_money";
  if (status !== 403) return null;
  const error = (json as { error?: { metadata?: unknown } } | null | undefined)?.error;
  const metadata = typeof error?.metadata === "object" && error.metadata !== null ? error.metadata : {};
  if ("limit_source" in metadata) return "ai_key_out_of_money";
  // A moderation flag gives its reasons and a guardrail its patterns: they refuse a person's text and not the key.
  if ("reasons" in metadata || "patterns" in metadata) return null;
  return "ai_key_refused";
}
