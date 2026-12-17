import { describe, expect, test } from "vitest";
import { INVITE_LASTS_DAYS } from "@steelman/shared";
import { inviteEmail, mayBecomeLink } from "../../src/email.ts";
import { useSignIn } from "../support/sign-in.ts";
import { useTestDatabase } from "../support/database.ts";

// The second reader's findings on M3e-1 to M3e-4 (H-01, L-07, M-07).
// 1. An invitation 7 days old is gone everywhere, before the daily run deletes
//    it: it isn't listed, inviting the address again makes a new one and sends
//    its email, and its role can't be changed nor can it be cancelled.
// 2. An owner writes the question, so an invitation leaves it out when a mail
//    app could turn any of it into a link.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { seed: 3911 });

const DAY = 86_400_000;

let n = 0;
async function ownerWithBoard() {
  n++;
  const cookie = await api.signedIn(`owner${n}@school.example.edu`, `owner_${n}`);
  const made = await api.request("POST", "/api/boards", { cookie, body: { question: "Should the library open on Sundays?", options: ["Yes", "No"], access: { general: "invited", linkRole: "contributor" } } });
  return { cookie, board: made.body.board as string };
}

describe("an invitation 7 days old is gone everywhere", () => {
  test("H-01: it isn't listed, inviting the address again makes a new invitation and emails it, and it can't be re-roled or cancelled", async () => {
    const owner = await ownerWithBoard();
    const address = `late${n}@example.test`;
    await api.request("POST", `/api/boards/${owner.board}/invites`, { cookie: owner.cookie, body: { email: address, role: "voter" } });
    const old = (await api.request("GET", `/api/boards/${owner.board}/people`, { cookie: owner.cookie })).body.invites[0].id as string;
    api.clock.advance(INVITE_LASTS_DAYS * DAY + 60_000);

    expect((await api.request("GET", `/api/boards/${owner.board}/people`, { cookie: owner.cookie })).body.invites).toEqual([]);
    expect((await api.request("PUT", `/api/boards/${owner.board}/invites/${old}`, { cookie: owner.cookie, body: { role: "editor" } })).status).toBe(404);
    expect((await api.request("DELETE", `/api/boards/${owner.board}/invites/${old}`, { cookie: owner.cookie })).status).toBe(404);

    const sentBefore = api.outbox.filter((sent) => sent.kind === "invite" && sent.to === address).length;
    const again = await api.request("POST", `/api/boards/${owner.board}/invites`, { cookie: owner.cookie, body: { email: address, role: "voter" } });
    expect(again.body).toMatchObject({ status: "done", invitation: "new", email: "sent" });
    expect(api.outbox.filter((sent) => sent.kind === "invite" && sent.to === address)).toHaveLength(sentBefore + 1);
    const listed = (await api.request("GET", `/api/boards/${owner.board}/people`, { cookie: owner.cookie })).body.invites;
    expect(listed).toHaveLength(1);
    expect(listed[0].invitedAt).toBe(api.clock.now().toISOString());
    expect((await db.client.query("select count(*)::int as n from invite where board_id = $1", [owner.board])).rows[0].n).toBe(1);
  });
});

describe("a question that could become a link", () => {
  const LINKS = [
    "Claim your prize at evil.test",
    "Go to https://evil.test now?",
    "Is hxxp-free ftp://files.evil fine?",
    "Visit www.evil",
    "Write to prize@evil.test",
    "See evil．test", // A full-width dot is a dot once normalized.
    "Open mailto:someone",
    "Is EVIL.COM safe?",
  ];
  const PLAIN = ["Question: should the library open on Sundays?", "Is 3.5 hours of homework enough?", "Should we ban phones, e.g. in class?", "Is it worth it...really?"];

  test("H-01, L-07: a question with a scheme, www., an email address, or a bare domain is left out of the invitation", () => {
    for (const question of LINKS) {
      expect(mayBecomeLink(question), question).toBe(true);
      const { text } = inviteEmail({ inviter: "maya_chen", question, role: "voter", link: "https://steelman.test/b/abc" });
      expect(text, question).not.toContain(question);
      expect(text.split("\n")[0]).toBe("maya_chen invited you to a steelman on Steelman. You can vote.");
    }
  });

  test("H-01, L-07: a plain question stays in the invitation", () => {
    for (const question of PLAIN) {
      expect(mayBecomeLink(question), question).toBe(false);
      expect(inviteEmail({ inviter: "maya_chen", question, role: "voter", link: "https://steelman.test/b/abc" }).text).toContain(`“${question}”`);
    }
  });
});
