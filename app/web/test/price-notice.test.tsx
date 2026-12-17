import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { DraftStart } from "../src/board/WordingDraft.tsx";
import { noticeFor, priceChangeSentence } from "../src/priceNotice.ts";

// The notice of a rise (K-04, M4j-7; plans/build-plan.md, M4j, "The notice in
// the app"). In the 30 days before a raise takes effect, the action's button
// adds one sentence to its hint, and the account page's Credits card shows the
// same sentence. GitHub's Copilot docs announce a change of rate as one dated
// sentence that names the feature and its new rate; Adobe shows each
// feature's credits beside its button. The sentence does both.

const JANUARY_20 = "2027-01-20T06:00:00.000Z";

test("M4j-7, K-04: the sentence is whole for each kind, for one credit and for many", () => {
  expect(priceChangeSentence({ kind: "wording_draft", credits: 12, from: JANUARY_20 })).toBe("AI wording will cost 12 credits from January 20.");
  expect(priceChangeSentence({ kind: "argument_draft", credits: 14, from: JANUARY_20 })).toBe("AI argument will cost 14 credits from January 20.");
  expect(priceChangeSentence({ kind: "check", credits: 2, from: JANUARY_20 })).toBe("AI check will cost 2 credits from January 20.");
  expect(priceChangeSentence({ kind: "wording_sketch", credits: 2, from: JANUARY_20 })).toBe("AI wording without Search will cost 2 credits from January 20.");
  expect(priceChangeSentence({ kind: "argument_sketch", credits: 1, from: JANUARY_20 })).toBe("AI argument without Search will cost 1 credit from January 20.");
  for (const kind of ["wording_draft", "argument_draft", "check", "wording_sketch", "argument_sketch", "unknown_kind"]) {
    expect(priceChangeSentence({ kind, credits: 3, from: JANUARY_20 })).toMatch(/^AI [a-z ]+(?:Search )?[a-z ]*will cost 3 credits from January 20\.$/i);
  }
});

test("M4j-7, K-04: the notice for a kind is its waiting raise's sentence, or nothing", () => {
  const changes = [{ kind: "wording_draft", credits: 12, from: JANUARY_20 }];
  expect(noticeFor(changes, "wording_draft")).toBe("AI wording will cost 12 credits from January 20.");
  expect(noticeFor(changes, "argument_draft")).toBeNull();
  expect(noticeFor(undefined, "wording_draft")).toBeNull();
});

test("M4j-7, K-04: Start keeps its old price on its face and carries the notice as its hint and its description", () => {
  const notice = "AI wording will cost 12 credits from January 20.";
  const html = renderToString(<DraftStart price={10} balance={20} canBuy={false} sending={false} noteId="note" notice={notice} onStart={() => {}} />);
  expect(html).toContain("10 credits");
  expect(html).toContain(`data-tooltip="${notice}"`);
  expect(html).toContain('aria-describedby="note"');
  expect(html).toContain(`<span id="note" class="sm-sr">${notice}</span>`);
});

test("M4j-7, K-04: with the credits short too, the hint says both, the lock first", () => {
  const notice = "AI wording will cost 12 credits from January 20.";
  const html = renderToString(<DraftStart price={10} balance={4} canBuy={false} sending={false} noteId="note" notice={notice} onStart={() => {}} />);
  expect(html).toContain(`data-tooltip="This costs 10 credits, and you have 4. ${notice}"`);
});

test("M4j-7, K-04: with no notice, Start is as it was", () => {
  const html = renderToString(<DraftStart price={10} balance={20} canBuy={false} sending={false} noteId="note" onStart={() => {}} />);
  expect(html).toContain('data-tooltip="Start"');
  expect(html).not.toContain("aria-describedby");
});
