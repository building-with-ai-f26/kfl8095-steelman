import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { MarginReportSender } from "../../src/email.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { parseOperatorArgs, runOperator } from "../../src/jobs/operator.ts";
import type { KindNeed, WorkedMarginReport } from "../../src/payments/margin.ts";
import { reportText } from "../../src/payments/margin.ts";
import { LIST_UNREADABLE, watchPrices } from "../../src/payments/price-watch.ts";
import { NO_DECISION, PRICES_HELD, isReportDay, marginDelivery, marginEmail } from "../../src/payments/report-email.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount, seedBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The weekly email to the builder (K-04, M4j-3; plans/build-plan.md, M4j,
// "What the email says"). It puts together the subject, a sentence for each
// decision, the price check's sentences (M4j-2), and the margin report with
// the credits each action needs (M4j-1). The daily job sends it on Mondays
// (UTC), and the operator's `margin-report --email` sends it at once. With no
// address or no Resend key it is printed and not sent. Every sender and every
// list here is fake: nothing reaches Resend or OpenRouter.

const LIST = JSON.parse(readFileSync(join(import.meta.dirname, "..", "payments", "fixtures", "openrouter-models.json"), "utf8")) as { data: { id: string; pricing: Record<string, unknown> }[] };
/** A fetch for OpenRouter's list that answers this copy of the recorded list. */
const listFetch =
  (list: unknown = LIST) =>
  async (): Promise<Response> =>
    new Response(JSON.stringify(list), { status: 200 });

const MONDAY = new Date("2026-12-21T06:00:00Z");
const TUESDAY = new Date("2026-12-22T06:00:00Z");
const BUILDER = "builder@example.test";

/** A sender that keeps what it is asked to send. */
function fakeSender(): MarginReportSender & { sent: { to: string; subject: string; lines: string[] }[] } {
  const sent: { to: string; subject: string; lines: string[] }[] = [];
  return {
    sent,
    async sendMarginReport(to, subject, lines) {
      sent.push({ to, subject, lines: [...lines] });
    },
  };
}

// ── The email's words, from a report put together here ──

const EMPTY: WorkedMarginReport = {
  now: MONDAY,
  days: 7,
  week: [],
  allTime: [],
  needsDays: 30,
  needs: [],
  purchases: { count: 0, cents: 0, feeCents: 0 },
  refunds: { person: { count: 0, cents: 0 }, stripe: { count: 0, cents: 0 }, deletion: { count: 0, cents: 0 } },
  disputes: { count: 0, cents: 0 },
  expiredCredits: 0,
  grantedCredits: 0,
};

const need = (fields: Partial<KindNeed> & Pick<KindNeed, "kind">): KindNeed => ({
  jobs: 34,
  charged: 30,
  meanCostUsd: 0.1,
  loadedCostUsd: 0.1,
  creditsNeeded: 4,
  credits: 10,
  multiple: 9.5,
  ...fields,
});

