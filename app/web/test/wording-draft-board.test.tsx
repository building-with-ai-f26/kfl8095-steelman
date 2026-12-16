import { renderToString } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { JobView } from "@steelman/shared";
import { creditNote } from "../src/credits.ts";
import { DraftAiForm, DraftToggle, DraftRunningCard, DraftStart } from "../src/board/WordingDraft.tsx";
import { WordingSlot } from "../src/board/Forms.tsx";
import { Track } from "../src/board/Track.tsx";
import type { Writer } from "../src/board/Board.tsx";
import type { Opening } from "../src/board/Card.tsx";
import type { BoardSession, SessionState } from "../src/board/session.ts";
import { ReaderContext } from "../src/reader.ts";
import { jobStore, runningJobs } from "../src/jobs/store.ts";
import {
  DRAFT_FOCUS_LABEL,
  DRAFT_LANDED,
  YOUR_NOTE,
  draftAbout,
  draftRefusal,
  draftRunningTitle,
} from "../src/board/draft-words.ts";
import { outcomeSentence, refundNote, shortSentence, startFace } from "../src/jobs/words.ts";

// The row's AI draft on the board (K-03, K-01, K-04, A-05, M4f-4): the form's
// toggle between writing and an AI draft, the AI form's one field and its
// Start, whose face carries the price, the running card, the landing's
// announcement, and how the progress card and the usage list say each way a
// draft ends. Every line a person reads or a screen reader hears is one whole
// plain sentence (AGENTS.md rule 13), and, by the builder's decision of Dec 12,
// a line the controls already make clear is cut or moved to a hover title and
// an accessible name.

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
  expect(outcomeSentence(job("stopped", "stopped_by_person"))).toBe("You stopped the AI draft, and your 3 credits came back.");
  for (const reason of ["draft_unusable", "refused", "failed", "over_cap", "error"]) expect(outcomeSentence(job("failed", reason))).toBe("AI couldn’t write a wording, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "draft_same"))).toBe("AI’s wording matched one already in the row, so it wasn’t posted, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "argument_gone"))).toBe("The argument was deleted, so AI’s wording wasn’t posted, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "no_longer_allowed"))).toBe("You can no longer add to this steelman, so AI’s wording wasn’t posted, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "ai_turned_off"))).toBe("AI was turned off here, so AI’s wording wasn’t posted, and your 3 credits came back.");
  // AI turned off before the draft started, which cancels it.
  // AI turned off before the draft started, which cancels it (M4f-4, K-03: the second reader's fix says when, and whose switch).
  for (const reason of ["ai_off_steelman", "ai_off_space"]) expect(outcomeSentence(job("cancelled", reason))).toBe("AI was turned off before the draft started, and your 3 credits came back.");
  expect(outcomeSentence(job("cancelled", "ai_off_reader"))).toBe("You turned your AI off before the draft started, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "ran_too_long"))).toBe("AI took too long to write a wording, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "queued_too_long"))).toBe("The AI draft waited too long to start, and your 3 credits came back.");
  expect(outcomeSentence(job("failed", "queue"))).toBe("Steelman couldn’t start the AI draft, and your 3 credits came back.");
  // Only a person's Stop stops a draft the card shows (runner/jobs.ts stopJob; Delete account's stop never shows).
  expect(outcomeSentence(job("stopped", "account_deleted"))).toBe("You stopped the AI draft, and your 3 credits came back.");
  // The price the job was started with, whatever it is.
  expect(outcomeSentence(job("stopped", "stopped_by_person", 1))).toBe("You stopped the AI draft, and your 1 credit came back.");
  const endings = [job("done"), ...["draft_unusable", "draft_same", "argument_gone", "no_longer_allowed", "ai_turned_off", "ran_too_long", "queued_too_long", "queue"].map((reason) => job("failed", reason)), job("stopped", "stopped_by_person"), job("cancelled", "ai_off_space"), job("cancelled", "ai_off_reader")];
  for (const ended of endings) {
    const said = outcomeSentence(ended);
    expect(said).toMatch(sentence);
    expect(said.match(/came back/g)?.length ?? 0).toBe(ended.state === "done" ? 0 : 1);
  }
});

