// Whether AI shows here at all (K-04, the builder's decision of Dec 17:
// "Yes, hide them"). The service says which AI actions it would accept a
// start of (PublicConfig.ai), and the page shows AI's controls and credits
// only where that is one, so nothing says AI before it can run
// (plans/ai-buildout.md §10). This is apart from the switches, which say what
// a steelman, a space, and a person chose: where AI isn't here, the switches
// aren't shown either.
//
// The app waits for the answer before it draws a page for someone signed in
// (App.tsx), so where the answer comes at once, AI's controls are there from
// the first frame or never. An answer that can't be read is asked for again
// a few times, and again on Try again. After 5 seconds with no answer the page
// is drawn without AI, and an answer that comes later and says AI is on turns
// it on then: losing Check and the drafts without a word would be worse than
// controls that appear late. Nothing turns AI off once it shows.
//
// Every place that says AI or credits is listed, with what hides it, in
// app/test/ai-places.test.ts. A new one fails that test until it is listed.

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { AiStarts, PublicConfig } from "@steelman/shared";
import { askConfigAgain, firstConfig } from "./config.ts";

/** What can be started here, and whether that is anything. */
export interface AiHere extends AiStarts {
  any: boolean;
}

const NONE: AiHere = { checks: false, drafts: false, any: false };

/** The service's answer, read strictly: whatever isn't plainly on is off. */
export function aiHereFrom(ai: Partial<AiStarts> | undefined): AiHere {
  const checks = ai?.checks === true;
  const drafts = ai?.drafts === true;
  return checks || drafts ? { checks, drafts, any: true } : NONE;
}

const AiHereContext = createContext<AiHere>(NONE);
export const AiHereProvider = AiHereContext.Provider;

/** What AI can be started here. Nothing outside the app's own provider, so a control that forgets to ask stays hidden in a test too. */
export const useAiHere = (): AiHere => useContext(AiHereContext);

/** How long a page waits for the answer before it is drawn without AI. */
const LONGEST_WAIT_MS = 5_000;

/** The waits before each new try when an answer can't be read: four more tries, over about 15 seconds. */
export const ASK_AGAIN_MS = [1_000, 2_000, 4_000, 8_000] as const;

/**
 * Which answer stands: the first, unless a later one turns AI on. Nothing turns AI off once it shows, so a page where
 * AI is off never shows it and then hides it, and a page whose answer came late still gets Check and the drafts.
 */
export function settled(now: AiHere | null, answer: AiHere): AiHere {
  return now === null || (!now.any && answer.any) ? answer : now;
}

type Schedule = (run: () => void, ms: number) => () => void;

/**
 * Asks with `read` until an answer can be read, waiting ASK_AGAIN_MS between tries, and tells `settle` what it says;
 * after the last failed try, no AI. `read` is told which try it is. Answers a way to stop asking.
 */
export function askUntilAnswered(read: (attempt: number) => Promise<PublicConfig | null>, settle: (here: AiHere) => void, schedule: Schedule): () => void {
  let stopped = false;
  let cancel = () => {};
  const ask = (attempt: number) =>
    void read(attempt).then((answer) => {
      if (stopped) return;
      if (answer) return settle(aiHereFrom(answer.ai));
      const wait = ASK_AGAIN_MS[attempt];
      if (wait === undefined) return settle(NONE);
      cancel = schedule(() => ask(attempt + 1), wait);
    });
  ask(0);
  return () => {
    stopped = true;
    cancel();
  };
}

const windowTimers: Schedule = (run, ms) => {
  const timer = window.setTimeout(run, ms);
  return () => window.clearTimeout(timer);
};

/**
 * The service's answer, or null until it's here or until 5 seconds have gone by, and a way to ask again (Try again).
 * The page's first try shares analytics' request; every later try reads the service anew.
 */
export function useAskedAi(): { ai: AiHere | null; askAgain(): void } {
  const [here, setHere] = useState<AiHere | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const settle = (answer: AiHere) => setHere((now) => settled(now, answer));
    const tooLong = windowTimers(() => settle(NONE), LONGEST_WAIT_MS);
    const stop = askUntilAnswered((attempt) => (round === 0 && attempt === 0 ? firstConfig() : askConfigAgain()), settle, windowTimers);
    return () => {
      tooLong();
      stop();
    };
  }, [round]);
  const askAgain = useCallback(() => setRound((now) => now + 1), []);
  return { ai: here, askAgain };
}
