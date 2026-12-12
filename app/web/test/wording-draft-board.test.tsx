import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { JobView } from "@steelman/shared";
import { creditNote } from "../src/credits.ts";
import { DraftToggle, DraftRunningCard, DraftStart } from "../src/board/WordingDraft.tsx";
import { WordingSlot } from "../src/board/Forms.tsx";
import {
  DRAFT_FOCUS_LABEL,
  DRAFT_FOCUS_PLACEHOLDER,
  draftFocusSentence,
  draftHint,
  draftLandedSentence,
  draftRefusal,
  draftRunningTitle,
  draftStartName,
} from "../src/board/draft-words.ts";
import { outcomeSentence, refundNote, shortSentence, startFace } from "../src/jobs/words.ts";

// The row's AI draft on the board (K-03, K-01, K-04, A-05, M4f-4): the form's
// toggle between writing and an AI draft, the AI form's one field and its
// Start, whose face carries the price, the running card, the landing's
// announcement, and how the progress card and the usage list say each way a
// draft ends. Every line a person reads or a screen reader hears is one whole
// plain sentence (AGENTS.md rule 13).

const sentence = /^[A-Z“][^]*[.]$/;
const job = (state: JobView["state"], endedReason: string | null = null, price = 3): JobView => ({
  job: "j1",
  kind: "wording_draft",
  board: "b1",
  argument: "a1",
  revision: state === "done" ? { version: "v9", rev: 1 } : null,
  state,
  step: state === "running" ? "write" : null,
  endedReason,
  price,
  createdAt: "2026-12-11T12:00:00.000Z",
  endedAt: state === "running" || state === "queued" ? null : "2026-12-11T12:01:00.000Z",
});

test("M4f-4, K-03, K-04: each way a row's draft ends is said in one sentence that says the credits came back once", () => {
  expect(outcomeSentence(job("done"))).toBe("AI added a wording at the end of the row.");
  expect(outcomeSentence(job("stopped", "stopped_by_person"))).toBe("Your AI stopped, and your 3 credits came back.");
  for (const reason of ["draft_unusable", "refused", "failed", "over_cap", "error"]) expect(outcomeSentence(job("failed", reason))).toBe("AI couldn’t write a wording, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "draft_same"))).toBe("AI’s wording matched one already in the row, so it wasn’t posted, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "argument_gone"))).toBe("The argument was deleted, so AI’s wording wasn’t posted, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "no_longer_allowed"))).toBe("You can no longer add to this steelman, so AI’s wording wasn’t posted, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "ai_turned_off"))).toBe("AI was turned off here, so AI’s wording wasn’t posted, and your 3 credits came back.");
  // AI turned off before the draft started, which cancels it.
  for (const reason of ["ai_off_steelman", "ai_off_space", "ai_off_reader"]) expect(outcomeSentence(job("cancelled", reason))).toBe("AI was turned off here, so AI’s wording wasn’t posted, and your 3 credits came back.");
  for (const reason of ["ran_too_long", "queued_too_long"]) expect(outcomeSentence(job("failed", reason))).toBe("AI took too long to write a wording, and your 3 credits came back.");
  expect(outcomeSentence(job("stopped", "something_new"))).toBe("Steelman stopped the AI wording, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "queue"))).toBe("AI couldn’t write a wording, and your 3 credits came back.");
  // The price the job was started with, whatever it is.
  expect(outcomeSentence(job("stopped", "stopped_by_person", 1))).toBe("Your AI stopped, and your 1 credit came back.");
  const endings = [job("done"), ...["draft_unusable", "draft_same", "argument_gone", "no_longer_allowed", "ai_turned_off", "ran_too_long"].map((reason) => job("failed", reason)), job("stopped", "stopped_by_person"), job("cancelled", "ai_off_space")];
  for (const ended of endings) {
    const said = outcomeSentence(ended);
    expect(said).toMatch(sentence);
    expect(said.match(/came back/g)?.length ?? 0).toBe(ended.state === "done" ? 0 : 1);
  }
});

