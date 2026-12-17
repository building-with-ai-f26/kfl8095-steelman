import { expect, test } from "vitest";
import { CLAIMS, SIDES, WORDINGS, crossings, place, score, stills, times } from "../src/firstPage/story.ts";
import { readLink } from "../src/links.ts";

const order = (items: readonly { id: string; votes: number; pace: number }[], u: number) => {
  const when = crossings(items);
  return items.map((item, i) => ({ id: item.id, at: place(when, items.length, i, u) })).sort((a, b) => a.at - b.at).map((item) => item.id);
};

test("M6-3, L-10: the votes end with the most voted at the front, and start in the order written", () => {
  for (const items of [...SIDES.map((side) => side.args), WORDINGS]) {
    expect(order(items, 0)).toEqual(items.map((item) => item.id));
    expect(order(items, 1)).toEqual([...items].sort((a, b) => b.votes - a.votes).map((item) => item.id));
    expect(order(items, 1)).not.toEqual(order(items, 0));
  }
});

test("M6-3, L-10: at every moment, whoever is in front has at least as many votes, but for the moment they trade places", () => {
  for (const items of [...SIDES.map((side) => side.args), WORDINGS]) {
    const when = crossings(items);
    for (let u = 0; u <= 1; u += 0.01) {
      if (when.flat().some((at) => Math.abs(u - at) < 0.06)) continue;
      const votes = order(items, u).map((id) => Math.floor(score(items.find((item) => item.id === id)!, u)));
      expect(votes, `at ${u.toFixed(2)}`).toEqual([...votes].sort((a, b) => b - a));
    }
  }
});

test("M6-3, L-10: the source supports the claim that leads its side, and not the other claim", () => {
  expect(CLAIMS[0].text).toBe(SIDES[0].args.find((each) => each.best)!.best);
  expect(CLAIMS[0].yes.votes).toBeGreaterThan(CLAIMS[0].no.votes);
  expect(CLAIMS[1].yes.votes).toBeLessThan(CLAIMS[1].no.votes);
});

test("M6-3, L-10: each step of the story starts after the one before it, and the still pictures stand between steps", () => {
  for (const phone of [false, true]) {
    const t = times(phone);
    const steps = [t.markOut, t.together, t.purposeOut, t.board, t.rank, t.turn, t.word, t.tilt, t.weigh, t.back, ...(phone ? [t.swap] : []), t.end];
    for (const [i, step] of steps.entries()) {
      expect(step[1]).toBeGreaterThan(step[0]);
      if (i > 0) expect(step[0]).toBeGreaterThanOrEqual(steps[i - 1]![0]);
    }
    expect(t.last).toBeGreaterThanOrEqual(t.end[1]);
    for (const at of stills(phone)) for (const step of [t.rank, t.turn, t.word, t.tilt, t.weigh, t.back, t.swap]) expect(at > step[0] && at < step[1], `${at}`).toBe(false);
  }
});

test("M6-2, L-10: /sign-in is the sign-in card's own address", () => {
  expect(readLink("/sign-in")).toEqual({ kind: "sign-in" });
  expect(readLink("/sign-in/")).toEqual({ kind: "sign-in" });
});
