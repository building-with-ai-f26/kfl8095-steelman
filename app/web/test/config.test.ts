import { afterEach, expect, test, vi } from "vitest";

// What the page asks the service when it starts (web/src/config.ts). Analytics
// take the first answer, as before, so a failure keeps them off for the page.
// AI asks again (ai-here.ts), so a failure isn't kept for it.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("K-04, M-08: a failed first answer is kept as no analytics, and asking again reads the service again", async () => {
  const answers = [new Response("", { status: 503 }), Response.json({ analytics: null, ai: { checks: true, drafts: true } })];
  const fetched = vi.fn(async () => answers.shift()!);
  vi.stubGlobal("fetch", fetched);
  const { askedConfig, firstConfig, askConfigAgain } = await import("../src/config.ts");

  expect(await firstConfig()).toBeNull();
  expect(await askedConfig()).toEqual({ analytics: null });
  expect(fetched).toHaveBeenCalledTimes(1);
  expect(await askConfigAgain()).toEqual({ analytics: null, ai: { checks: true, drafts: true } });
  expect(fetched).toHaveBeenCalledTimes(2);
});
