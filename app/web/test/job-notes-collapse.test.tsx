// On a phone, the progress card's notes about ended AI jobs collapse into one
// card (K-02, M-15; found on staging on December 16, when two finished drafts'
// notes covered the lower half of a 375 px board). Under 760 px, two or more
// ended jobs show as one card with a count, a chevron that opens the list, and
// an X that closes them all, as Android groups notifications ("2 new
// messages") and Google Drive groups uploads. One ended job keeps its own note,
// with its X beside its name. Running jobs keep their own cards, and the
// screen reader's status line still says every job's sentence. At 760 px and
// wider, nothing changes.

import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountJobs, JobView } from "@steelman/shared";

const answer: { jobs: AccountJobs | null } = { jobs: null };
vi.mock("../src/api.ts", async (actual) => ({ ...(await actual<typeof import("../src/api.ts")>()), readMyJobs: async () => answer.jobs }));

const { JobCard, JobNotes } = await import("../src/jobs/JobCard.tsx");
const { jobStore } = await import("../src/jobs/store.ts");
const { closeAllNotesLabel, hideNotesLabel, notesHeading, outcomeSentence, showNotesLabel } = await import("../src/jobs/words.ts");

const WHOLE = /^[A-Z][^]*\.$/;
const NOW = "2026-12-16T12:05:00.000Z";
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

const job = (id: string, kind: string, state: JobView["state"], step: string | null = null): JobView => ({
  job: id,
  kind,
  board: "b1",
  revision: null,
  state,
  step,
  endedReason: null,
  price: 1,
  createdAt: "2026-12-16T12:00:00.000Z",
  endedAt: state === "queued" || state === "running" ? null : "2026-12-16T12:04:00.000Z",
});
const wording = job("w1", "wording_sketch", "done");
const argument = job("a1", "argument_sketch", "done");
const check = job("c1", "check", "done");
const running = job("r1", "check", "running", "read");

async function draw(width: number, ended: JobView[], going: JobView[] = []): Promise<string> {
  vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query === "(max-width: 759px)" && width < 760, addEventListener() {}, removeEventListener() {} }), setTimeout: () => 0, clearTimeout() {} });
  // The store asks again later while a job runs; here it never does.
  answer.jobs = { running: going, ended, canTest: false, testPrice: 1, balance: 3, now: NOW };
  await jobStore.refresh();
  return renderToString(<JobCard />);
}

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test("K-02, M-15: the collapsed card's heading and its buttons' names count the notes", () => {
  expect(notesHeading(2)).toBe("2 AI notes");
  expect(notesHeading(3)).toBe("3 AI notes");
  expect(showNotesLabel(2)).toBe("Show the 2 notes");
  expect(hideNotesLabel(3)).toBe("Hide the 3 notes");
  expect(closeAllNotesLabel(2)).toBe("Close all 2 notes");
  // The buttons' names are what a screen reader says when they're focused: each is a whole phrase with a verb.
  for (const label of [showNotesLabel(2), hideNotesLabel(2), closeAllNotesLabel(2)]) expect(label).toMatch(/^(Show|Hide|Close) /);
});

test("K-02, M-15: with no ended job, the card shows nothing but its empty status line, at either width", async () => {
  for (const width of [375, 1280]) {
    const html = await draw(width, []);
    expect(count(html, /<section/g)).toBe(0);
    expect(html).toContain('role="status"');
  }
});

test("K-02, M-15: at 375 px, one ended job keeps its own note, with its X beside its name and no empty row", async () => {
  const html = await draw(375, [wording]);
  expect(count(html, /<section/g)).toBe(1);
  expect(html).toContain('aria-label="AI wording"');
  expect(text(html)).toContain(outcomeSentence(wording));
  expect(html).toContain('aria-label="Close the note about the AI wording"');
  expect(html).not.toContain("sm-card-meta");
  expect(html).not.toContain(showNotesLabel(1));
});

for (const ended of [[wording, argument], [wording, argument, check]]) {
  test(`K-02, M-15: at 375 px, ${ended.length} ended jobs become one card, closed, with a count, a chevron, and Close all`, async () => {
    const n = ended.length;
    const html = await draw(375, ended);
    expect(count(html, /<section/g)).toBe(1);
    expect(html).toContain(`aria-label="${notesHeading(n)}"`);
    expect(html).toMatch(new RegExp(`<button[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"`));
    const controls = html.match(/aria-controls="([^"]+)"/)![1]!;
    // The list it controls is there, hidden, so aria-controls always names an element.
    expect(html).toMatch(new RegExp(`<ul[^>]*id="${controls}"[^>]*hidden`));
    expect(html).toContain(`aria-label="${showNotesLabel(n)}"`);
    expect(html).toContain(`aria-label="${closeAllNotesLabel(n)}"`);
    expect(html).toContain('data-tooltip="Close"');
    // The status line still says every job's sentence, once.
    const status = html.match(/<p[^>]*role="status"[^>]*>([^]*?)<\/p>/)![1]!;
    expect(status).toBe(ended.map(outcomeSentence).join(" "));
    // Outside the hidden list, which nobody sees or hears, each sentence is said once: in the status line.
    const shown = html.replace(/<ul[^>]*hidden[^]*?<\/ul>/, "");
    for (const each of ended) expect(text(shown).split(outcomeSentence(each)).length - 1).toBe(1);
  });
}

test("K-02, M-15: opened, the list names each job, says its sentence, and gives each its own X", () => {
  const html = renderToString(<JobNotes jobs={[wording, argument, check]} open listId="notes" onToggle={() => {}} onClose={() => {}} onCloseAll={() => {}} />);
  expect(html).toMatch(/<button[^>]*aria-expanded="true"/);
  expect(html).toContain(`aria-label="${hideNotesLabel(3)}"`);
  expect(html).not.toMatch(/<ul[^>]*hidden/);
  for (const [each, name] of [[wording, "the AI wording"], [argument, "the AI argument"], [check, "the evidence check"]] as const) {
    expect(text(html)).toContain(outcomeSentence(each));
    expect(html).toContain(`aria-label="Close the note about ${name}"`);
  }
  for (const sentence of [wording, argument, check].map(outcomeSentence)) expect(sentence).toMatch(WHOLE);
});

test("K-02, M-15: at 375 px, a running job keeps its own card above the collapsed card", async () => {
  const html = await draw(375, [wording, argument], [running]);
  expect(count(html, /<section/g)).toBe(2);
  expect(html.indexOf('aria-label="Evidence check"')).toBeLessThan(html.indexOf(`aria-label="${notesHeading(2)}"`));
  expect(html).toContain('aria-label="Stop the evidence check"');
  expect(html).toContain("sm-research-steps");
  const status = html.match(/<p[^>]*role="status"[^>]*>([^]*?)<\/p>/)![1]!;
  expect(status).toBe(`The evidence check is reading the sources. ${outcomeSentence(wording)} ${outcomeSentence(argument)}`);
});

test("K-02, M-15: at 1280 px, ended jobs keep a card each, exactly as before", async () => {
  for (const ended of [[wording], [wording, argument], [wording, argument, check]]) {
    const html = await draw(1280, ended);
    expect(count(html, /<section/g)).toBe(ended.length);
    expect(html).not.toContain("aria-expanded");
    expect(count(html, /sm-card-meta/g)).toBe(ended.length);
  }
});
