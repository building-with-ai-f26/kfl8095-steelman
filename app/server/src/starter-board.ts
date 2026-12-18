// Giving each account its starter steelman (M-09; the builder's decision of
// December 17, 2026): its own copy of "Does a hot dog count as a sandwich?"
// (starter-content.ts), private to it, so nobody's first Home is empty.
// Sign-in gives it, as it gives the starting credits (credits.ts).
//
// How a copy is made:
//   1. Once in each service, writeStarterBoard writes the steelman through the
//      app's own writes (createBoard, addArgument, setImportance, and so on),
//      so the change log, the counts, and the order are what those writes
//      leave. It does so in a transaction that is then undone, and the rows
//      are kept in memory. Nothing of it stays in the database.
//   2. Each account gets those rows, with new IDs and the time now, in one
//      transaction of about 30 statements. The database holds a copy to the
//      rules it holds every write to (migrations 0002 and 0005): each line of
//      the change log is saved under its own change number, and everything on
//      the board is stamped with the last one, as if one write had added it.
// Writing it afresh for each account took more than 600 statements and about 300 ms on
// a laptop, which a person signing in would notice. Copying takes about 20 ms.
//
// Eleven shared example people wrote it and voted on it. Like the two stand-ins
// (account.ts), each is an account marked deleted, with no email: it can't
// sign in, and nothing that looks for a person finds it. They are members only
// while the steelman is being written, so no copy lists them, and none of them
// can inherit one.

import { sql } from "kysely";
import type { Clock, IdSource } from "@steelman/shared";
import { createBoard } from "./boards.ts";
import { addComment } from "./comments.ts";
import type { Db } from "./db/database.ts";
import { publishOrderIfDue } from "./order.ts";
import { addSource, citeSource } from "./sources.ts";
import { STARTER, STARTER_PEOPLE, examplePerson } from "./starter-content.ts";
import type { StarterSource } from "./starter-content.ts";
import { setAgreement, setArticulation, setAssessment, setImportance, setStrongest } from "./votes.ts";
import type { Trx, WriteResult } from "./write-path.ts";
import { addArgument, addWording } from "./writing.ts";

/**
 * Gives an account its starter steelman, unless it has had it or is already on a steelman. The note that it was given
 * and the whole copy are saved together or not at all, so a crash leaves neither and the next sign-in tries again.
 * Of calls at once, the first holds the account's row and the others return at once. A deleted or suspended account
 * gets none.
 */
export async function giveStarterBoard({ db, clock, ids }: { db: Db; clock: Clock; ids: IdSource }, account: string): Promise<void> {
  // Every sign-in after the first stops here, having written nothing.
  if (!(await db.selectFrom("account").select("id").where("id", "=", account).where(due).executeTakeFirst())) return;
  const written = await writtenOnce(db);
  const now = clock.now();
  // Saved on their own, in one short statement, so that while one account's copy is being saved another's doesn't wait
  // behind the example people it added (the report of December 17).
  await addExamplePeople(db, now);
  await db.transaction().execute(async (trx) => {
    // Someone signing in never waits long for a copy: past two seconds behind a lock it gives up, and the next sign-in tries.
    await sql`set local lock_timeout = '2s'`.execute(trx);
    // An account whose row another sign-in holds is being given its copy there, so this one returns at once (SKIP LOCKED).
    const claimed = await trx
      .updateTable("account")
      .set({ starter_given: true })
      .where("id", "=", (eb) => eb.selectFrom("account").select("id").where("id", "=", account).where(due).forNoKeyUpdate().skipLocked())
      .returning("id")
      .executeTakeFirst();
    if (!claimed) return;
    const items = Array.from({ length: written.items }, () => ids.itemId());
    const board = ids.boardId();
    const filled = (rows: string) =>
      rows.replaceAll(WRITTEN_AT, now.toISOString()).replace(BLANK, (_blank, what: string, item: string | undefined) => (item !== undefined ? items[Number(item) - 1]! : what === "copy" ? board : account));
    const save = async (table: string, rows: Row[]) => {
      const names = sql.join(Object.keys(rows[0]!).map((column) => sql.ref(column)));
      await sql`insert into ${sql.table(table)} (${names}) select ${names} from jsonb_populate_recordset(null::${sql.table(table)}, ${filled(JSON.stringify(rows))}::jsonb)`.execute(trx);
    };
    let taken = 0;
    const takeNumbersTo = async (seq: number) => {
      await sql`select take_change_number(${board}) from generate_series(1, ${seq - taken})`.execute(trx);
      taken = seq;
    };
    await save("board", [written.board]);
    for (const line of written.log) {
      await takeNumbersTo(line.seq);
      await save("change", [line]);
    }
    await takeNumbersTo(written.lastSeq);
    for (const { table, rows } of written.tables) await save(table, rows);
  });
}

