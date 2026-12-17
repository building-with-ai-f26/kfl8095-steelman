import { describe, expect, test } from "vitest";
import { between, wireLayout, wireMoves } from "../src/board/wires.ts";
import type { Box } from "../src/board/wires.ts";

// The builder's note of December 16: "The animation between expanding and
// collapsing a row needs to be smoother." While a row opens or closes, each
// wire is drawn where it ends and played from where it was by a transform, so
// the browser moves it with its card and the page isn't measured on the way.

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const question = box(100, 0, 800, 100);
const column = (id: string, x: number, w: number, tops: number[]) => ({ id, head: box(x, 160, w, 58), rows: tops.map((y, k) => ({ id: `${id}${k}`, card: box(x + 40, y, w - 60, 100) })) });

describe("A-01 M-15: the wires between two layouts", () => {
  const from = wireLayout(question, [column("yes", 0, 480, [250, 400]), column("no", 520, 480, [250, 400])], false);
  const to = wireLayout(question, [column("yes", 0, 700, [320, 600]), column("no", 740, 260, [250, 500])], false);

  test("A-01 M-15: at either end they are that layout's own wires", () => {
    expect(between(from, to, 0)).toEqual(from);
    expect(between(from, to, 1)).toEqual(to);
  });

  test("A-01 M-15: halfway, each wire and its ring are where the same cards halfway there would put them", () => {
    const half = wireLayout(question, [column("yes", 0, 590, [285, 500]), column("no", 630, 370, [250, 450])], false);
    expect(between(from, to, 0.5)).toEqual(half);
  });

  test("A-01 M-15: a settle that passes its mark carries the wires past it too", () => {
    const past = between(from, to, 1.04);
    const card = past.paths.find((path) => path.to === "row:yes0")!;
    expect(card.d).toBe("M12 338.8L40 338.8");
  });

  test("A-01 A-08 M-15: a wire that wasn't there is at its own place from the start, and each ring stays with its own wire", () => {
    const one = wireLayout(question, [column("no", 60, 900, [250, 400])], false);
    const early = between(one, to, 0.5);
    expect(early.paths.map((path) => path.to)).toEqual(to.paths.map((path) => path.to));
    expect(early.paths.find((path) => path.to === "row:yes0")).toEqual(to.paths.find((path) => path.to === "row:yes0"));
const ring = early.ports[early.paths.filter((path) => !path.to.startsWith("spine:")).findIndex((path) => path.to === "row:no0") + 1]!;
    expect(ring.x).toBe(440);
  });

  /** Where a wire's first and last points are drawn once its transform is applied. */
  const drawnEnds = (d: string, transform: string) => {
    const [x = 0, y = 0, sx = 1, sy = 1] = transform.match(/-?[\d.]+/g)!.map(Number);
    let at = [0, 0];
    const points = [...d.matchAll(/([MLHV])([^MLHV]*)/g)].map(([, command, args]) => {
      const numbers = args!.match(/-?[\d.]+/g)!.map(Number);
      at = command === "H" ? [numbers[0]!, at[1]!] : command === "V" ? [at[0]!, numbers[0]!] : numbers;
      return [at[0]! * sx + x, at[1]! * sy + y];
    });
    return [points[0]!, points.at(-1)!];
  };

  test("A-01 M-15: each wire's transform draws its two ends where they were, and only the spines and the question's branches change length", () => {
    const moves = wireMoves(from, to);
    for (const { to: name, d } of to.paths) {
      const was = from.paths.find((path) => path.to === name)!.d;
      const now = drawnEnds(d, moves.get(name)!.wire!);
      drawnEnds(was, "0 0 1 1").forEach((point, k) => point.forEach((value, axis) => expect(now[k]![axis], name).toBeCloseTo(value, 1)));
      if (name.startsWith("row:")) expect(moves.get(name)!.wire).toContain("scale(1, 1)");
    }
  });

  test("A-01 A-08 M-15: a wire that wasn't there has no way to its place, so it fades in", () => {
    const one = wireLayout(question, [column("no", 60, 900, [250, 400])], false);
    expect(wireMoves(one, to).get("row:yes0")).toEqual({ wire: null, ring: null });
  });
});
