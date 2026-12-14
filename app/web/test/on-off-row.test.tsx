import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { OnOffRow } from "../src/OnOffRow.tsx";

// The on and off row (K-04, M4b-2; plans/ai-buildout.md §13, answer 17): a
// label, "On" or "Off", and a "Turn off" or "Turn on" button, as the account
// page's usage analytics row is. One component draws the AI switches on a
// steelman's Settings, a space's settings, and the account page.

const draw = (props: Partial<Parameters<typeof OnOffRow>[0]> = {}) =>
  renderToString(<OnOffRow label="AI" what="AI for this steelman" on={false} onChange={() => {}} {...props} />);
const button = (html: string) => html.match(/<button[^>]*>[^<]*<\/button>/)?.[0] ?? "";
const value = (html: string) => html.match(/<span class="sm-rrow-value">([^<]*)<\/span>/)?.[1];

test("M4b-2, K-04: an on row says On with Turn off, and its button's name says what it turns off", () => {
  const html = draw({ on: true });
  expect(value(html)).toBe("On");
  expect(button(html)).toContain(">Turn off</button>");
  expect(button(html)).toContain('aria-label="Turn off AI for this steelman"');
});

test("M4b-2, K-04: an off row says Off with Turn on, and its button's name says what it turns on", () => {
  const html = draw({ on: false, what: "evidence checks for this space", label: "Evidence checks" });
  expect(value(html)).toBe("Off");
  expect(button(html)).toContain(">Turn on</button>");
  expect(button(html)).toContain('aria-label="Turn on evidence checks for this space"');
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