test("M4f-4, K-04: Start's face carries the price and is its name, its description says it in a sentence, and short credits say why", () => {
  expect(startFace(3)).toBe("Start · 3 credits");
  expect(draftStartName(3)).toBe("Start the AI draft. It costs 3 credits.");
  expect(shortSentence(3, 1, true)).toBe("This costs 3 credits, and you have 1. You can buy more in your account.");
  const start = renderToString(<DraftStart price={3} balance={5} canBuy={false} sending={false} noteId="n1" onStart={() => {}} />);
  expect(start).toContain("Start · 3 credits");
  // Its name is its face (WCAG 2.5.3), and the sentence describes it.
  expect(start).not.toContain("aria-label");
  expect(start).toContain('aria-describedby="n1-what"');
  expect(start).toContain('<span id="n1-what" class="sm-sr">Start the AI draft. It costs 3 credits.</span>');
  expect(start).not.toContain("data-locked");
  const locked = renderToString(<DraftStart price={3} balance={1} canBuy={true} sending={false} noteId="n1" onStart={() => {}} />);
  expect(locked).toContain("data-locked");
  expect(locked).toContain('aria-disabled="true"');
  expect(locked).toContain('aria-describedby="n1-what n1"');
  expect(locked).toContain("This costs 3 credits, and you have 1. You can buy more in your account.");
});

test("M4f-4, K-03: the toggle's buttons have their names and hints, and the pressed one says so", () => {
  const toggle = renderToString(<DraftToggle mode="ai" price={3} onMode={() => {}} />);
  expect(toggle).toContain('role="group"');
  expect(toggle).toContain('aria-label="How to add the wording"');
  expect(toggle).toMatch(/aria-pressed="false"[^>]*aria-label="Write it yourself"[^>]*data-tooltip="Write"/);
  expect(toggle).toMatch(/aria-pressed="true"[^>]*aria-label="AI draft"/);
  expect(toggle).toContain(`data-tooltip="${draftHint(3)}"`);
  expect(draftHint(3)).toBe("AI draft: AI reads the wordings in this row and writes a clearer one of the same idea. It costs 3 credits.");
  expect(DRAFT_FOCUS_PLACEHOLDER).toBe("What should it improve? (optional)");
  expect(DRAFT_FOCUS_LABEL).toBe("What AI should improve (optional)");
});

test("M4f-4, K-03: with AI off for the reader, the row's form is drawn as before, with no toggle", () => {
  const slot = (open: boolean) => renderToString(<WordingSlot open={open} draft={{ wording: "", context: "" }} onOpen={() => {}} onChange={() => {}} onClose={() => {}} onAdd={() => {}} />);
  expect(slot(true)).not.toContain("sm-mode-toggle");
  expect(slot(true)).toContain('aria-label="Suggest a version"');
  expect(slot(false)).toContain('aria-label="Suggest a better version"');
});

test("M4f-4, K-03: the running card names who asked, marks the current step, says the note as text, and offers Stop", () => {
  const card = renderToString(<DraftRunningCard job={job("running")} name="lin_zhao" focus={"<b>shorter</b>"} stopping={false} onStop={() => {}} />);
  expect(card).toContain("lin_zhao’s AI is drafting.");
  expect(card).toContain('aria-label="lin_zhao’s AI is drafting a clearer wording."');
  expect(card).toMatch(/data-state="done"[^>]*>.*Reading the wordings in this row/);
  expect(card).toMatch(/data-state="now"[^>]*aria-current="step"[^>]*>.*Writing a clearer wording/);
  // The note is the person's own text, shown as text.
  expect(card).toContain("You asked it to improve “&lt;b&gt;shorter&lt;/b&gt;”.");
  expect(card).toContain('aria-label="Stop the AI draft"');
  const plain = renderToString(<DraftRunningCard job={job("queued")} name={null} focus={null} stopping={false} onStop={() => {}} />);
  expect(plain).toContain("Your AI is drafting.");
  expect(plain).not.toContain("You asked it");
});

