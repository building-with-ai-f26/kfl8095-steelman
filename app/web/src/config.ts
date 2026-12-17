// What the service says the page should know when it starts (GET
// /api/config). The first answer is asked for once a page load and shared.
// Analytics take it as it is, and a failure keeps them off for the page
// (analytics.ts), since starting them later would bring the notice and the
// replay in partway through a visit. AI asks again when it fails (ai-here.ts).

import type { PublicConfig } from "@steelman/shared";
import { readConfig } from "./api.ts";

let first: Promise<PublicConfig | null> | null = null;

/** The page's first answer, or null when it couldn't be read. */
export const firstConfig = (): Promise<PublicConfig | null> => (first ??= readConfig());

/** The first answer, with no analytics when it couldn't be read. */
export const askedConfig = async (): Promise<PublicConfig> => (await firstConfig()) ?? { analytics: null };

/** A new answer, read from the service now. */
export const askConfigAgain = (): Promise<PublicConfig | null> => readConfig();
