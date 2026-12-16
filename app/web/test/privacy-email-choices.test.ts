// The privacy page names the two email choices (L-07, M-07, M3e-5): what is
// kept, and where to change them.

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const text = () =>
  renderToString(createElement(Privacy))
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

test("L-07, M-07: the privacy page says it keeps the two email choices and where they are changed", () => {
  const page = text();
  expect(page).toContain("We keep your two email choices, Replies and Closing soon. Both are on until you turn them off.");
  expect(page).toContain(
    "Email notifications are in Your account . Replies emails you once a day when someone replies to your comment, and Closing soon emails you the day before a steelman you took part in closes. Each of these emails has a link that turns its kind off without signing in.",
  );
});
