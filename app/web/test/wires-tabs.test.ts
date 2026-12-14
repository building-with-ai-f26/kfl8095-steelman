import { describe, expect, test } from "vitest";
import { wireLayout } from "../src/board/wires.ts";
import type { Box } from "../src/board/wires.ts";

// M3d-48: on a narrow screen (860 px and below) the side tabs show under the
// question, and the question's line forks into one branch for each tab, with
// a ring at the top of each tab. The chosen tab's line runs straight down to
// its column's header. The prototype's drawLinks draws it
// (docs/prototype/source/steelman-refined.html). Without tabs, the wires are
// as they were.

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

describe("A-01 M-03: the question's line forks to the side tabs (M3d-48)", () => {
  const question = box(10, 20, 355, 150);
  const yes = { id: "yes", head: box(22, 290, 330, 58), rows: [{ id: "a", card: box(60, 380, 280, 80) }] };
  const sides = { top: 230, tabs: [{ id: "yes", x: 100, chosen: true }, { id: "no", x: 280, chosen: false }] };

  test("A-01 M-03: with tabs, one branch and one ring for each tab, halfway between the question and the tab bar", () => {
    const { paths, ports } = wireLayout(question, [yes], true, sides);
    expect(paths.filter((path) => path.to.startsWith("side:"))).toEqual([
      { to: "side:yes", d: "M187.5 170V200H100V230" },
      { to: "side:no", d: "M187.5 170V200H280V230" },
    ]);
    expect(ports.slice(0, 3)).toEqual([
      { x: 187.5, y: 170 },
      { x: 100, y: 230 },
      { x: 280, y: 230 },
    ]);
  });

  test("A-01 M-03: with tabs, one straight line runs down from the chosen tab to its column's header, and the rows are as before", () => {
    const { paths, ports } = wireLayout(question, [yes], true, sides);
    expect(paths.filter((path) => !path.to.startsWith("side:"))).toEqual([
      { to: "option:yes", d: "M100 230V290" },
      { to: "spine:yes", d: "M34 348L34 396" },
      { to: "row:a", d: "M34 396L60 396" },
    ]);
    expect(ports).toEqual([
      { x: 187.5, y: 170 },
      { x: 100, y: 230 },
      { x: 280, y: 230 },
      { x: 100, y: 290 },
      { x: 60, y: 396 },
    ]);
  });

  test("A-01 M-03: choosing the other tab moves the straight line to it, and the branches stay where they are", () => {
    const other = { ...sides, tabs: sides.tabs.map((tab) => ({ ...tab, chosen: tab.id === "no" })) };
    const no = { ...yes, id: "no" };
    const before = wireLayout(question, [yes], true, sides).paths.filter((path) => path.to.startsWith("side:"));
    const { paths } = wireLayout(question, [no], true, other);
    expect(paths.filter((path) => path.to.startsWith("side:"))).toEqual(before);
    expect(paths.find((path) => path.to === "option:no")?.d).toBe("M280 230V290");
  });

  test("A-01 M-03: a tab bar close under the question still forks at least 8 px below it", () => {
    const { paths } = wireLayout(question, [yes], true, { top: 180, tabs: sides.tabs });
    expect(paths.find((path) => path.to === "side:yes")?.d).toBe("M187.5 170V178H100V180");
  });

  test("A-01 M-03: without tabs, the wires are exactly as before", () => {
    const stacked = { id: "no", head: box(22, 900, 330, 58), rows: [] };
    expect(wireLayout(question, [yes, stacked], true, undefined)).toEqual(wireLayout(question, [yes, stacked], true));
    expect(wireLayout(question, [yes, stacked], true).paths.filter((path) => path.to.startsWith("option:"))).toEqual([
      { to: "option:yes", d: "M187.5 170V194H187V290" },
      { to: "option:no", d: "M187.5 170V188H8V883H187V900" },
    ]);
  });
});
