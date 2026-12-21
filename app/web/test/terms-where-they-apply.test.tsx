import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Terms } from "../src/Terms.tsx";

// Where the terms' sections on AI and credits apply (M-11, K-04; the
// wording the builder approved on December 21, when AI was prepared for
// production). AI runs there and nothing is sold there, so the AI section no
// longer says "yet", and the credits section limits only its parts about
// buying and refunds. The free credits and a failed job's credits hold
// everywhere.

const text = renderToString(<Terms />).replace(/<!-- -->/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

test("M-11, K-04: the AI section and the credits section each say where they apply, in the approved words", () => {
  expect(text).toContain("This section applies only where Steelman offers AI. The owner of a steelman or a space can turn AI off there, and you can turn it off for yourself in Your account .");
  expect(text).toContain("The parts about buying and refunds apply only where Steelman sells credits.");
  expect(text).not.toContain("everywhere yet");
  expect(text).not.toContain("This section applies only where Steelman sells credits");
});

test("M-11, K-04: the free credits and a failed job's credits are still promised, and the page has the day it changed", () => {
  expect(text).toContain("Every new account gets 25 free credits once.");
  expect(text).toContain("If a job fails, or you stop it, its credits come back to you.");
  expect(text).toContain("Updated December 21, 2026");
});
