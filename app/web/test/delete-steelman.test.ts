// Deleting a steelman (I-08), as pure words and links: where Recently deleted
// is, how long each has left, how an AI job on a deleted steelman says it
// ended, and what the two privacy pages say about it.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { DELETED_STEELMAN_KEPT_DAYS } from "@steelman/shared";
import type { JobView } from "@steelman/shared";
import { daysLeft } from "../src/DeleteSteelman.tsx";
import { outcomeSentence, refundNote } from "../src/jobs/words.ts";
import { DELETED_PATH, readLink } from "../src/links.ts";
import { Privacy } from "../src/Privacy.tsx";

test("I-08: Recently deleted has its own address", () => {
  expect(readLink(DELETED_PATH)).toEqual({ kind: "deleted" });
  expect(readLink("/deleted/")).toEqual({ kind: "deleted" });
  expect(readLink("/deleted/more")).toEqual({ kind: "home" });
});

test("I-08: each says how many days it has left, and never none", () => {
  const now = "2026-12-17T12:00:00.000Z";
  const after = (hours: number) => new Date(Date.parse(now) + hours * 3_600_000).toISOString();
  expect(daysLeft(after(30 * 24), now)).toBe("30 days left");
  expect(daysLeft(after(29 * 24 + 1), now)).toBe("30 days left");
  expect(daysLeft(after(24), now)).toBe("1 day left");
  expect(daysLeft(after(0.2), now)).toBe("1 day left");
  expect(daysLeft(after(-1), now)).toBe("1 day left");
});

test("I-08, K-04: a job that a deletion stopped says the steelman was deleted, not that AI was turned off", () => {
  const job = (kind: string, price = 1) => ({ job: "j", kind, state: "cancelled", endedReason: "steelman_deleted", price, step: null }) as unknown as JobView;
  expect(outcomeSentence(job("check"))).toBe("The steelman was deleted, so the check wasn’t saved, and your credit came back.");
  for (const kind of ["wording_draft", "wording_sketch"]) expect(outcomeSentence(job(kind, 2))).toBe("The steelman was deleted, so AI’s wording wasn’t posted, and your 2 credits came back.");
  for (const kind of ["argument_draft", "argument_sketch"]) expect(outcomeSentence(job(kind, 2))).toBe("The steelman was deleted, so AI’s argument wasn’t posted, and your 2 credits came back.");
  expect(outcomeSentence(job("test"))).toBe("The steelman was deleted, so the test job stopped, and your credit came back.");
  for (const kind of ["check", "wording_draft", "argument_draft", undefined]) expect(refundNote("steelman_deleted", kind)).toBe("The steelman was deleted, so the AI job stopped.");
});

/** The page's text, as a reader sees it, with curly apostrophes made straight. */
const plain = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/\s+/g, " ");
const SENTENCES = [
  "The owner of a steelman can delete it, and then nobody can open it.",
  `We keep a deleted steelman for ${DELETED_STEELMAN_KEPT_DAYS} days so that its owner can restore it, and then we erase what everyone wrote on it.`,
  "After that, we keep only a record of who did what on it and when, and of what the AI jobs on it cost, with none of its words.",
  "If you delete your account, we erase your deleted steelmen right away.",
];
/** How long a backup keeps it, as Terraform sets it (privacy-periods.test.ts reads the same for the app's page). */
async function backupSentences(): Promise<string[]> {
  const terraform = await readFile(join(import.meta.dirname, "..", "..", "..", "infra", "modules", "steelman", "main.tf"), "utf8");
  const setting = (key: string) => Number(new RegExp(`\\b${key}\\s*=\\s*(\\d+)`).exec(terraform)![1]);
  return [
    `We keep daily backups of the database for ${setting("retained_backups")} days and weekly backups for ${setting("num_newer_versions")} weeks.`,
    "Something deleted stays in a backup until it expires.",
    `The database can also be restored to any moment in the last ${setting("transaction_log_retention_days")} days.`,
  ];
}

test("I-08, M-07: both privacy pages say what deleting a steelman does, when it is erased, what stays, and how long backups keep it, in whole sentences", async () => {
  const pages = [plain(renderToString(createElement(Privacy))), plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"))];
  for (const text of pages) {
    for (const sentence of [...SENTENCES, ...(await backupSentences())]) {
      expect(sentence).toMatch(/^[A-Z][^.?!]*[a-z]\.$/);
      expect(text).toContain(sentence);
    }
  }
  expect(pages[0]).toContain("A deleted steelman can also stay longer on our test site.");
});
