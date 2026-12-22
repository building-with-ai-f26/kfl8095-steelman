import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Terms } from "../src/Terms.tsx";

// What the terms say an AI action costs (M-11, K-04). Since December 21 a
// draft with Search on that finds no source is written without one and costs
// less than its button showed, so the terms promise the most a person pays.

const text = renderToString(<Terms />).replace(/<!-- -->/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

test("M-11, K-04: the terms say that a person never pays more than the price an AI button shows, and keep their date", () => {
  expect(text).toContain("Each AI button shows its price in credits before you start, and you never pay more than the price it shows.");
  expect(text).not.toContain("you pay the price it shows");
  expect(text).toContain("Updated December 21, 2026");
});
