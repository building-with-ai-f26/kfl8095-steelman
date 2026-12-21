import { describe, expect, test } from "vitest";
import { CHECK_ENDINGS, checkMayBeAsked, checkStanding } from "../src/index.ts";
import type { CheckOutcome } from "../src/index.ts";

// When a wording's check may be asked for again after one that gave no
// verdict (K-02; the builder's decision of December 21). A source's ending
// either stays the same however often AI asks, or may pass with time.
// checkStanding works out how a check stands from its sources, and
// checkMayBeAsked is the one rule that the start of a check and the page's
// button both ask.

const AT = new Date("2026-12-21T12:00:00.000Z");
const LINK = "https://news.example/1";
/** One source a check was given: how it ended, the reason word of one that wasn't read, and how the source stands now. */
const source = (outcome: CheckOutcome, reason: string | null = null, now: { unavailable?: boolean; locator?: string } = {}) => ({ outcome, reason, unavailable: false, locator: LINK, ...now });
const notRead = (reason: string | null) => source("not_read", reason);
/** How a check with no verdict stands, with its wording unchanged unless `currentRev` says so. */
const unread = (sources: ReturnType<typeof source>[], currentRev = 1) => checkStanding({ verdict: "unread", checkedRev: 1, currentRev, at: AT, sources });
const STAYS = Object.keys(CHECK_ENDINGS).filter((ending) => CHECK_ENDINGS[ending] === "stays");

describe("a cause that stays", () => {
  test("K-02: a paywall, a site that refuses, a dead link, a file AI can't read, too little to judge, and a dropped quote stay however often AI asks", () => {
    expect([...STAYS].sort()).toEqual(
      [
        "address_refused",
        "blocked",
        "cost",
        "dead_link",
        "http_error",
        "no_link",
        "no_text_layer",
        "not_a_web_address",
        "not_enough",
        "preview",
        "quote_dropped",
        "sign_in",
        "too_big",
        "too_little_text",
        "too_many_redirects",
        "unavailable",
        "unsupported_kind",
      ].sort(),
    );
  });

  test("K-02: a check whose every source ended that way can't be asked for again while the wording stands", () => {
    const outcomes: readonly string[] = ["dead_link", "not_enough", "quote_dropped", "unavailable"];
    for (const ending of STAYS) {
      const one = outcomes.includes(ending) ? source(ending as CheckOutcome, null, { unavailable: ending === "unavailable" }) : notRead(ending);
      const standing = unread([one]);
      expect(standing, ending).toMatchObject({ outOfDate: false, askAgain: null });
      expect(checkMayBeAsked({ verdict: "unread", ...standing }), ending).toBe(false);
    }
    expect(unread([notRead("preview"), source("dead_link", "dead_link"), source("not_enough")]).askAgain).toBeNull();
  });

  test("K-02: a new revision, or a source it read marked unavailable since, makes it out of date, so it can be asked for at once", () => {
    const edited = unread([notRead("preview")], 2);
    expect(edited).toEqual({ outOfDate: true });
    expect(checkMayBeAsked({ verdict: "unread", ...edited })).toBe(true);
    const marked = unread([source("not_enough", null, { unavailable: true }), source("not_enough")]);
    expect(marked).toEqual({ outOfDate: true });
    expect(checkMayBeAsked({ verdict: "unread", ...marked })).toBe(true);
  });

  test("K-02, C-02: a source that was marked unavailable and no longer is can be read now, so the check can be asked for at once", () => {
    const cleared = unread([source("dead_link", "dead_link"), source("unavailable")]);
    expect(cleared.outOfDate).toBe(false);
    expect("askAgain" in cleared).toBe(false);
    expect(checkMayBeAsked({ verdict: "unread", ...cleared })).toBe(true);
    // A dead link marked unavailable, and cleared again, is still a dead link, and a source with no web link still can't be read.
    expect(unread([source("dead_link", "dead_link")]).askAgain).toBeNull();
    expect(unread([source("dead_link", "dead_link"), source("unavailable", null, { locator: "Chapter 3, page 41" })]).askAgain).toBeNull();
  });
});

test("K-02: a check with a verdict stands as it did: it can't be asked for again until it is out of date, whatever its sources", () => {
  for (const verdict of ["supports", "partly", "doesnt"] as const) {
    const current = checkStanding({ verdict, checkedRev: 1, currentRev: 1, at: AT, sources: [source(verdict), notRead("timeout"), source("unavailable")] });
    expect(current, verdict).toEqual({ outOfDate: false });
    expect(checkMayBeAsked({ verdict, ...current }), verdict).toBe(false);
    const edited = checkStanding({ verdict, checkedRev: 1, currentRev: 2, at: AT, sources: [source(verdict)] });
    expect(checkMayBeAsked({ verdict, ...edited }), verdict).toBe(true);
  }
  expect(checkMayBeAsked(undefined)).toBe(true);
});