test("M4f-4, K-04: Start's face carries the price and is its name, the form's name says what it does, and short credits say why", () => {
  expect(startFace(3)).toBe("Start · 3 credits");
  expect(shortSentence(3, 1, true)).toBe("This costs 3 credits, and you have 1. You can buy more in your account.");
  const start = renderToString(<DraftStart price={3} balance={5} canBuy={false} sending={false} noteId="n1" onStart={() => {}} />);
  // The middle dot is hidden from a screen reader, so its name is "Start 3 credits" (M4f-4, K-03: the second reader's fix).
  expect(start.replaceAll("<!-- -->", "")).toContain('Start <span aria-hidden="true">·</span> 3 credits');
  // Its name is its face (WCAG 2.5.3). The form it is in is named "AI draft of a clearer wording", so Start needs no
  // sentence of its own (the builder's decision of Dec 12).
  expect(start).not.toContain("aria-label");
  expect(start).not.toContain("aria-describedby");
  expect(start).not.toContain("sm-sr");
  expect(start).not.toContain("data-locked");
  const locked = renderToString(<DraftStart price={3} balance={1} canBuy={true} sending={false} noteId="n1" onStart={() => {}} />);
  expect(locked).toContain("data-locked");
  expect(locked).toContain('aria-disabled="true"');
  expect(locked).toContain('aria-describedby="n1"');
  expect(locked).toContain("This costs 3 credits, and you have 1. You can buy more in your account.");
});

test("M4f-4, K-03: the toggle's buttons have their names and hints, and the pressed one says so", () => {
  const toggle = renderToString(<DraftToggle mode="ai" price={3} onMode={() => {}} />);
  expect(toggle).toContain('role="group"');
  expect(toggle).toContain('aria-label="How to add the wording"');
  expect(toggle).toMatch(/aria-pressed="false"[^>]*aria-label="Write it yourself"[^>]*data-tooltip="Write"/);
  expect(toggle).toMatch(/aria-pressed="true"[^>]*aria-label="AI draft"/);
  // The robot's name already says "AI draft", so its hover doesn't start with it again (the builder's decision of Dec 12).
  expect(toggle).toContain(`data-tooltip="${draftAbout()}"`);
  expect(draftAbout()).toBe("AI reads this row and its sources, searches the web for more, and writes a clearer wording of the same idea.");
  expect(toggle).not.toContain("AI draft:");
});

test("M4f-4, K-03: a screen reader hears what an AI draft does from the robot's description, not only from its hint", () => {
  const toggle = renderToString(<DraftToggle mode="write" price={3} onMode={() => {}} />);
  const described = /aria-label="AI draft"[^>]*aria-describedby="([^"]+)"|aria-describedby="([^"]+)"[^>]*aria-label="AI draft"/.exec(toggle);
  expect(described).not.toBeNull();
  const id = described![1] ?? described![2]!;
  expect(toggle).toContain(`<span id="${id}" class="sm-sr">AI reads this row and its sources, searches the web for more, and writes a clearer wording of the same idea.</span>`);
  expect(draftAbout()).toBe("AI reads this row and its sources, searches the web for more, and writes a clearer wording of the same idea.");
});

test("M4f-4, K-03: the note has a short visible label above it, which is its name, and the status line is always drawn", () => {
  expect(DRAFT_FOCUS_LABEL).toBe("What to improve (optional)");
  const form = renderToString(<DraftAiForm price={3} note="" onNote={() => {}} onMode={() => {}} onClose={() => {}} onStart={async () => null} />);
  const labelled = /<label for="([^"]+)" class="sm-draft-label">What to improve \(optional\)<\/label><textarea id="([^"]+)"/.exec(form);
  expect(labelled).not.toBeNull();
  expect(labelled![1]).toBe(labelled![2]);
  expect(form).not.toContain('aria-label="What');
  // The label says it, so the field has no placeholder to repeat it (the builder's decision of Dec 12).
  expect(form).not.toContain("placeholder");
  expect(form).toContain('<p class="sm-draft-said" role="status"></p>');
  // The note it's given is the one the row keeps, so switching to the pen and back keeps it.
  expect(renderToString(<DraftAiForm price={3} note="the second clause" onNote={() => {}} onMode={() => {}} onClose={() => {}} onStart={async () => null} />)).toContain(">the second clause</textarea>");
});

test("M4f-4, K-03: with AI off for the reader, the row's form is drawn as before, with no toggle", () => {
  const slot = (open: boolean) => renderToString(<WordingSlot open={open} draft={{ wording: "", context: "" }} onOpen={() => {}} onChange={() => {}} onClose={() => {}} onAdd={() => {}} />);
  expect(slot(true)).not.toContain("sm-mode-toggle");
  expect(slot(true)).toContain('aria-label="Suggest a version"');
  expect(slot(false)).toContain('aria-label="Suggest a better version"');
});

