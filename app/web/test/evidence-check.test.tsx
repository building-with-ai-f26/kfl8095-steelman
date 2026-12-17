import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { CheckSummary, JobView } from "@steelman/shared";
import { CheckDot, CheckMark } from "../src/board/Check.tsx";
import {
  CHECKING,
  CHECK_NOT_ALLOWED,
  HIDDEN_TEXT,
  JUDGES_ONLY,
  STALE,
  askerSentence,
  checkFace,
  checkRefusal,
  checkShown,
  firstSourcesSentence,
  modelSentence,
  sourceSentence,
  verdictSentence,
} from "../src/board/check-words.ts";
import { cardLabel, jobName, outcomeSentence, refundNote, stepWords, stopFailedSentence, waitingSentence } from "../src/jobs/words.ts";

// The evidence check on the card (K-02, K-04, C-02, M4e-8; plans/ai-buildout.md
// §4, "When something goes wrong", and §5, "A check, when it's ready"). Every
// line a person reads or a screen reader hears is one whole plain sentence
// (AGENTS.md rule 13); each verdict has its dot in the prototype's shapes
// (full, half, empty, dashed); and the button's face carries the price.

const sentence = /^[A-Z“][^]*[.]$/;
const summary = (verdict: CheckSummary["verdict"], more: Partial<CheckSummary> = {}): CheckSummary => ({ verdict, at: "2026-12-11T12:00:00.000Z", sourcesGiven: 1, sourcesUnread: 0, outOfDate: false, ...more });

test("M4e-8, K-02: each verdict is said in one sentence, and a check that couldn't read some sources says how many", () => {
  expect(verdictSentence(summary("supports"))).toBe("AI says the sources support this wording.");
  expect(verdictSentence(summary("partly"))).toBe("AI says the sources partly support this wording.");
  expect(verdictSentence(summary("doesnt"))).toBe("AI says the sources don’t support this wording.");
  expect(verdictSentence(summary("unread", { sourcesUnread: 1 }))).toBe("AI couldn’t judge any source, so the check cost nothing.");
  expect(verdictSentence(summary("supports", { outOfDate: true }))).toBe("The wording or its sources changed after this check, so it’s out of date.");
  expect(verdictSentence(summary("partly", { sourcesGiven: 3, sourcesUnread: 1 }))).toBe("AI says the sources partly support this wording. AI couldn’t read 1 of 3 sources.");
  expect(CHECKING).toBe("AI is checking this wording.");
  expect(checkShown(summary("doesnt"))).toBe("doesnt");
  expect(checkShown(summary("doesnt", { outOfDate: true }))).toBe("stale");
});

test("M4e-8, K-02: each verdict has its dot in the prototype's shape: full, half, empty, and dashed", () => {
  const dot = (verdict: Parameters<typeof CheckDot>[0]["verdict"]) => renderToString(<CheckDot verdict={verdict} />);
  expect(dot("supports")).toMatch(/<circle[^>]*fill="currentColor"/);
  expect(dot("supports")).not.toContain("stroke-dasharray");
  expect(dot("partly")).toContain("<path");
  expect(dot("partly")).toMatch(/<circle[^>]*fill="none"/);
  expect(dot("doesnt")).toMatch(/<circle[^>]*fill="none"/);
  expect(dot("doesnt")).not.toContain("<path");
  expect(dot("doesnt")).not.toContain("stroke-dasharray");
  for (const dashed of ["unread", "stale"] as const) expect(dot(dashed)).toContain("stroke-dasharray");
  for (const each of ["supports", "partly", "doesnt", "unread", "stale"] as const) expect(dot(each)).toContain('aria-hidden="true"');
});

