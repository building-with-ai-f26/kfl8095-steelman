import { expect, test } from "vitest";
import { contextParts } from "../src/board/question-context.ts";

// An address in the context with a name and an "@" before its host
// (I-09; the second reader, December 17) can show one site and go to another:
// "https://google.com@evil.test/x" goes to evil.test. It stays plain text, as
// browsers warn about such addresses (from memory).

test("I-09: an address with a name and an @ before its host stays plain text", () => {
  expect(contextParts("Go to https://google.com@evil.test/x now.")).toEqual([{ text: "Go to https://google.com@evil.test/x now." }]);
  expect(contextParts("https://user:pass@a.test/ and https://b.test/c@d")).toEqual([
    { text: "https://user:pass@a.test/ and " },
    { text: "b.test/c@d", href: "https://b.test/c@d" },
  ]);
});