describe("the weekly email's words", () => {
  test("M4j-3, K-04: a week with nothing to decide has the plain subject, says so, and then gives the report as the command prints it", () => {
    const report = { ...EMPTY, needs: [need({ kind: "wording_draft" }), need({ kind: "check", jobs: 6, loadedCostUsd: null, creditsNeeded: null, multiple: null, credits: 1 })] };
    const email = marginEmail(report, []);
    expect(email.subject).toBe("Steelman's margin report for the week to December 21.");
    expect(email.decisions).toEqual([]);
    expect(email.lines.slice(0, 2)).toEqual([NO_DECISION, PRICES_HELD]);
    expect(NO_DECISION).toBe("Nothing in this week's report needs a decision.");
    expect(PRICES_HELD).toBe("No watched model's list price on OpenRouter moved by more than 10%.");
    expect(email.lines.slice(2)).toEqual(reportText(report));
  });

  test("M4j-3, K-04: a draft at its ceiling under 3 times gives the decision subject and its sentence, and one under its ceiling doesn't", () => {
    const report = { ...EMPTY, needs: [need({ kind: "wording_draft", credits: 20, multiple: 2.6, creditsNeeded: 24 })] };
    const atCeiling = marginEmail(report, [], { ceilingOf: () => 20 });
    expect(atCeiling.subject).toBe("Steelman's margin report needs a decision.");
    expect(atCeiling.decisions).toEqual(["The wording draft costs 20 credits, which is its ceiling, and it brings in only 2.6 times its loaded cost."]);
    expect(atCeiling.lines[0]).toBe(atCeiling.decisions[0]);

    const underCeiling = marginEmail(report, [], { ceilingOf: () => 24 });
    expect(underCeiling.decisions).toEqual([]);
    expect(underCeiling.subject).toBe("Steelman's margin report for the week to December 21.");
  });

  test("M4j-3, K-04: until each action has a band, every price is its own ceiling, so a draft under 3 times asks for a decision", () => {
    const email = marginEmail({ ...EMPTY, needs: [need({ kind: "argument_draft", credits: 10, multiple: 2.9 })] }, []);
    expect(email.decisions).toEqual(["The argument draft costs 10 credits, which is its ceiling, and it brings in only 2.9 times its loaded cost."]);
  });

  test("M4j-3, K-04: a list price moved by 11% gives the decision subject and the price check's sentence", async () => {
    const moved = structuredClone(LIST);
    moved.data.find((entry) => entry.id === "anthropic/claude-opus-5.5")!.pricing.prompt = String((4 * 1.11) / 1_000_000);
    const sentences = await watchPrices({ fetch: listFetch(moved), named: [] });
    const email = marginEmail(EMPTY, sentences);
    expect(email.subject).toBe("Steelman's margin report needs a decision.");
    expect(email.decisions).toEqual(["Claude Opus 5.5's input price on OpenRouter moved from $4.00 to $4.44 a million tokens, which is 11% more."]);
    expect(email.lines).not.toContain(PRICES_HELD);
  });

  test("M4j-3, K-04: a list that can't be read asks for a decision too", () => {
    const email = marginEmail(EMPTY, [LIST_UNREADABLE]);
    expect(email.subject).toBe("Steelman's margin report needs a decision.");
    expect(email.decisions).toEqual([LIST_UNREADABLE]);
  });

  test("M4j-3, K-04: a kind losing money gives the decision subject and one sentence that says so", () => {
    // 1 credit at the cheapest credit's 9.545¢ brings in less than a loaded cost of 11.2¢.
    const report = { ...EMPTY, needs: [need({ kind: "check", credits: 1, loadedCostUsd: 0.112, creditsNeeded: 4, multiple: 0.85 })] };
    const email = marginEmail(report, []);
    expect(email.subject).toBe("Steelman's margin report needs a decision.");
    expect(email.decisions).toEqual(["The evidence check's mean loaded cost of 11.2¢ is more than the 9.55¢ its credit brings in, so each evidence check loses money."]);

    const drafts = marginEmail({ ...EMPTY, needs: [need({ kind: "wording_draft", credits: 10, loadedCostUsd: 1.2, multiple: 0.8 })] }, []);
    expect(drafts.decisions).toEqual(["The wording draft's mean loaded cost of 120.0¢ is more than the 95.45¢ its 10 credits bring in, so each wording draft loses money."]);
  });

  test("M4j-3, K-04: a kind with too few jobs to judge asks for nothing", () => {
    const report = { ...EMPTY, needs: [need({ kind: "check", jobs: 19, loadedCostUsd: null, creditsNeeded: null, multiple: null, credits: 1 })] };
    expect(marginEmail(report, []).decisions).toEqual([]);
  });

  test("M4j-3, K-04: every line of an email with each kind of decision is a whole sentence", async () => {
    const report = {
      ...EMPTY,
      needs: [need({ kind: "wording_draft", multiple: 2.6 }), need({ kind: "check", credits: 1, loadedCostUsd: 0.2, multiple: 0.5 })],
    };
    const email = marginEmail(report, [LIST_UNREADABLE, "GPT-6 Luna isn't on OpenRouter's list of models, so its price wasn't checked."]);
    expect(email.decisions).toHaveLength(4);
    for (const line of [email.subject, ...email.lines]) expect(line, line).toMatch(/^[A-Z0-9][^]*\.$/);
  });
});

