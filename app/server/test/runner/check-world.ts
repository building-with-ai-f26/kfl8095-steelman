// What the evidence check's tests share (M4e-5, K-02, K-04): a board with AI
// on where Ben, who may vote, has credits; a wording that cites sources with
// the links a test asks for; a fake reader that hands back saved pages; and
// recorded answers for the fake gateway. Nothing here opens a real address or
// calls a model.

import { createHash } from "node:crypto";
import type pg from "pg";
import type { IdSource } from "@steelman/shared";
import type { FakeClock } from "@steelman/shared/testing";
import type { NotReadReason } from "../../src/ai/limits.ts";
import { grantCredits } from "../../src/credits.ts";
import type { Db } from "../../src/db/database.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import type { Gateway, GatewayRequest } from "../../src/runner/gateway.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import type { Reader, ReaderAnswer } from "../../src/runner/reader.ts";
import { NOON, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";

/** A saved page's text: long enough to read, with the quote below in it word for word. */
export const TEXT =
  "The city library asked 2,000 residents about their visits in the spring of 2025. " +
  "Most weekday visitors said they could not come during working hours, and many of them said a Sunday opening would let them borrow books with their children. " +
  "The survey also found that evening hours were popular with students. ";

/** Eight words or more from TEXT, as a model would quote them. */
export const QUOTE = "Most weekday visitors said they could not come during working hours";

export const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The fetcher's answer for a page it read. */
export function readPage(link: string, text = TEXT): ReaderAnswer {
  const bytes = Buffer.byteLength(text);
  return {
    answered: true,
    answer: { read: true, locator: link, finalUrl: link, status: 200, contentType: "text/html", bytes, tries: 1, fetchMs: 5, textChars: text.length, text, textBytes: bytes, cut: false, htmlCut: false, sha256: sha(text) },
  };
}

/** The fetcher's answer for a page it couldn't read. */
export function notRead(link: string, reason: NotReadReason, { tries = 1, status = null }: { tries?: number; status?: number | null } = {}): ReaderAnswer {
  return { answered: true, answer: { read: false, locator: link, reason, detail: "The page wasn't read.", finalUrl: link, status, contentType: "text/html", bytes: 0, tries, fetchMs: 5, textChars: 0 } };
}

/** A fake reader that answers each link from a table, and remembers each link it was asked for. */
export function savedPages(pages: Record<string, ReaderAnswer>, { before }: { before?: (link: string) => Promise<void> } = {}): Reader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async read(link) {
      calls.push(link);
      await before?.(link);
      return pages[link] ?? { answered: false };
    },
  };
}

/** A recorded answer from the model for one source. */
export function said(verdict: string, { quote = QUOTE, costUsd = 0.001 }: { quote?: string; costUsd?: number } = {}): RecordedAnswer {
  return { delayMs: 0, costUsd, outcome: { kind: "answer", output: { verdict, quote, basis: "The survey asks residents about it.", limits: "It covers one city.", answerCut: false } } };
}

/** A gateway that remembers each call, around another one. */
export function counted(inner: Gateway): Gateway & { calls: GatewayRequest[] } {
  const calls: GatewayRequest[] = [];
  return {
    calls,
    call(request) {
      calls.push(request);
      return inner.call(request);
    },
  };
}

export const noSleep = async (): Promise<void> => {};

export interface CheckBoard extends SeededBoard {
  /** The wording's sources, in the order a check takes them. */
  sources: string[];
  /** The link of each source, in the same order. */
  links: string[];
}

/** What one cited source is: a link, a link marked unavailable, or plain text that isn't a web link. */
export type Cited = string | { link: string; unavailable: true } | { text: string };

/**
 * A board with AI on, 5 credits for Ben, and the wording `version` citing one source for each entry, in the order a
 * check takes them (by the source's ID, as the board lists them).
 */
export async function checkBoard(client: pg.Client, appDb: Db, ids: IdSource, clock: FakeClock, cited: Cited[]): Promise<CheckBoard> {
  const b = await seedBoard(client, ids);
  await client.query("update board set ai_on = true where id = $1", [b.board]);
  await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 5, causedBy: null, at: clock.now() }));
  const made: { id: string; entry: Cited }[] = [];
  await write(client, b.board, async (seq) => {
    // The seeded source is cited already. It stays, as the first, when there is at least one entry.
    for (const [index, entry] of cited.entries()) {
      const id = index === 0 ? b.source : ids.itemId();
      const locator = typeof entry === "string" ? entry : "link" in entry ? entry.link : entry.text;
      const unavailable = typeof entry === "object" && "unavailable" in entry;
      if (index === 0) {
        await client.query("update source set locator = $2, unavailable_at = $3, unavailable_by = $4, changed_seq = $5 where id = $1", [id, locator, unavailable ? NOON : null, unavailable ? b.ana : null, seq]);
      } else {
        await client.query(
          `insert into source (id, board_id, name, locator, finding, backs_up, limits, added_by, created_at, unavailable_at, unavailable_by, changed_seq)
           values ($1, $2, $3, $4, '', '', '', $5, $6, $7, $8, $9)`,
          [id, b.board, `Source ${index + 1}`, locator, b.ana, NOON, unavailable ? NOON : null, unavailable ? b.ana : null, seq],
        );
        await client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3)", [b.version, id, b.board]);
      }
      made.push({ id, entry });
    }
  });
  made.sort((x, y) => (x.id < y.id ? -1 : 1));
  const linkOf = (entry: Cited) => (typeof entry === "string" ? entry : "link" in entry ? entry.link : entry.text);
  return { ...b, sources: made.map((source) => source.id), links: made.map((source) => linkOf(source.entry)) };
}

/** Ben starts a check of the wording's revision 1, which spends 1 credit and queues the job. */
export async function queuedCheck(services: JobServices, b: SeededBoard): Promise<string> {
  const started = await startJob(services, { kind: "check", board: b.board, person: b.ben, revision: { version: b.version, rev: 1 } }, () => {});
  if (started.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(started)}`);
  return started.job.job;
}

/** What the database holds about a job and its check. The connection is read at each call, once the file's database exists. */
export function readers(db: { readonly client: pg.Client }) {
  const query = (text: string, values: unknown[]) => db.client.query(text, values);
  return {
    job: async (job: string) => (await query("select state, ended_reason, step, cost_usd, model from ai_job where id = $1", [job])).rows[0],
    refunds: async (job: string): Promise<number> => (await query("select count(*)::int as n from credit_ledger where job_id = $1 and reason = 'refund'", [job])).rows[0].n,
    balance: async (person: string): Promise<number> => (await query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0,
    result: async (job: string) =>
      (await query("select verdict, rev, sources_given, sources_unread, model, prompt_fingerprint from ai_result where job_id = $1", [job])).rows[0] as
        | { verdict: string; rev: number; sources_given: number; sources_unread: number; model: string; prompt_fingerprint: string }
        | undefined,
    resultSources: async (job: string) =>
      (await query("select source_id, snapshot_id, outcome, not_read_reason, quote, basis, limits from ai_result_source where job_id = $1 order by position", [job])).rows as {
        source_id: string;
        snapshot_id: string | null;
        outcome: string;
        not_read_reason: string | null;
        quote: string | null;
        basis: string | null;
        limits: string | null;
      }[],
    snapshots: async (board: string) =>
      (await query("select id, source_id, asked_url, read, not_read_reason, text_hash, text from source_snapshot where board_id = $1 order by id", [board])).rows as {
        id: string;
        source_id: string;
        asked_url: string;
        read: boolean;
        not_read_reason: string | null;
        text_hash: string | null;
        text: string | null;
      }[],
  };
}