test("M4e-8, K-02: the robot on the card's face is a button named by its verdict, and a running check makes it busy", () => {
  const face = renderToString(<CheckMark check={summary("partly")} busy={false} expanded={false} controls="sm-reveal-v1" onOpen={() => {}} />);
  expect(face).toContain('data-verdict="partly"');
  expect(face).toContain('aria-label="AI says the sources partly support this wording."');
  expect(face).toMatch(/^<button/);
  const stale = renderToString(<CheckMark check={summary("supports", { outOfDate: true })} busy={false} expanded={false} controls="sm-reveal-v1" onOpen={() => {}} />);
  expect(stale).toContain('data-verdict="stale"');
  const busy = renderToString(<CheckMark check={undefined} busy expanded={false} controls="sm-reveal-v1" onOpen={() => {}} />);
  expect(busy).toContain("sm-ai-busy");
  expect(busy).toContain('aria-label="AI is checking this wording."');
  expect(renderToString(<CheckMark check={undefined} busy={false} expanded={false} controls="sm-reveal-v1" onOpen={() => {}} />)).toBe("");
});

test("M4e-8, K-04: the Check button's face carries the price", () => {
  expect(checkFace(1, false)).toBe("Check · 1 credit");
  expect(checkFace(1, true)).toBe("Check again · 1 credit");
  expect(checkFace(2, false)).toBe("Check · 2 credits");
  expect(CHECK_NOT_ALLOWED).toBe("Only people who can vote can ask for an AI check.");
});

test("M4e-8, K-02, C-02: each source's outcome is one sentence, and one AI couldn't read says people with access can still assess it", () => {
  expect(sourceSentence("supports", null)).toBe("AI says this source supports the wording.");
  expect(sourceSentence("partly", null)).toBe("AI says this source partly supports the wording.");
  expect(sourceSentence("doesnt", null)).toBe("AI says this source doesn’t support the wording.");
  expect(sourceSentence("dead_link", "dead_link")).toBe("The link is dead.");
  expect(sourceSentence("unavailable", null)).toBe("It’s marked unavailable, so AI didn’t read it.");
  const reasons = ["no_link", "not_a_web_address", "address_refused", "too_many_redirects", "blocked", "timeout", "server_error", "http_error", "too_big", "unsupported_kind", "no_text_layer", "sign_in", "preview", "too_little_text", "fetcher_failed", "something_new", null];
  const said = reasons.map((reason) => sourceSentence("not_read", reason));
  for (const each of said) {
    expect(each).toMatch(sentence);
    expect(each.endsWith(" People with access can still assess it.")).toBe(true);
  }
  expect(sourceSentence("not_read", "preview")).toBe("AI could read only a preview, which isn’t enough to judge. People with access can still assess it.");
  for (const outcome of ["not_enough", "quote_dropped"] as const) expect(sourceSentence(outcome, null).endsWith(" People with access can still assess it.")).toBe(true);
});

test("M4e-8, K-02: the panel's closing lines are whole sentences that name the asker, the date, and the model", () => {
  expect(askerSentence("lin.zhao", "2026-12-11T15:00:00.000Z")).toBe("This check was asked for by lin.zhao on Dec 11, 2026.");
  expect(modelSentence("Claude Haiku 5.5")).toBe("The model was Claude Haiku 5.5.");
  expect(JUDGES_ONLY).toBe("AI judges only what each source says, not whether the source is trustworthy.");
  expect(HIDDEN_TEXT).toBe("AI reads all of a page’s text, including text a browser may not show.");
  expect(firstSourcesSentence(10, 12)).toBe("AI checked the first 10 of this wording’s 12 sources.");
  expect(firstSourcesSentence(3, 3)).toBeNull();
});