/** Whether an account should get one: never given it, neither deleted nor suspended, and on no steelman. */
const due = sql<boolean>`not starter_given and deleted_at is null and suspended_at is null and not exists (select 1 from board_member where board_member.account_id = account.id)`;

/** The tables a steelman's rows are in, beside its own and its change log, each after those it refers to. A test compares a copy with every table that has a board_id. */
const TABLES = [
  "board_member",
  "option",
  "argument",
  "version",
  "version_revision",
  "source",
  "revision_source",
  "importance_vote",
  "articulation_vote",
  "assessment",
  "case_vote",
  "comment",
  "published_order",
] as const;

type Row = Record<string, unknown>;

/** The steelman's rows, with blanks where each copy has its own IDs, owner, and time. */
interface Written {
  board: Row;
  log: (Row & { seq: number })[];
  tables: { table: (typeof TABLES)[number]; rows: Row[] }[];
  /** The board's change number after the last write. */
  lastSeq: number;
  /** How many IDs each copy needs, beside its own. */
  items: number;
}

// The blanks. Each has the shape of the ID it stands for (shared/src/ids.ts), since the writes check it.
const BLANK_BOARD = "starter-copy";
const BLANK_OWNER = "starter-owner";
const blankItem = (n: number) => `starter-item-${String(n).padStart(7, "0")}`;
const BLANK = /starter-(copy|owner|item-(\d{7}))/g;
/** When the rows say everything happened, as Postgres writes it in JSON under UTC. */
const WRITTEN_AT = "2000-01-01T00:00:00+00:00";

let writing: Promise<Written> | undefined;

/** The rows to copy, written the first time they are asked for and kept while the service runs. The service asks once as it starts (main.ts). */
export function writtenOnce(db: Db): Promise<Written> {
  writing ??= writeAndUndo(db).catch((error: unknown) => {
    // Not kept, so the next call tries again.
    writing = undefined;
    throw error;
  });
  return writing;
}

/** Writes the steelman through the app's own writes, reads every row it left, and undoes it all. */
async function writeAndUndo(db: Db): Promise<Written> {
  class Undo extends Error {}
  let items = 0;
  let written: Omit<Written, "items"> | undefined;
  const at = new Date(WRITTEN_AT);
  await db
    .transaction()
    .execute(async (trx) => {
      await sql`set local timezone = 'UTC'`.execute(trx);
      await addExamplePeople(trx, at);
      await trx.insertInto("account").values({ id: BLANK_OWNER, created_at: at }).execute();
      await writeStarterBoard(trx, { now: () => at }, { boardId: () => BLANK_BOARD, itemId: () => blankItem(++items) }, BLANK_OWNER);
      const read = async (table: string, column = "board_id") =>
        (await sql<{ row: Row }>`select to_jsonb(t) as row from ${sql.table(table)} t where ${sql.ref(column)} = ${BLANK_BOARD}`.execute(trx)).rows.map(({ row }) => row);
      // A copy starts at change number zero and takes its numbers as it is saved.
      const { last_seq: lastSeq, ...board } = (await read("board", "id"))[0]!;
      const log = (await read("change")).map((line) => ({ ...line, seq: Number(line.seq) })).sort((a, b) => a.seq - b.seq);
      const tables: Written["tables"] = [];
      for (const table of TABLES) {
        const rows = await read(table);
        tables.push({ table, rows: rows.map((row) => ("changed_seq" in row ? { ...row, changed_seq: lastSeq } : row)) });
      }
      written = { board, log, tables, lastSeq: Number(lastSeq) };
      throw new Undo();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Undo)) throw error;
    });
  return { ...written!, items };
}

