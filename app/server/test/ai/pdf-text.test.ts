// Turning a PDF into text (M4a-2, K-02). pdf.js runs in a child process with
// no environment, a memory cap, and a kill at a time limit, so a hostile PDF
// can't reach the key or hang the run. The stand-in children are tiny files
// in fixtures/pdf-children.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { pdfToText } from "../../../scripts/ai-pdf.ts";
import { fetchSource } from "../../src/ai/fetch-source.ts";
import { readSource } from "../../src/ai/reading.ts";
import { fakeNetwork, steppingClock } from "./fake-network.ts";

const child = (name: string) => fileURLToPath(new URL(`./fixtures/pdf-children/${name}.mjs`, import.meta.url));
const report = readFileSync(new URL("./fixtures/pages/report.pdf", import.meta.url));
const keyBefore = process.env.OPENROUTER_API_KEY;

afterEach(() => {
  if (keyBefore === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = keyBefore;
});

describe("the PDF child", () => {
  test("M4a-2, K-02: a saved PDF gives its sentences through the child", async () => {
    const text = await pdfToText(report);
    expect(text).toContain("The town library opened on Sundays for the first time in the spring trial.");
  }, 30_000);

  test("M4a-2, K-02: a PDF served as a source is read through the child, and a short one counts as having no text layer", async () => {
    const net = fakeNetwork({ "library.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "application/pdf" }, chunks: [new Uint8Array(report)] }));
    const result = await readSource(await fetchSource("https://library.example/report.pdf", net, steppingClock()), { pdfToText: (bytes) => pdfToText(bytes) });
    expect(result).toMatchObject({ read: false, reason: "no_text_layer" });
    expect(result.text).toContain("Visits on Sunday afternoons averaged two hundred people");
  }, 30_000);

  test("M4a-2, K-02: a child that never exits is killed at the time limit and gives a timeout", async () => {
    const started = performance.now();
    await expect(pdfToText(report, { child: child("hang"), timeLimitMs: 200 })).rejects.toMatchObject({ reason: "timeout" });
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 10_000);

  test("M4a-2, K-02: a child that fails gives a kind this reader can't open", async () => {
    await expect(pdfToText(report, { child: child("crash") })).rejects.toMatchObject({ reason: "unsupported_kind" });
  }, 10_000);

  test("M4a-2, K-02: the child can't see the key, even when the parent holds one", async () => {
    process.env.OPENROUTER_API_KEY = "dummy-value-for-this-test";
    expect(await pdfToText(report, { child: child("env") })).toBe("absent");
  }, 10_000);
});
