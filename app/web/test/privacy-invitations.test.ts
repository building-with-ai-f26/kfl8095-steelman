// The privacy page's lines for invitations by email (H-01, M-07, M3e-1): what
// an invitation keeps, that the owner who invited an address sees its holder's
// username once they open the steelman, and how long an invitation is kept.
// "No one but you sees your email." changes to say so.

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { INVITE_LASTS_DAYS } from "@steelman/shared";
import { Privacy } from "../src/Privacy.tsx";

/** The page's text, as a reader sees it. */
const text = () =>
  renderToString(createElement(Privacy))
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "’")
    .replace(/\s+/g, " ");

test("H-01, M-07: the privacy page says what an invitation by email keeps, who sees what, and for how long", () => {
  const page = text();
  expect(page).toContain("When an owner invites an email address to a steelman, we keep that address, the role it gives, who sent the invitation, and when.");
  expect(page).toContain(
    "No one but you sees your email, unless an owner invites you by it. That owner already knows the address, and once you open the steelman, the owner sees your username on it.",
  );
  expect(page).toContain(
    `We keep an invitation by email for ${INVITE_LASTS_DAYS} days, until that address opens the steelman, or until the owner cancels it, and then we delete it. Deleting your account deletes the invitations you sent and the invitations to your email.`,
  );
  expect(page).not.toMatch(/No one but you sees your email\.\s/);
});

test("H-01, L-07, M-07: the privacy page says Resend sends invitations and what they carry, and how invitation emails are counted", () => {
  const page = text();
  expect(page).toContain("When an owner invites your email address to a steelman, Resend emails you the owner’s username, the steelman’s question, the role, and the steelman’s link.");
  expect(page).toContain(
    "Each time Steelman emails an invitation, it records a hash of that email address and the time, so that one address gets at most 5 invitations an hour. It also records the time alone, so that it sends at most 60 invitations a day.",
  );
});
