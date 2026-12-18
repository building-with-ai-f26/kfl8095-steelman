import { expect, test } from "vitest";
import { contextParts } from "../src/board/question-context.ts";

// The context's links, after the second reader of December 17 (I-09): an
// address with brackets in its path, as Wikipedia's disambiguation pages
// have, links whole, while a bracket or full stop that ends the sentence
// stays outside.

test("I-09: a Wikipedia address with brackets in its path links whole", () => {
  expect(contextParts("Read https://en.wikipedia.org/wiki/Straw_man_(disambiguation) first.")).toEqual([
    { text: "Read " },
    { text: "en.wikipedia.org/wiki/Straw_man_(disambiguation)", href: "https://en.wikipedia.org/wiki/Straw_man_(disambiguation)" },
    { text: " first." },
  ]);
});

test("I-09: the bracket and full stop that end a sentence stay outside a link that has its own brackets", () => {
  expect(contextParts("(See https://en.wikipedia.org/wiki/Straw_man_(disambiguation).)")).toEqual([
    { text: "(See " },
    { text: "en.wikipedia.org/wiki/Straw_man_(disambiguation)", href: "https://en.wikipedia.org/wiki/Straw_man_(disambiguation)" },
    { text: ".)" },
  ]);
  expect(contextParts("(see https://a.test/x).")).toEqual([{ text: "(see " }, { text: "a.test/x", href: "https://a.test/x" }, { text: ")." }]);
});
