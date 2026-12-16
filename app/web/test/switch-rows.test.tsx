import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { OnOffRow } from "../src/OnOffRow.tsx";

// Every On/Off row uses the switch (K-01, K-04, M-07, M4d-11): the row keeps
// its label and its hint under the label, and its control is M4d-10's switch,
// named by the label, with no "On" or "Off" word and no "Turn on" or "Turn off"
// button. A blocked row's switch is faded but reachable, and its reason is the
// hint under the label, the switch's description, and its tooltip.

const draw = (props: Partial<Parameters<typeof OnOffRow>[0]> = {}) => renderToString(<OnOffRow label="Evidence checks" on={false} onChange={() => {}} {...props} />);
const control = (html: string) => html.match(/<button[^>]*>/)?.[0] ?? "";

test("M4d-11, K-01, K-04: an On/Off row's control is a switch named by the row's label, saying on or off by aria-checked", () => {
  const on = control(draw({ on: true }));
  expect(on).toContain('role="switch"');
  expect(on).toContain('aria-checked="true"');
  expect(on).toContain('aria-label="Evidence checks"');
  expect(control(draw({ on: false }))).toContain('aria-checked="false"');
});

test("M4d-11, K-01, K-04: an On/Off row shows no On or Off word and no Turn on or Turn off button", () => {
  for (const on of [true, false]) expect(draw({ on })).not.toMatch(/>(On|Off|Turn on|Turn off)</);
});

test("M4d-11, K-01, K-04: the row's hint stays under its label and describes the switch", () => {
  const html = draw({ hint: "While AI is off, Steelman runs no AI on this steelman." });
  const id = control(html).match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeTruthy();
  expect(html).toContain(`<small id="${id}">While AI is off, Steelman runs no AI on this steelman.</small>`);
});

test("M4d-11, K-01, K-04: a blocked row's switch is faded but not disabled, and its reason replaces the hint", () => {
  const html = draw({ hint: "While AI is off, Steelman runs no AI on this steelman.", blocked: "AI is off for this space." });
  const b = control(html);
  expect(b).toContain('role="switch"');
  expect(b).toContain('aria-disabled="true"');
  expect(b).toContain('data-tooltip="AI is off for this space."');
  expect(b).not.toMatch(/\sdisabled=""/);
  const id = b.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(html).toContain(`<small id="${id}">AI is off for this space.</small>`);
  expect(html).not.toContain("runs no AI on this steelman");
});
