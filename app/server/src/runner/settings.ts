// The startup checks for AI's settings (M4c-4, K-02; plans/ai-buildout.md
// §4, "How it runs on what we have"). The runner's start (runner-main.ts) and
// the service's (main.ts) both use these. Each is a pure function over the
// settings, and each refusal is one plain sentence that names the setting and
// never holds a key's value, because the sentence goes to the deploy's logs.
//
// What an unset setting means:
//
//   APP_ENVIRONMENT  local when the process isn't deployed. A deployed
//                    service without AI's queue settings starts without it,
//                    with AI off. A deployed runner, and a deployed service
//                    with the queue settings, must have it. Terraform sets it
//                    on both.
//   AI_GATEWAY       fake when the environment is local. Anywhere else it
//                    must be set (Terraform sets it on the runner).
//   OPENROUTER_API_KEY  needed only when AI_GATEWAY is openrouter.
//   AI_QUEUE, AI_RUNNER_URL, AI_TASKS_ACCOUNT  all unset means AI's queue
//                    isn't set up, and the service starts as it does today.
//   AI_FETCHER_URL   the fetcher's address, for the runner (M4e-5). A
//                    deployed runner must have it (Terraform sets it).
//                    Locally, unset means the dev fetcher on this machine.
//
// The existing keys (Resend's, Google's) keep their own checks in main.ts.
// Refusing their placeholder could stop a service that starts today, so that
// waits for the builder (record 010, "Open questions").

export type Environment = "local" | "staging" | "production";
export type GatewayName = "fake" | "openrouter";

/**
 * The most database connections one copy of the runner holds. A run asks for one at a time and holds none while a model
 * or a page answers, so the 4 jobs a copy runs at once share 2 with only short waits.
 */
export const RUNNER_CONNECTIONS = 2;

/** A setting that passed, with what it means, or the sentence that refuses it. */
export type Checked<T> = { ok: true; value: T } | { ok: false; sentence: string };

const ENVIRONMENTS: readonly string[] = ["local", "staging", "production"] satisfies Environment[];

/** What Terraform writes into a secret before the builder fills it in. */
export const PLACEHOLDER = "not-set-yet";

/**
 * OpenRouter's keys start with sk-or- (today sk-or-v1- and 64 hexadecimal digits). This asks only for the prefix and
 * at least 20 more characters that can go in a request header, as M4a's slice script asks (scripts/ai-slice.ts), so a
 * change in the part after the prefix doesn't stop the runner.
 */
const OPENROUTER_KEY = /^sk-or-[\x21-\x7e]{20,}$/;