test("M4f-4, K-03: the row chooses the form by whether AI drafts are on for the reader: off draws the form as before, and on adds the toggle", async () => {
  // The job list says drafts are offered at 3 credits, as the service does outside production.
  const jobs = { running: [], ended: [], canTest: false, testPrice: 1, balance: 5, now: "2026-12-11T12:00:00.000Z", canBuy: false, checkPrice: 1, draftPrices: { wording_draft: 3, argument_draft: 5 } };
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(jobs), { status: 200, headers: { "content-type": "application/json" } }));
  await jobStore.refresh();
  vi.unstubAllGlobals();
  expect(jobStore.get()?.draftPrices).toEqual({ wording_draft: 3, argument_draft: 5 });
  const writer = (drafts: Writer["drafts"]): Writer => ({
    writing: { kind: "wording", argumentId: "a1" },
    draft: () => ({ wording: "", context: "" }),
    change: () => {},
    start: () => {},
    close: () => {},
    addWording: () => {},
    addArgument: () => {},
    drafts,
  });
  const state = { role: "contributor", closing: null, mine: [] } as unknown as SessionState;
  const track = (drafts: Writer["drafts"]) =>
    renderToString(
      <ReaderContext.Provider value="ben">
        <Track versions={[]} argumentId="a1" writer={writer(drafts)} state={state} session={{} as BoardSession} opening={{} as Opening} onAt={() => {}} />
      </ReaderContext.Provider>,
    );
  const off = track(null);
  expect(off).toContain('aria-label="Suggest a version"');
  expect(off).not.toContain("sm-mode-toggle");
  const on = track({ board: "b1", start: async () => "invalid", rowOf: (argument) => argument });
  expect(on).toContain('aria-label="Suggest a version"');
  expect(on).toContain("sm-mode-toggle");
});

test("M4f-4, K-03: the running card names whose AI it is, marks the current step, shows the note in quotes under a named icon, and offers Stop", () => {
  const card = renderToString(<DraftRunningCard job={job("running")} name="lin_zhao" focus={"<b>shorter</b>"} stopping={false} onStop={() => {}} />);
  // The title is the byline alone; the card's name says what it does (the builder's decision of Dec 12).
  expect(card).toMatch(/<p class="sm-research-title"><svg[^]*?<\/svg>lin_zhao’s AI<\/p>/);
  expect(card).not.toContain("is drafting.<");
  expect(card).toContain('aria-label="lin_zhao’s AI is drafting a clearer wording."');
  expect(card).toMatch(/data-state="done"[^>]*>.*Reading the wordings in this row/);
  expect(card).toMatch(/data-state="now"[^>]*aria-current="step"[^>]*>.*Writing a clearer wording/);
  // The note is the person's own text, shown as text in quotes, after an icon whose name and hover say what it is.
  expect(card).toContain(`role="img" tabindex="0" aria-label="${YOUR_NOTE}" data-tooltip="${YOUR_NOTE}"`);
  expect(card).toContain("“&lt;b&gt;shorter&lt;/b&gt;”");
  expect(card).not.toContain("You asked it");
  expect(card).toContain('aria-label="Stop the AI draft"');
  const plain = renderToString(<DraftRunningCard job={job("queued")} name={null} focus={null} stopping={false} onStop={() => {}} />);
  expect(plain).toContain("Your AI</p>");
  expect(plain).not.toContain(YOUR_NOTE);
});

test("M4f-4, K-03: the running card's lines, the landing, and each refused start are whole sentences", () => {
  expect(draftRunningTitle("lin_zhao")).toBe("lin_zhao’s AI");
  expect(draftRunningTitle(null)).toBe("Your AI");
  expect(YOUR_NOTE).toBe("Your note");
  // The progress card says the wording was added, so the board adds only what's new (M4f-4, K-03: the second reader's fix).
  expect(DRAFT_LANDED).toBe("The new wording starts with no articulation votes.");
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

test("M4f-4, K-03: a job that ended between the list's two reads isn't running", () => {
  const ended = { ...job("failed", "draft_unusable"), job: "j2" };
  const going = { ...job("running"), job: "j2" };
  const other = { ...job("running"), job: "j3" };
  expect(runningJobs({ running: [going, other], ended: [ended] } as never).map((each) => each.job)).toEqual(["j3"]);
  expect(runningJobs(null)).toEqual([]);
});
