import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { OnOffRow } from "../src/OnOffRow.tsx";

// The on and off row (K-04, M4b-2; plans/ai-buildout.md §13, answer 17): a
// label and its control, since M4d-11 a switch named by the label, as the
// account page's usage analytics row is. One component draws the AI switches
// on a steelman's Settings and a space's settings.

const draw = (props: Partial<Parameters<typeof OnOffRow>[0]> = {}) => renderToString(<OnOffRow label="AI" on={false} onChange={() => {}} {...props} />);
// Since M4d-11 the row's control is a switch (Switch.tsx): its state is aria-checked and its name is the row's label.
const button = (html: string) => html.match(/<button[^>]*>[^<]*<\/button>/)?.[0] ?? "";

test("M4b-2, K-04: an on row's switch says it is on, and its name says what it turns off", () => {
  const html = draw({ on: true });
  expect(button(html)).toContain('aria-checked="true"');
  expect(button(html)).toContain('aria-label="AI"');
});

test("M4b-2, K-04: an off row's switch says it is off, and its name says what it turns on", () => {
  const html = draw({ on: false, label: "Evidence checks" });
  expect(button(html)).toContain('aria-checked="false"');
  expect(button(html)).toContain('aria-label="Evidence checks"');
  expect(html).toContain("Evidence checks");
});

test("M4b-2, K-04: the hint is under the label and describes the button", () => {
  const html = draw({ hint: "While AI is off, Steelman shows you no AI tools or checks, and you can’t spend credits." });
  const id = button(html).match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeTruthy();
  expect(html).toContain(`<small id="${id}">While AI is off, Steelman shows you no AI tools or checks, and you can’t spend credits.</small>`);
});

test("M4b-2, K-04: a blocked row's button is faded but not disabled, so the keyboard reaches it, and its hint says why", () => {
  const html = draw({ hint: "While AI is off, Steelman runs no AI on this steelman.", blocked: "AI is off for this space." });
  const b = button(html);
  expect(b).toContain('aria-disabled="true"');
  expect(b).toContain('data-blocked=""');
  expect(b).toContain('data-tooltip="AI is off for this space."');
  expect(b).not.toMatch(/\sdisabled=""/);
  const id = b.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(html).toContain(`<small id="${id}">AI is off for this space.</small>`);
  expect(html).not.toContain("runs no AI on this steelman");
});

test("M4b-2, K-04: without a blocked reason the button has no fade", () => {
  const b = button(draw());
  expect(b).not.toContain("aria-disabled");
  expect(b).not.toContain("data-blocked");
});
