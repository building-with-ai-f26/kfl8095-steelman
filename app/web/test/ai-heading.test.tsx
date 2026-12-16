import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { AiHeading } from "../src/AiHeading.tsx";
import { OnOffRow } from "../src/OnOffRow.tsx";

// The AI heading (K-01, M-07, M4d-12): one "AI" heading with the robot, an
// info icon that carries the hint, and the switch at the line's right end,
// shared by the account card, a steelman's Settings, and a space's settings.
// No hint is printed; a blocked switch's reason leads the icon's text.

const HINT = "While AI is off, Steelman runs no AI on this steelman.";
const draw = (props: Partial<Parameters<typeof AiHeading>[0]> = {}) => renderToString(<AiHeading level={3} titleId="t" hint={HINT} on={false} onChange={() => {}} {...props} />);
const info = (html: string) => html.match(/<button[^>]*class="sm-info[^"]*"[^>]*>/)?.[0] ?? "";
/** The visually hidden sentence that describes the switch, by its id. */
const described = (html: string, id: string) => html.match(new RegExp(`<span id="${id}"[^>]*>([^<]*)</span>`))?.[1];
const control = (html: string) => html.match(/<button[^>]*role="switch"[^>]*>/)?.[0] ?? "";

test("M4d-12, K-01, M-07: the heading says AI once, at the level asked, and the switch is named AI", () => {
  const html = draw();
  expect(html).toMatch(/<h3 id="t">.*AI<\/h3>/);
  expect(html.match(/>AI</g)).toHaveLength(1);
  expect(control(html)).toContain('aria-label="AI"');
  expect(draw({ level: 2 })).toMatch(/<h2 id="t">/);
});

test("M4d-12, K-01, M-07: the info icon is a button named About AI, and the hint describes the switch from a hidden element, once", () => {
  const html = draw();
  expect(info(html)).toContain('type="button"');
  expect(info(html)).toContain('aria-label="About AI"');
  expect(info(html)).not.toContain("data-tooltip");
  const id = control(html).match(/aria-describedby="([^"]+)"/)?.[1];
  expect(described(html, id!)).toBe(HINT);
  expect(html).toMatch(/<span[^>]*class="sm-info-bubble"[^>]*role="status"[^>]*><\/span>/);
  expect(html).not.toContain("<small");
});

test("M4d-12, K-01, M-07: a blocked switch's reason leads the info icon's text, and the switch is faded but reachable", () => {
  const html = draw({ blocked: "AI is off for this space." });
  const id = control(html).match(/aria-describedby="([^"]+)"/)?.[1];
  expect(described(html, id!)).toBe(`AI is off for this space. ${HINT}`);
  expect(control(html)).toContain('aria-disabled="true"');
  expect(control(html)).toContain('data-tooltip="AI is off for this space."');
});

test("M4d-12, K-01, M-07: an On/Off row can carry its hint behind the info icon instead of printing it", () => {
  const html = renderToString(<OnOffRow label="Usage analytics" hint="Steelman sends PostHog the pages you visit." hintAsIcon on={true} onChange={() => {}} />);
  expect(html).not.toContain("<small");
  expect(info(html)).toContain('aria-label="About usage analytics"');
  const id = control(html).match(/aria-describedby="([^"]+)"/)?.[1];
  expect(described(html, id!)).toBe("Steelman sends PostHog the pages you visit.");
});

test("M4d-12, K-01, M-07: the info button is described by the same hidden hint as the switch, and its bubble is empty at rest", () => {
  const html = draw();
  const id = control(html).match(/aria-describedby="([^"]+)"/)?.[1];
  expect(info(html)).toContain(`aria-describedby="${id}"`);
  expect(html).toMatch(/<span[^>]*class="sm-info-bubble"[^>]*role="status"[^>]*><\/span>/);
});
