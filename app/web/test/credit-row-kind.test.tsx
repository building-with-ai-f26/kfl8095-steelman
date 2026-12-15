import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { CreditRow } from "@steelman/shared";
import { CreditList } from "../src/Credits.tsx";

// The usage list says what an AI spend was for (K-04, K-03, M4f-4): when the
// service names a row's job kind, a wording draft's spend says so under its
// sentence, and a draft's refund says the draft's own reason, not the check's.

const AT = "2026-12-10T12:00:00.000Z";
const list = (rows: CreditRow[]) => renderToString(<CreditList rows={rows} more={false} busy={false} onMore={() => {}} />);

test("M4f-4, K-04, K-03: a wording draft's spend and its refund, as the service sends them, read as the draft's sentences", () => {
  const html = list([
    { id: "3", reason: "refund", amount: 3, at: AT, note: "ai_turned_off", kind: "wording_draft" },
    { id: "2", reason: "spend", amount: -3, at: AT, kind: "wording_draft" },
    { id: "1", reason: "spend", amount: -1, at: AT },
  ]);
  expect(html).toContain("AI was turned off, so AI’s wording wasn’t posted.");
  expect(html).not.toContain("while the check ran");
  // Each entry carries its sentence twice, as its title and as its accessible text (M4d-10), so entries are counted.
  expect(html.split("<li").filter((entry) => entry.includes("You asked AI for a clearer wording."))).toHaveLength(1);
});
