// What the service says the page should know when it starts (GET
// /api/config), asked for once a page load and shared by those who need it:
// analytics (analytics.ts) and AI's controls (ai-here.ts).

import type { PublicConfig } from "@steelman/shared";
import { readConfig } from "./api.ts";

let config: Promise<PublicConfig> | null = null;

export const askedConfig = (): Promise<PublicConfig> => (config ??= readConfig());