describe("where the email goes", () => {
  test("M4j-3, K-04: the report day is Monday in UTC", () => {
    expect(isReportDay(MONDAY)).toBe(true);
    expect(isReportDay(TUESDAY)).toBe(false);
    // Late on Sunday in New York is already Monday in UTC.
    expect(isReportDay(new Date("2026-12-21T02:00:00Z"))).toBe(true);
    expect(isReportDay(new Date("2026-12-20T23:59:59Z"))).toBe(false);
  });

  test("M4j-3, K-04: with MARGIN_REPORT_TO, the Resend key, or the sender missing, there is nowhere to send it, and Resend is never asked", async () => {
    const calls: unknown[] = [];
    const fetch = async (...args: unknown[]) => {
      calls.push(args);
      return new Response("{}", { status: 200 });
    };
    const full = { MARGIN_REPORT_TO: BUILDER, RESEND_API_KEY: "re_test", EMAIL_FROM: "Steelman <reports@steelman-argument.test>" };
    for (const missing of ["MARGIN_REPORT_TO", "RESEND_API_KEY", "EMAIL_FROM"] as const) {
      expect(marginDelivery({ ...full, [missing]: "" }, fetch), missing).toBeNull();
      expect(marginDelivery({ ...full, [missing]: undefined }, fetch), missing).toBeNull();
    }
    expect(calls).toEqual([]);
  });

  test("M4j-3, K-04: with all three set, the email goes through Resend to that address, with the subject and the lines as its text", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), init: init! });
      return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
    };
    const delivery = marginDelivery({ MARGIN_REPORT_TO: ` ${BUILDER} `, RESEND_API_KEY: "re_test\n", EMAIL_FROM: "Steelman <reports@steelman-argument.test>" }, fetch);
    expect(delivery?.to).toBe(BUILDER);
    await delivery!.sender.sendMarginReport(delivery!.to, "Steelman's margin report needs a decision.", ["First sentence.", "Second sentence."]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.resend.com/emails");
    expect(new Headers(sent[0]!.init.headers).get("authorization")).toBe("Bearer re_test");
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({
      from: "Steelman <reports@steelman-argument.test>",
      to: [BUILDER],
      subject: "Steelman's margin report needs a decision.",
      text: "First sentence.\n\nSecond sentence.\n",
    });
  });

  test("M4j-3, K-04: a refusal from Resend is an error that doesn't name the address", async () => {
    const delivery = marginDelivery({ MARGIN_REPORT_TO: BUILDER, RESEND_API_KEY: "re_test", EMAIL_FROM: "x@y.test" }, async () => new Response("{}", { status: 422 }));
    const failure = await delivery!.sender.sendMarginReport(BUILDER, "Subject.", ["Line."]).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(failure).toBe("Resend refused the margin report's email: 422");
  });
});

// ── The daily job and the operator command, over a database ──

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(4903);
let appDb: Db;
let people: { ids: string[]; usernames: string[]; emails: string[] };

beforeAll(async () => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);

  const seeded = await seedBoard(db.client, ids);
  const ada = await addAccount(db.client, ids, "me_ada", { confirmed: true });
  const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> => appDb.transaction().execute(work);
  const at = new Date("2026-12-15T12:00:00Z");
  await asApp((trx) => grantCredits(trx, { account: ada, amount: 100, causedBy: null, at }));
  // 20 evidence checks that each cost 20¢, so the check loses money and the email asks for a decision.
  for (let i = 0; i < 20; i++) {
    const id = ids.itemId();
    await asApp(async (trx) => {
      await trx.insertInto("ai_job").values({ id, kind: "check", board_id: seeded.board, asked_by: ada, price: 1, price_version: "m4j-3-test", cost_cap_usd: 1, state: "queued", created_at: at }).execute();
      const spent = await spendCredits(trx, { account: ada, price: 1, job: id, at });
      if (spent.status !== "spent") throw new Error("The test's spend came up short");
      await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).execute();
      await trx.updateTable("ai_job").set({ state: "done", cost_usd: 0.2, ended_at: at }).where("id", "=", id).execute();
    });
  }
  const accounts = (await db.client.query("select id, username, email from account where id = any($1)", [[seeded.ana, seeded.ben, ada]])).rows;
  people = {
    ids: accounts.map((row) => row.id as string),
    usernames: accounts.map((row) => row.username as string),
    emails: accounts.map((row) => row.email as string | null).filter((email): email is string => email !== null),
  };
});
afterAll(async () => {
  await appDb.destroy();
});

