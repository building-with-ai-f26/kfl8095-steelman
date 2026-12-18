import { expect, test } from "vitest";
import { instructionParts } from "../src/board/instructions.ts";

// A steelman's instructions (I-09, M7-2) are plain text: each http or https address in them becomes a link, shown
// without its "https://", as Slack and GitHub link addresses in plain fields. Nothing else becomes a link, and the
// sentence's own full stop after an address stays outside it.

test("I-09: an address becomes a link shown without https://, and its full stop stays in the text", () => {
  expect(instructionParts("Link to the reading: https://example.edu/urbs210/reading-week-6.")).toEqual([
    { text: "Link to the reading: " },
    { text: "example.edu/urbs210/reading-week-6", href: "https://example.edu/urbs210/reading-week-6" },
    { text: "." },
  ]);
});

test("I-09: http and https both link; other schemes, bare names, and text in brackets around an address don't", () => {
  expect(instructionParts("See http://a.test/x and (https://b.test/y), not javascript:alert(1) or example.edu.")).toEqual([
    { text: "See " },
    { text: "a.test/x", href: "http://a.test/x" },
    { text: " and (" },
    { text: "b.test/y", href: "https://b.test/y" },
    { text: "), not javascript:alert(1) or example.edu." },
  ]);
});

test("I-09: line breaks stay in the text, and text with no address is one part", () => {
  expect(instructionParts("Read chapter 3.\n\nBring a source.")).toEqual([{ text: "Read chapter 3.\n\nBring a source." }]);
  expect(instructionParts("")).toEqual([]);
});