test("M4e-8, K-04: every answer to Check gets a true sentence, and anything else an honest one", () => {
  expect(checkRefusal({ status: "refused", reason: "already_checking" })).toBe("Someone is already checking this wording. Its result shows beside the evidence meter when it’s done.");
  expect(checkRefusal({ status: "refused", reason: "not_allowed" })).toBe("Only people who can vote can ask for an AI check.");
  expect(checkRefusal({ status: "refused", reason: "short", price: 1, balance: 0 }, true)).toBe("You’re out of AI credits. You can buy more in your account.");
  expect(checkRefusal({ status: "refused", reason: "new_buyer_limit", limit: 235 })).toBe("In the week after your first purchase, you can spend up to 235 bought credits a day. Try again tomorrow.");
  expect(checkRefusal({ status: "queue_refused", job: "j1" })).toBe("Steelman couldn’t start the evidence check, and your credit came back.");
  const answers: Parameters<typeof checkRefusal>[0][] = [
    "unreachable",
    "not_found",
    "invalid",
    { status: "refused", reason: "signed_out" },
    { status: "refused", reason: "no_access" },
    { status: "refused", reason: "board_closed" },
    { status: "refused", reason: "ai_off", offBy: "space" },
    { status: "refused", reason: "version_deleted" },
    { status: "refused", reason: "version_hidden" },
    { status: "refused", reason: "revision_changed" },
    { status: "refused", reason: "no_readable_source" },
    { status: "refused", reason: "already_checked" },
    { status: "refused", reason: "hourly_limit", limit: 20 },
    { status: "refused", reason: "daily_ceiling" },
    { status: "refused", reason: "something_new" } as never,
  ];
  for (const answer of answers) expect(checkRefusal(answer)).toMatch(sentence);
});

const job = (state: JobView["state"], endedReason: string | null = null, step: string | null = null): JobView => ({
  job: "j1",
  kind: "check",
  board: "b1",
  revision: { version: "v1", rev: 1 },
  state,
  step,
  endedReason,
  price: 1,
  createdAt: "2026-12-11T12:00:00.000Z",
  endedAt: state === "queued" || state === "running" ? null : "2026-12-11T12:00:30.000Z",
});

test("M4e-8, K-02: the progress card names the evidence check, its steps, and how it ended", () => {
  expect(jobName("check")).toBe("Evidence check");
  expect(["read", "judge", "save"].map((step) => stepWords("check", step))).toEqual(["Reading the sources", "Checking each source", "Saving the result"]);
  expect(cardLabel(job("running", null, "judge"))).toBe("The evidence check is checking each source.");
  expect(cardLabel(job("queued"))).toBe("The evidence check is waiting to start.");
  expect(waitingSentence("check")).toBe("The evidence check is waiting to start.");
  expect(waitingSentence("test")).toBe("The test job is waiting to start.");
  expect(stopFailedSentence("check")).toBe("Steelman couldn’t stop the evidence check. Try again.");
  expect(outcomeSentence(job("done"))).toBe("The evidence check finished.");
  expect(outcomeSentence(job("failed", "read_nothing"))).toBe("AI couldn’t judge any source, so your credit came back.");
  expect(outcomeSentence(job("failed", "wording_gone"))).toBe("The wording was deleted, so the check wasn’t saved, and your credit came back.");
  for (const reason of ["failed", "refused", "over_cap", "error", "ran_too_long"]) expect(outcomeSentence(job("failed", reason))).toBe("AI couldn’t check this wording, and your credit came back.");
  expect(outcomeSentence(job("stopped", "stopped_by_person"))).toBe("You stopped the evidence check, and your credit came back.");
});

test("M4e-8, K-04: the usage list says why a check's credit came back", () => {
  expect(refundNote("read_nothing")).toBe("AI couldn’t judge any source, so the check cost nothing.");
  expect(refundNote("wording_gone")).toBe("The wording was deleted, so the check wasn’t saved.");
});

// The second reader's fixes (M4e-8).

test("M4e-8, K-02: a check with no verdict says AI couldn't judge any source, since it may have read them, and says the cost once", () => {
  expect(verdictSentence(summary("unread", { sourcesUnread: 0 }))).toBe("AI couldn’t judge any source, so the check cost nothing.");
  expect(outcomeSentence(job("failed", "read_nothing"))).toBe("AI couldn’t judge any source, so your credit came back.");
  expect(refundNote("read_nothing")).toBe("AI couldn’t judge any source, so the check cost nothing.");
  for (const each of [verdictSentence(summary("unread")), outcomeSentence(job("failed", "read_nothing")), refundNote("read_nothing")]) expect(each.match(/cost nothing|credit came back/g)).toHaveLength(1);
});