describe("the daily job sends it on Mondays", () => {
  test("M4j-3, K-04: the daily job sends one email on a Monday, with the decision about the losing check, and none on a Tuesday", async () => {
    const sender = fakeSender();
    const options = { marginEmail: { fetch: listFetch(), delivery: { to: BUILDER, sender }, print: () => expect.fail("Nothing is printed when it can be sent.") } };

    const monday = await dailyRun(appDb, createFakeClock(MONDAY), undefined, options);
    expect(monday.marginEmail).toBe("sent");
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.to).toBe(BUILDER);
    expect(sender.sent[0]!.subject).toBe("Steelman's margin report needs a decision.");
    expect(sender.sent[0]!.lines[0]).toBe("The evidence check's mean loaded cost of 21.1¢ is more than the 9.55¢ its credit brings in, so each evidence check loses money.");
    expect(sender.sent[0]!.lines).toContain(PRICES_HELD);
    expect(sender.sent[0]!.lines).toContain("In the 30 days to December 21, 20 evidence checks had a loaded cost of 21.1¢, so the rule needs 7 credits, and they cost 1, which is 0.5 times the loaded cost.");

    const tuesday = await dailyRun(appDb, createFakeClock(TUESDAY), undefined, options);
    expect(tuesday.marginEmail).toBe("not_today");
    expect(sender.sent).toHaveLength(1);
  });

  test("M4j-3, K-04: with no address the daily job prints the email to the log and sends nothing", async () => {
    const printed: string[] = [];
    const result = await dailyRun(appDb, createFakeClock(MONDAY), undefined, { marginEmail: { fetch: listFetch(), delivery: null, print: (line) => printed.push(line) } });
    expect(result.marginEmail).toBe("printed");
    const log = printed.join("\n");
    expect(log).toContain("Steelman's margin report needs a decision.");
    expect(log).toContain("each evidence check loses money.");
  });

  test("M4j-3, K-04: a refusal from Resend doesn't stop the daily job, which says the email failed", async () => {
    const printed: string[] = [];
    const sender: MarginReportSender = {
      async sendMarginReport() {
        throw new Error("Resend refused the margin report's email: 500");
      },
    };
    const result = await dailyRun(appDb, createFakeClock(MONDAY), undefined, { marginEmail: { fetch: listFetch(), delivery: { to: BUILDER, sender }, print: (line) => printed.push(line) } });
    expect(result.marginEmail).toBe("failed");
    expect(result.creditsExpired).toBe(0);
    expect(printed.join("\n")).not.toContain(BUILDER);
  });

  test("M4j-3, K-04: a daily job given nothing for the email sends nothing, as before", async () => {
    expect((await dailyRun(appDb, createFakeClock(MONDAY))).marginEmail).toBe("not_set_up");
  });

  test("M4j-3, K-04: the email names no person: no username, account ID, or email of the test's people appears in it", async () => {
    const sender = fakeSender();
    await dailyRun(appDb, createFakeClock(MONDAY), undefined, { marginEmail: { fetch: listFetch(), delivery: { to: BUILDER, sender }, print: () => {} } });
    const text = [sender.sent[0]!.subject, ...sender.sent[0]!.lines].join("\n");
    expect(people.ids.length).toBe(3);
    for (const word of [...people.ids, ...people.usernames, ...people.emails]) expect(text, word).not.toContain(word);
  });
});

describe("the operator's margin-report --email", () => {
  test("M4j-3, K-04: margin-report takes --email and no other word", () => {
    expect(parseOperatorArgs(["margin-report", "--email"])).toEqual({ command: "margin-report", email: true });
    expect(parseOperatorArgs([" margin-report ", " --email "])).toEqual({ command: "margin-report", email: true });
    expect(parseOperatorArgs(["margin-report"])).toEqual({ command: "margin-report" });
    for (const args of [["margin-report", "--mail"], ["margin-report", "--email", "extra"], ["margin-report", "email"], ["check-report", "--email"]]) {
      expect(parseOperatorArgs(args), JSON.stringify(args)).toEqual({ error: expect.stringContaining("margin-report --email") });
    }
  });

  test("M4j-3, K-04: margin-report --email sends the email at once, on any day, and prints it with a sentence that says it was sent", async () => {
    const sender = fakeSender();
    const done = await runOperator(appDb, createFakeClock(TUESDAY), { command: "margin-report", email: true }, { marginEmail: { fetch: listFetch(), delivery: { to: BUILDER, sender } } });
    expect(done.ok).toBe(true);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.subject).toBe("Steelman's margin report needs a decision.");
    const lines = done.sentence.split("\n");
    expect(lines.slice(0, -1)).toEqual([sender.sent[0]!.subject, ...sender.sent[0]!.lines]);
    expect(lines.at(-1)).toBe("Steelman emailed this report to the builder.");
    expect(done.sentence).not.toContain(BUILDER);
  });

  test("M4j-3, K-04: margin-report --email with nowhere to send it prints the email and says why", async () => {
    const printed = await runOperator(appDb, createFakeClock(TUESDAY), { command: "margin-report", email: true }, { marginEmail: { fetch: listFetch(), delivery: null } });
    expect(printed.ok).toBe(true);
    expect(printed.sentence).toContain("Steelman's margin report needs a decision.");
    expect(printed.sentence.split("\n").at(-1)).toBe("MARGIN_REPORT_TO, RESEND_API_KEY, or EMAIL_FROM isn't set, so Steelman printed this report here and didn't email it.");
  });

  test("M4j-3, K-04: margin-report --email that Resend refuses fails, and says so without the address", async () => {
    const sender: MarginReportSender = {
      async sendMarginReport() {
        throw new Error("Resend refused the margin report's email: 500");
      },
    };
    const failed = await runOperator(appDb, createFakeClock(TUESDAY), { command: "margin-report", email: true }, { marginEmail: { fetch: listFetch(), delivery: { to: BUILDER, sender } } });
    expect(failed.ok).toBe(false);
    expect(failed.sentence.split("\n").at(-1)).toBe("Resend refused the margin report's email, so it wasn't sent.");
    expect(failed.sentence).not.toContain(BUILDER);
  });
});