/**
 * The example people, the first time any account needs them, as the first deletion makes its stand-in. Two first copies
 * at once can both pass the check on `id`, and the second then meets the username's unique index, so the insert does
 * nothing on any conflict, not only on `id` (the flake in "ten requests at once", Dec 17). Exported for its test.
 */
export async function addExamplePeople(db: Db | Trx, now: Date): Promise<void> {
  await db
    .insertInto("account")
    .values(STARTER_PEOPLE.map((id) => ({ id, username: id, created_at: now, deleted_at: now })))
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/** Writes the steelman for `owner`, one write at a time, as people would. The example people must be there already. */
export async function writeStarterBoard(trx: Trx, clock: Clock, ids: IdSource, owner: string): Promise<string> {
  const services = { db: trx, clock };
  const board = await createBoard(trx, clock, ids, owner, {
    question: STARTER.question,
    options: STARTER.options.map((option) => option.name),
    access: { general: "invited", linkRole: "contributor" },
  });
  // Members only while they write and vote here.
  await trx.insertInto("board_member").values(STARTER_PEOPLE.map((id) => ({ board_id: board, account_id: id, role: "contributor", joined_via: "invite", joined_at: clock.now() }))).execute();
  const options = await trx.selectFrom("option").select("id").where("board_id", "=", board).orderBy("position").execute();

  /** The sources added so far: one cited again is the same source. */
  const added = new Map<StarterSource, string>();
  for (const [o, option] of STARTER.options.entries()) {
    for (const argument of option.arguments) {
      const argumentId = ids.itemId();
      for (const [w, wording] of argument.wordings.entries()) {
        const author = examplePerson(wording.by);
        const versionId = ids.itemId();
        ok(
          w === 0
            ? await addArgument(services, board, author, { id: argumentId, optionId: options[o]!.id, versionId, wording: wording.text, context: "" })
            : await addWording(services, board, author, argumentId, { id: versionId, wording: wording.text, context: "" }),
        );
        if (wording.evidence) {
          const { source, yes, no } = wording.evidence;
          const known = added.get(source);
          if (known) ok(await citeSource(services, board, author, versionId, known));
          else {
            const sourceId = ids.itemId();
            added.set(source, sourceId);
            ok(await addSource(services, board, author, versionId, { id: sourceId, ...source, backsUp: "", limits: "" }));
          }
          const { rev } = await trx.selectFrom("version").select("current_rev as rev").where("id", "=", versionId).executeTakeFirstOrThrow();
          for (const person of yes) ok(await setAssessment(services, board, examplePerson(person), versionId, { rev, supported: true }));
          for (const person of no) ok(await setAssessment(services, board, examplePerson(person), versionId, { rev, supported: false }));
        }
        for (const person of wording.best?.up ?? []) ok(await setArticulation(services, board, examplePerson(person), versionId, 1));
        for (const person of wording.best?.down ?? []) ok(await setArticulation(services, board, examplePerson(person), versionId, -1));
        for (const comment of wording.comments ?? []) ok(await addComment(services, board, examplePerson(comment.by), { id: ids.itemId(), versionId, body: comment.body }));
      }
      for (const person of argument.important.up) ok(await setImportance(services, board, examplePerson(person), argumentId, 1));
      for (const person of argument.important.down ?? []) ok(await setImportance(services, board, examplePerson(person), argumentId, -1));
    }
    for (const { by, strongest } of option.agree) {
      ok(await setAgreement(services, board, examplePerson(by), options[o]!.id, true));
      ok(await setStrongest(services, board, examplePerson(by), options[o]!.id, strongest));
    }
  }
  await publishOrderIfDue(trx, clock, board);
  await trx.deleteFrom("board_member").where("board_id", "=", board).where("account_id", "in", STARTER_PEOPLE).execute();
  return board;
}

function ok(result: WriteResult): void {
  if (result.status !== "done") throw new Error(`Writing the starter steelman failed: ${JSON.stringify(result)}`);
}