/** A setting with spaces trimmed, or undefined when it is missing or empty. */
function given(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Reads APP_ENVIRONMENT. `deployed` says whether the process runs in the container; `needed` says whether this
 * process must name its environment when deployed; `who` names the process in the sentence.
 */
export function readEnvironment(raw: string | undefined, { deployed, needed, who }: { deployed: boolean; needed: boolean; who: "runner" | "service" }): Checked<Environment | undefined> {
  if (raw !== undefined && raw !== "") {
    if (ENVIRONMENTS.includes(raw)) return { ok: true, value: raw as Environment };
    return { ok: false, sentence: "APP_ENVIRONMENT must be local, staging, or production, so this doesn't start." };
  }
  if (!deployed) return { ok: true, value: "local" };
  if (!needed) return { ok: true, value: undefined };
  const what = who === "runner" ? "a deployed runner" : "a deployed service with AI's queue settings";
  return { ok: false, sentence: `APP_ENVIRONMENT isn't set, and ${what} needs it to say whether it runs in staging or production, so the ${who} doesn't start.` };
}

/**
 * Reads AI_GATEWAY and, for openrouter, OPENROUTER_API_KEY, for the runner. `checkModel` is the evidence check's model
 * (runner/check-model.ts), which record 007 names. While it is empty, a key that passes every check still stops the
 * start, with its own sentence, because the OpenRouter gateway has no model to ask (M4e-4).
 * `checkPriceIsEstimate` says whether the check's measured cost on the price list is still an estimate (prices.ts).
 * While it is, the start stops too, with a second sentence, so no real check runs on a guessed price (M4e-5).
 */
export function readGateway(
  settings: { AI_GATEWAY?: string | undefined; OPENROUTER_API_KEY?: string | undefined },
  environment: Environment,
  checkModel = "",
  checkPriceIsEstimate = false,
): Checked<GatewayName> {
  const name = given(settings.AI_GATEWAY) ?? (environment === "local" ? "fake" : undefined);
  if (name === "fake") {
    if (environment === "production") return { ok: false, sentence: "AI_GATEWAY is fake in production, where people would pay for answers no model wrote, so the runner doesn't start." };
    return { ok: true, value: "fake" };
  }
  if (name !== "openrouter") return { ok: false, sentence: "AI_GATEWAY must be fake or openrouter, so the runner doesn't start." };
  const key = given(settings.OPENROUTER_API_KEY);
  if (key === undefined) return { ok: false, sentence: "OPENROUTER_API_KEY isn't set, and AI_GATEWAY is openrouter, so the runner doesn't start." };
  if (key === PLACEHOLDER) return { ok: false, sentence: "OPENROUTER_API_KEY still holds the placeholder that Terraform writes, so the runner doesn't start." };
  if (!OPENROUTER_KEY.test(key)) return { ok: false, sentence: "OPENROUTER_API_KEY doesn't look like an OpenRouter key, which starts with sk-or-, so the runner doesn't start." };
  if (checkModel === "") return { ok: false, sentence: "The evidence check has no model yet, so the runner doesn't start with AI_GATEWAY set to openrouter." };
  if (checkPriceIsEstimate) return { ok: false, sentence: "The evidence check's price still rests on an estimate, so the runner doesn't start with AI_GATEWAY set to openrouter." };
  return { ok: true, value: "openrouter" };
}

/** Where the service adds a job: the queue's full path, the runner's address, and the account Cloud Tasks signs as. */
export interface QueueSettings {
  queue: string;
  runnerUrl: string;
  tasksAccount: string;
}

const QUEUE_NAMES = ["AI_QUEUE", "AI_RUNNER_URL", "AI_TASKS_ACCOUNT"] as const;

/** Reads AI's three queue settings for the service: all three, or none, which means AI isn't set up. */
export function readQueueSettings(settings: Partial<Record<(typeof QUEUE_NAMES)[number], string | undefined>>): Checked<QueueSettings | undefined> {
  const set = QUEUE_NAMES.filter((name) => given(settings[name]) !== undefined);
  if (set.length === 0) return { ok: true, value: undefined };
  if (set.length < QUEUE_NAMES.length) {
    const names = set.length === 1 ? `${set[0]} is` : `${set.join(" and ")} are`;
    return { ok: false, sentence: `AI_QUEUE, AI_RUNNER_URL, and AI_TASKS_ACCOUNT must all be set or all be unset, but only ${names} set, so the service doesn't start.` };
  }
  return { ok: true, value: { queue: given(settings.AI_QUEUE)!, runnerUrl: given(settings.AI_RUNNER_URL)!, tasksAccount: given(settings.AI_TASKS_ACCOUNT)! } };
}

/** Reads AI_FETCHER_URL for the runner: the fetcher's bare address with any trailing slash dropped, or undefined locally when it is unset. */
export function readFetcherUrl(raw: string | undefined, { deployed }: { deployed: boolean }): Checked<string | undefined> {
  const url = given(raw);
  if (url === undefined) {
    if (!deployed) return { ok: true, value: undefined };
    return { ok: false, sentence: "AI_FETCHER_URL isn't set, and a deployed runner needs it to reach the fetcher that reads sources, so the runner doesn't start." };
  }
  if (!/^https?:\/\/[^\s/]+\/*$/i.test(url)) return { ok: false, sentence: "AI_FETCHER_URL must be the fetcher's bare web address with no path, so the runner doesn't start." };
  return { ok: true, value: url.replace(/\/+$/, "") };
}