test("M4e-8, K-04: a check stopped by AI turned off, a hidden wording, or a lost right says so on the progress card and the usage list", () => {
  expect(outcomeSentence(job("failed", "ai_turned_off"))).toBe("AI was turned off while the check ran, so it wasn’t saved, and your credit came back.");
  expect(outcomeSentence(job("failed", "wording_hidden"))).toBe("The wording was hidden while the check ran, so it wasn’t saved, and your credit came back.");
  expect(outcomeSentence(job("failed", "no_longer_allowed"))).toBe("You can no longer ask for checks on this steelman, so the check wasn’t saved, and your credit came back.");
  expect(refundNote("ai_turned_off")).toBe("AI was turned off while the check ran, so it wasn’t saved.");
  expect(refundNote("wording_hidden")).toBe("The wording was hidden while the check ran, so it wasn’t saved.");
  expect(refundNote("no_longer_allowed")).toBe("You can no longer ask for checks on this steelman, so the check wasn’t saved.");
});

test("M4e-8, K-02: a source that timed out is true for a slow page and for a check that ran out of time", () => {
  expect(sourceSentence("not_read", "timeout")).toBe("The site took too long to answer, or the check ran out of time, so AI couldn’t judge it. People with access can still assess it.");
});

test("M4e-8, K-02: the asker's line and the model's are whole sentences, a deleted asker reads as one, and the test model says it isn't real", () => {
  expect(askerSentence("jordan_w", "2026-11-16T15:00:00.000Z")).toBe("This check was asked for by jordan_w on Nov 16, 2026.");
  expect(askerSentence("deleted_account", "2026-11-16T15:00:00.000Z")).toBe("This check was asked for by a deleted account on Nov 16, 2026.");
  expect(modelSentence("anthropic/claude-sonnet-5.5")).toBe("The model was anthropic/claude-sonnet-5.5.");
  expect(modelSentence("fake")).toBe("Steelman’s test model answered, not a real AI model.");
  // A check that read nothing called no model.
  expect(modelSentence("")).toBeNull();
  for (const each of [askerSentence("jordan_w", "2026-11-16T15:00:00.000Z"), askerSentence("deleted_account", "2026-11-16T15:00:00.000Z"), modelSentence("anthropic/claude-sonnet-5.5")!, modelSentence("fake")!, STALE]) expect(each).toMatch(sentence);
});

test("M4e-8, K-02, K-04: the smaller sentences say what is true", () => {
  expect(sourceSentence("not_read", "too_many_redirects")).toBe("The link redirects too many times, so AI couldn’t read it. People with access can still assess it.");
  expect(sourceSentence("not_read", "no_text_layer")).toBe("The file holds no text AI can read. It may be a scanned page. People with access can still assess it.");
  expect(checkRefusal({ status: "refused", reason: "no_readable_source" })).toBe("None of this wording’s first 10 sources has a link AI can read.");
  expect(checkRefusal({ status: "refused", reason: "new_buyer_limit", limit: 235 })).toBe("In the week after your first purchase, you can spend up to 235 bought credits a day. Try again tomorrow.");
  expect(checkRefusal({ status: "refused", reason: "already_checking" })).toBe("Someone is already checking this wording. Its result shows beside the evidence meter when it’s done.");
  expect(STALE).toBe("The wording or its sources changed after this check, so it’s out of date.");
});

test("K-02, K-04: a source left out by the cost cap, and a start past the unpaid jobs' limit, each say why", () => {
  expect(sourceSentence("not_read", "cost")).toContain("The check reached its cost limit, so AI couldn’t judge it.");
  expect(checkRefusal({ status: "refused", reason: "unpaid_limit" })).toBe("Too many of your AI jobs stopped or failed today. Try again tomorrow.");
});
