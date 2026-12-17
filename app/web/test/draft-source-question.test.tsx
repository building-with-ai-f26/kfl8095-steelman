// The written drafts' note on sources behind a "?" (the builder's note of Dec 16,
// M7-1; A-03, A-05).

import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { AFTER_SAVE, ArgumentSlot, DraftCard, EMPTY_DRAFT, WORDING_CARD } from "../src/board/Forms.tsx";

/** The footer's left part of a form's markup. */
const footStart = (form: string) => {
  const from = form.indexOf(">", form.indexOf('class="sm-draft-foot-start"')) + 1;
  return form.slice(from, form.indexOf('<button type="button" class="sm-icon-button cursor-interaction"', from));
};
const noop = () => {};

test("M7-1, A-03, A-05: the written drafts keep their note on sources behind a question mark at the footer's left, described on ✓", () => {
  expect(AFTER_SAVE).toBe("You can add source links after you save.");
  const version = renderToString(<DraftCard {...WORDING_CARD} draft={EMPTY_DRAFT} onChange={noop} onClose={noop} onAdd={noop} />);
  const argument = renderToString(<ArgumentSlot optionName="Yes" open blocked={null} draft={EMPTY_DRAFT} onOpen={noop} onChange={noop} onClose={noop} onAdd={noop} />);
  for (const form of [version, argument]) {
    const start = footStart(form);
    expect(start).toMatch(/<button type="button" class="sm-info cursor-interaction" aria-label="About source links" aria-describedby="([^"]+)"/);
    expect(start).toContain("lucide-circle-help");
    const id = /aria-describedby="([^"]+)"/.exec(start)![1]!;
    expect(start).toContain(`<span id="${id}" hidden="">${AFTER_SAVE}</span>`);
    // Not on the card as a line of its own.
    expect(form).not.toContain("sm-draft-hint");
    expect(form).toMatch(new RegExp(`<button type="submit" class="sm-icon-button sm-primary cursor-interaction" aria-label="(Add your version|Add your argument)" data-tooltip="Add" aria-describedby="${id}"`));
  }
});
