// The AI draft's card in the written draft's shell (the builder's notes of
// Dec 16, M7-1; K-03, K-04, A-03, A-05): Search is the settings' switch with the
// price beside it, ✓ starts the draft and says the price in its name, the field's
// name is its placeholder, a form with one kind shows the price alone, and the
// written drafts carry their note on sources behind a "?" at the footer's left.

import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { ROW_DRAFT_WORDS, SIDE_DRAFT_WORDS } from "../src/board/draft-words.ts";
import { DraftAiForm, DraftStart } from "../src/board/WordingDraft.tsx";

/** What the eye reads: the markup's text, without what only a screen reader hears. */
const text = (html: string) =>
  html
    .replace(/<span[^>]*class="sm-sr"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** The footer's left part of a form's markup. */
const footStart = (form: string) => {
  const from = form.indexOf(">", form.indexOf('class="sm-draft-foot-start"')) + 1;
  return form.slice(from, form.indexOf('<button type="button" class="sm-icon-button cursor-interaction"', from));
};
const noop = () => {};

test("M7-1, K-03, K-04: with both kinds offered, the footer's left holds the globe, Search's switch, and the price, and ✓ starts the draft", () => {
  for (const words of [ROW_DRAFT_WORDS, SIDE_DRAFT_WORDS]) {
    const form = renderToString(<DraftAiForm words={words} price={1} searchPrice={10} note="" onNote={noop} onMode={noop} onClose={noop} onStart={async () => null} />);
    const start = footStart(form);
    expect(start).toMatch(/<button[^>]*role="switch"[^>]*class="sm-switch[^"]*"[^>]*aria-checked="false"[^>]*aria-label="Search"/);
    expect(start).toContain("lucide-globe");
    expect(text(start)).toBe("Search 1 credit");
    expect(form).toContain(`data-tooltip="${words.searchAbout}"`);
    // ✓ is the written draft's ✓, named with what it does and the price. (With no credits known here, it's locked.)
    expect(form).toMatch(/<button type="button" class="sm-icon-button sm-primary cursor-interaction sm-ai-start" aria-label="Start the AI draft for 1 credit\."/);
    // The field's name is its placeholder; no label above it, and no dotted Start pill.
    expect(form).toContain(`placeholder="${words.fieldLabel}" aria-label="${words.fieldLabel}"`);
    expect(form).not.toContain("sm-draft-label");
    expect(text(form)).not.toContain("Start ·");
  }
});

test("M7-1, K-03, K-04: with one kind offered, the footer shows the price alone", () => {
  for (const offer of [{ price: 1, sources: false }, { price: 10 }]) {
    const form = renderToString(<DraftAiForm {...offer} note="" onNote={noop} onMode={noop} onClose={noop} onStart={async () => null} />);
    expect(form).not.toContain('role="switch"');
    expect(form).not.toContain("lucide-globe");
    const start = footStart(form);
    expect(text(start)).toBe(offer.price === 1 ? "1 credit" : "10 credits");
  }
});

test("M7-1, K-03: ✓'s hover is short when it can start", () => {
  const html = renderToString(<DraftStart price={1} balance={12} canBuy={false} sending={false} noteId="n" onStart={noop} />);
  expect(html).toBe(html.replace(/data-tooltip="[^"]*"/, 'data-tooltip="Start"'));
  expect(html).toContain('<path d="M20 6 9 17l-5-5">');
});

test("M7-1, K-04, M4j-7: ✓ keeps the lock and its reason when the credits are short, and the price rise's sentence after it", () => {
  const notice = "AI wording will cost 12 credits from January 20.";
  const locked = renderToString(<DraftStart price={10} balance={4} canBuy={false} sending={false} noteId="note" notice={notice} onStart={noop} />);
  expect(locked).toContain('aria-label="Start the AI draft for 10 credits."');
  expect(locked).toContain('aria-disabled="true"');
  expect(locked).toContain('data-locked=""');
  expect(locked).toContain(`data-tooltip="This costs 10 credits, and you have 4. ${notice}"`);
  expect(locked).toContain('aria-describedby="note"');
  expect(locked).toContain(`<span id="note" class="sm-sr">This costs 10 credits, and you have 4. ${notice}</span>`);
  const rising = renderToString(<DraftStart price={10} balance={20} canBuy={false} sending={false} noteId="note" notice={notice} onStart={noop} />);
  expect(rising).toContain(`data-tooltip="${notice}"`);
  expect(rising).not.toContain("data-locked");
  const plain = renderToString(<DraftStart price={10} balance={20} canBuy={false} sending={false} noteId="note" onStart={noop} />);
  expect(plain).toContain('data-tooltip="Start"');
  expect(plain).not.toContain("aria-describedby");
});
