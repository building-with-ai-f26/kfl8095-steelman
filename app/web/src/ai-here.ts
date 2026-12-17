// Whether AI shows here at all (K-04, the builder's decision of Dec 17:
// "Yes, hide them"). The service says which AI actions it would accept a
// start of (PublicConfig.ai), and the page shows AI's controls and credits
// only where that is one, so nothing says AI before it can run
// (plans/ai-buildout.md §10). This is apart from the switches, which say what
// a steelman, a space, and a person chose: where AI isn't here, the switches
// aren't shown either.
//
// The app waits for the answer before it draws a page for someone signed in
// (App.tsx), and the answer never changes while the page is open, so AI's
// controls don't appear late and nothing on the page moves. An answer that
// can't be read, or takes too long, means no AI.
//
// Every place that says AI or credits is listed, with what hides it, in
// web/test/ai-places.test.ts. A new one fails that test until it is listed.

import { createContext, useContext, useEffect, useState } from "react";
import type { AiStarts } from "@steelman/shared";
import { askedConfig } from "./config.ts";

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

/** The service's answer, or null until it's here. Its first answer stands for as long as the page is open. */
export function useAskedAi(): AiHere | null {
  const [here, setHere] = useState<AiHere | null>(null);
  useEffect(() => {
    const settle = (answer: AiHere) => setHere((settled) => settled ?? answer);
    const tooLong = window.setTimeout(() => settle(NONE), LONGEST_WAIT_MS);
    void askedConfig().then(({ ai }) => settle(aiHereFrom(ai)));
    return () => window.clearTimeout(tooLong);
  }, []);
  return here;
}
