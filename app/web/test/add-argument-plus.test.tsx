// The dashed box for a new argument shows only the plus (the builder's note of
// Dec 16, M7-1; A-03).

import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { ArgumentSlot, EMPTY_DRAFT } from "../src/board/Forms.tsx";

/** What the eye reads: the markup's text, without what only a screen reader hears. */
const text = (html: string) =>
  html
    .replace(/<span[^>]*class="sm-sr"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const noop = () => {};

test("M7-1, A-03: the dashed box for a new argument shows only the plus, named and hovered with what it adds", () => {
  const plus = renderToString(<ArgumentSlot optionName="Yes" open={false} blocked={null} draft={EMPTY_DRAFT} onOpen={noop} onChange={noop} onClose={noop} onAdd={noop} />);
  expect(plus).toContain('aria-label="Add an argument for Yes"');
  expect(plus).toContain('data-tooltip="Add an argument"');
  expect(text(plus)).toBe("");
  // A role that may not add keeps the reason as its hover.
  const blocked = renderToString(<ArgumentSlot optionName="Yes" open={false} blocked={{ why: "Only Contributors can add arguments.", noteId: "n" }} draft={EMPTY_DRAFT} onOpen={noop} onChange={noop} onClose={noop} onAdd={noop} />);
  expect(blocked).toContain('data-tooltip="Only Contributors can add arguments."');
});
