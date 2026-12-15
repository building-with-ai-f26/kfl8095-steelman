import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Switch } from "../src/Switch.tsx";

// The switch (K-04, M4d-10): a real button with the switch role, as the
// WAI-ARIA Authoring Practices' switch pattern builds one. It is named by its
// label, says whether it is on with aria-checked, and shows no "On" or "Off"
// word. A blocked switch fades but stays reachable, as the On/Off row's button does.

const draw = (props: Partial<Parameters<typeof Switch>[0]> = {}) => renderToString(<Switch label="AI" on={false} onChange={() => {}} {...props} />);
const button = (html: string) => html.match(/<button[^>]*>/)?.[0] ?? "";

test("M4d-10, K-04: the switch is a button with the switch role, named by its label, and says on or off by aria-checked", () => {
  const on = button(draw({ on: true }));
  expect(on).toContain('role="switch"');
  expect(on).toContain('type="button"');
  expect(on).toContain('aria-checked="true"');
  expect(on).toContain('aria-label="AI"');
  expect(button(draw({ on: false }))).toContain('aria-checked="false"');
});

test("M4d-10, K-04: the switch shows no On or Off word and no Turn off button", () => {
  for (const on of [true, false]) {
    const html = draw({ on });
    expect(html).not.toMatch(/>(On|Off|Turn on|Turn off)</);
  }
});

test("M4d-10, K-04: the switch takes the id of the sentence that describes it", () => {
  expect(button(draw({ describedBy: "ai-hint" }))).toContain('aria-describedby="ai-hint"');
  expect(button(draw())).not.toContain("aria-describedby");
});

test("M4d-10, K-04: a blocked switch is faded but not disabled, so the keyboard reaches it, and its tooltip says why", () => {
  const b = button(draw({ blocked: "AI is off for this space." }));
  expect(b).toContain('aria-disabled="true"');
  expect(b).toContain('data-blocked=""');
  expect(b).toContain('data-tooltip="AI is off for this space."');
  expect(b).not.toMatch(/\sdisabled=""/);
  expect(button(draw())).not.toContain("aria-disabled");
});