test("M4f-4, K-03: the running card's lines, the landing, and each refused start are whole sentences", () => {
  expect(draftRunningTitle("lin_zhao")).toBe("lin_zhao’s AI is drafting.");
  expect(draftRunningTitle(null)).toBe("Your AI is drafting.");
  expect(draftFocusSentence("the second clause")).toBe("You asked it to improve “the second clause”.");
  expect(draftLandedSentence("lin_zhao")).toBe("lin_zhao’s AI added a wording at the end of the row. It starts with no articulation votes.");
  expect(draftLandedSentence(null)).toBe("Your AI added a wording at the end of the row. It starts with no articulation votes.");
  expect(draftRefusal({ status: "refused", reason: "already_drafting" }, 3)).toBe("Your AI is already drafting a wording for this row.");
  expect(draftRefusal({ status: "refused", reason: "draft_hourly_limit", limit: 5 }, 3)).toBe("You’ve started 5 AI drafts in the last hour. Try again later.");
  const refusals: unknown[] = [
    "not_found",
    "invalid",
    "unreachable",
    { status: "queue_refused", job: "j1" },
    ...(["argument_deleted", "no_wording", "already_drafting", "not_allowed", "board_closed", "no_access", "signed_out", "daily_ceiling"] as const).map((reason) => ({ status: "refused", reason })),
    { status: "refused", reason: "ai_off", offBy: "space" },
    { status: "refused", reason: "short", price: 3, balance: 1 },
    { status: "refused", reason: "hourly_limit", limit: 20 },
    { status: "refused", reason: "draft_hourly_limit", limit: 5 },
    { status: "refused", reason: "new_buyer_limit", limit: 100 },
  ];
  for (const answer of refusals) {
    const said = draftRefusal(answer as Parameters<typeof draftRefusal>[0], 3);
    expect(said).toMatch(sentence);
    expect(said).not.toMatch(/_/);
  }
  expect(draftRefusal({ status: "queue_refused", job: "j1" }, 3)).toBe("Steelman couldn’t start the AI draft, and your 3 credits came back.");
});

test("M4f-4, K-04: the usage list says a spend was for a clearer wording, and why a draft's credits came back", () => {
  expect(creditNote({ reason: "spend", kind: "wording_draft" })).toBe("You asked AI for a clearer wording.");
  expect(creditNote({ reason: "spend" })).toBeNull();
  expect(creditNote({ reason: "spend", kind: "check" })).toBeNull();
  expect(refundNote("draft_unusable", "wording_draft")).toBe("AI couldn’t write a wording.");
  expect(refundNote("draft_same", "wording_draft")).toBe("AI’s wording matched one already in the row, so it wasn’t posted.");
  expect(refundNote("argument_gone", "wording_draft")).toBe("The argument was deleted, so AI’s wording wasn’t posted.");
  expect(refundNote("no_longer_allowed", "wording_draft")).toBe("You could no longer add to this steelman, so AI’s wording wasn’t posted.");
  expect(refundNote("ai_turned_off", "wording_draft")).toBe("AI was turned off, so AI’s wording wasn’t posted.");
  expect(refundNote("stopped_by_person", "wording_draft")).toBe("You stopped the AI draft.");
  for (const reason of ["refused", "failed", "over_cap", "error"]) expect(refundNote(reason, "wording_draft")).toBe("AI couldn’t write a wording.");
  // A row without its kind keeps the sentences it had.
  expect(refundNote("ai_turned_off")).toBe("AI was turned off while the check ran, so it wasn’t saved.");
  expect(refundNote("draft_same")).toBe("AI’s wording matched one already in the row, so it wasn’t posted.");
  for (const reason of ["draft_unusable", "draft_same", "argument_gone", "no_longer_allowed", "ai_turned_off", "stopped_by_person", "ran_too_long"]) expect(refundNote(reason, "wording_draft")).toMatch(sentence);
});
