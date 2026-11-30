import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import fc from "fast-check";
import { sql } from "kysely";
import type pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { LINK_ROLES } from "@steelman/shared";
import type { Access } from "@steelman/shared";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import * as boards from "../../src/boards.ts";
import * as sharing from "../../src/sharing.ts";
import * as spaces from "../../src/spaces.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// The simulation's check for races with Make public (G-07, G-05, M3d-43;
// plans/architecture.md §8 and §7, point 4; the builder's answer 20 of
// Nov 29). This world is its own, in this file: five people and two spaces.
// Person 0 owns space S, where person 1 is a Member and person 2 an Admin.
// Person 3 owns space T, which stays private, where persons 1 and 2 are
// Admins. Person 4 is in neither, and comes to boards by their links. Each of
// persons 0, 1, and 2 owns one board, made in S while it was private and
// shared with everyone in it.
//
// Random steps make S public or private, start new boards, move boards
// between S, T, and no space, and change a board's general access as its
// Owner. A race step runs one of those writes on one connection and stops it
// part way, holding a row from a second connection: a share waits to remove
// person 4, who came by the link, after it holds its board; a new board waits
// for its maker's account row after it holds its space FOR SHARE; and a move
// waits for the space it goes to after it holds its board. S's visibility
// then changes on another connection, and the held row is let go. After
// every step, one check must always hold, read again from the tables:
//
// - once Make public commits, no board in S that someone other than person 0
//   owns is shared with S, unless its Owner shared it after the commit.
//
// The write in a race step always holds its row before the visibility change
// starts, so the model counts it as before the commit, whichever commits
// first. The check is shown to fail with a planted bug, Make public without
// its board locks, which lists S's boards while a share holds one and so
// misses it. This file has its own copy of the planting helper, because the
// existing files are protected (AGENTS.md rule 9).

interface Code {
  boards: typeof boards;
  sharing: typeof sharing;
  spaces: typeof spaces;
}

type Place = "S" | "T" | null;
type Op =
  | { kind: "share"; board: number; general: Access["general"]; role: Access["linkRole"] }
  | { kind: "new"; person: 1 | 2; space: Place; general: Access["general"] }
  | { kind: "move"; board: number; to: Place };
type Step = { kind: "solo"; op: Op } | { kind: "visibility"; to: "public" | "private" } | { kind: "race"; op: Op; to: "public" | "private" };

const PEOPLE = 5;
/** Board n is owned by person n at first; new boards are added after them. */
const FIRST_BOARDS = 3;
const place = fc.constantFrom<Place>("S", "T", null);
const general = fc.constantFrom<Access["general"]>("invited", "link", "space");
const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("share" as const), board: fc.nat(7), general, role: fc.constantFrom(...LINK_ROLES) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("new" as const), person: fc.constantFrom<1 | 2>(1, 2), space: place, general }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("move" as const), board: fc.nat(7), to: place }) },
);
const visibilityTo = fc.constantFrom<"public" | "private">("public", "private");
const stepArbitrary: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("race" as const), op: opArbitrary, to: visibilityTo }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("solo" as const), op: opArbitrary }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("visibility" as const), to: visibilityTo }) },
);

const NO_BOARD_STAYS_SHARED = "G-07. Once Make public commits, no board in the space that someone other than its Owner owns is shared with it, unless its Owner shared it after the commit";
const STEP_DID_WHAT_IT_ASKED = "G-05. Each write does what it asks, or refuses only for its own reason, and none ends in an error";

class CheckFailed extends Error {}
function check(holds: boolean, rule: string, detail: unknown): void {
  if (!holds) throw new CheckFailed(`${rule}\n${JSON.stringify(detail, null, 2)}`);
}

let worldsMade = 0;

/** A new board in no space can't be shared with one, as New steelman offers no such choice: it starts invited only. */
const generalOf = (op: Extract<Op, { kind: "new" }>): Access["general"] => (op.space === null && op.general === "space" ? "invited" : op.general);

/** What a write answered, with createBoard's refusals as the API gives them, and any other error kept to report. */
type Answer = { status: string; reason?: string } | { status: "error"; error: string };

async function play(code: Code, { db, client, watch }: { db: Db; client: pg.Client; watch: Db }, steps: Step[]): Promise<void> {
  const ids = createSeededIds(++worldsMade * 4303);
  const clock = createFakeClock(new Date(NOON));
  const services = { db, clock };
  const people: string[] = [];
  for (let index = 0; index < PEOPLE; index++) people.push(await addAccount(client, ids, `pr${index}`, { confirmed: true }));
  const S = await addSpace(client, ids, people[0]!, { name: `Race world ${worldsMade}` });
  await addSpaceMember(client, S, people[1]!, "member");
  await addSpaceMember(client, S, people[2]!, "admin");
  const T = await addSpace(client, ids, people[3]!, { name: `Race world ${worldsMade} too` });
  await addSpaceMember(client, T, people[1]!, "admin");
  await addSpaceMember(client, T, people[2]!, "admin");
  const spaceOf = (where: Place) => (where === "S" ? S : where === "T" ? T : null);

  const boardIds: string[] = [];
  const owners: number[] = [];
  for (let index = 0; index < FIRST_BOARDS; index++) {
    boardIds.push(await code.boards.createBoard(db, clock, ids, people[index]!, { question: `Race world ${worldsMade} board ${index}?`, options: ["Yes", "No"], space: S, access: { general: "space", linkRole: "contributor" } }));
    owners.push(index);
  }

  // The model's note: the boards whose Owner shared them with their space, or started them shared, since S last went public.
  const sharedSince = new Set<string>();

  const waiting = async () =>
    Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
  /** Waits until `n` writes wait on a lock, or the write that `settled` watches has finished without waiting. */
  const pausedOrSettled = async (settled: () => boolean, n: number, what: unknown) => {
    for (let tries = 0; !settled() && (await waiting()) < n; tries++) {
      if (tries > 2000) throw new Error(`A race step neither waited on a lock nor finished: ${JSON.stringify(what)}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const boardRow = async (id: string) => (await client.query("select space_id, general_access, link_role from board where id = $1", [id])).rows[0] as { space_id: string | null; general_access: string; link_role: string };
  const visibilityOfS = async () => (await client.query("select visibility from space where id = $1", [S])).rows[0].visibility as string;

  /** The write, started, with what it answers once it finishes, and whether it has. */
  const start = (op: Op) => {
    const run = async (): Promise<Answer> => {
      try {
        if (op.kind === "share") {
          const board = boardIds[op.board % boardIds.length]!;
          return await code.sharing.setAccess(services, board, people[owners[op.board % boardIds.length]!]!, { general: op.general, linkRole: op.role });
        }
        if (op.kind === "move") {
          const board = boardIds[op.board % boardIds.length]!;
          return await code.sharing.setBoardSpace(services, board, people[owners[op.board % boardIds.length]!]!, spaceOf(op.to));
        }
        const where = spaceOf(op.space);
        const made = await code.boards.createBoard(db, clock, ids, people[op.person]!, { question: `Race world ${worldsMade} new board?`, options: ["Yes", "No"], ...(where ? { space: where } : {}), access: { general: generalOf(op), linkRole: "voter" } });
        boardIds.push(made);
        owners.push(op.person);
        return { status: "done" };
      } catch (error) {
        if (error instanceof code.boards.NoSpace) return { status: "refused", reason: "no_space" };
        if (error instanceof code.boards.SpaceAdminsPost) return { status: "refused", reason: "space_admins_post" };
        return { status: "error", error: String(error) };
      }
    };
    let finished = false;
    const answer = run().finally(() => {
      finished = true;
    });
    return { answer, settled: () => finished };
  };

  /** What the write must answer, from the tables and S's visibility just before it started. */
  const expected = async (op: Op): Promise<{ status: string; reason?: string }> => {
    const visibility = await visibilityOfS();
    if (op.kind === "new") {
      if (op.space === "S" && visibility === "public" && op.person === 1) return { status: "refused", reason: "space_admins_post" };
      return { status: "done" };
    }
    const index = op.board % boardIds.length;
    const row = await boardRow(boardIds[index]!);
    if (op.kind === "share") {
      if (row.general_access === op.general && row.link_role === op.role) return { status: "already_done" };
      if (op.general === "space" && row.space_id === null) return { status: "refused", reason: "no_space" };
      return { status: "done" };
    }
    const to = spaceOf(op.to);
    if (row.space_id === to) return { status: "already_done" };
    // Person 0 isn't in T, and a Member moves nothing into a public space.
    if (op.to === "T" && owners[index] === 0) return { status: "refused", reason: "no_space" };
    if (op.to === "S" && visibility === "public" && owners[index] === 1) return { status: "refused", reason: "space_admins_post" };
    return { status: "done" };
  };

  /** The model's note after a write: what its Owner just shared with its space counts as shared since. */
  const noted = async (op: Op, answer: Answer) => {
    if (answer.status !== "done") return;
    if (op.kind === "new") {
      if (generalOf(op) === "space") sharedSince.add(boardIds.at(-1)!);
      return;
    }
    const board = boardIds[op.board % boardIds.length]!;
    if (op.kind === "share") {
      if (op.general === "space") sharedSince.add(board);
      else sharedSince.delete(board);
    }
    // A move leaves a board shared with its old space not shared at all.
    if (op.kind === "move") sharedSince.delete(board);
  };

  const outcome = (step: Step, what: string, answer: Answer, wanted: { status: string; reason?: string }) => {
    const matches = answer.status === wanted.status && ("reason" in answer ? answer.reason : undefined) === wanted.reason;
    check(matches, STEP_DID_WHAT_IT_ASKED, { step, what, answer, wanted });
  };

  const changeVisibility = (to: "public" | "private") => {
    let finished = false;
    const answer = code.spaces.setSpaceVisibility(services, S, people[0]!, to).then(
      (result): Answer => result,
      (error: unknown): Answer => ({ status: "error", error: String(error) }),
    ).finally(() => {
      finished = true;
    });
    return { answer, settled: () => finished };
  };
  const visibilityNoted = async (to: "public" | "private", before: string, answer: Answer, step: Step) => {
    outcome(step, "visibility", answer, { status: before === to ? "already_done" : "done" });
    if (answer.status === "done" && to === "public") sharedSince.clear();
  };

  /** The row a race step holds, so its write stops part way. */
  const holdFor = async (op: Op) => {
    if (op.kind === "share") {
      const board = boardIds[op.board % boardIds.length]!;
      await client.query("insert into board_member (board_id, account_id, role, joined_via, joined_at) values ($1, $2, 'voter', 'link', $3) on conflict do nothing", [board, people[4]!, NOON]);
      await client.query("begin");
      await client.query("select account_id from board_member where board_id = $1 and account_id = $2 for update", [board, people[4]!]);
    } else if (op.kind === "new") {
      await client.query("begin");
      await client.query("select id from account where id = $1 for update", [people[op.person]!]);
    } else {
      await client.query("begin");
      await client.query("select id from space where id = $1 for update", [op.to === "S" ? S : T]);
    }
  };

  const everyone = async (after: Step | "setup") => {
    if ((await visibilityOfS()) !== "public") return;
    const rows = (await client.query(
      "select b.id, b.general_access, bo.account_id as owner from board b join board_member bo on bo.board_id = b.id and bo.role = 'owner' where b.space_id = $1 and b.deleted_at is null order by b.id",
      [S],
    )).rows as { id: string; general_access: string; owner: string }[];
    for (const row of rows) {
      if (row.owner === people[0] || row.general_access !== "space") continue;
      check(sharedSince.has(row.id), NO_BOARD_STAYS_SHARED, { after, board: boardIds.indexOf(row.id), owner: people.indexOf(row.owner), sharedSince: [...sharedSince].map((id) => boardIds.indexOf(id)) });
    }
  };

  await everyone("setup");
  for (const step of steps) {
    if (step.kind === "visibility") {
      const before = await visibilityOfS();
      const change = changeVisibility(step.to);
      await visibilityNoted(step.to, before, await change.answer, step);
    } else if (step.kind === "solo") {
      const wanted = await expected(step.op);
      const write = start(step.op);
      const answer = await write.answer;
      outcome(step, "write", answer, wanted);
      await noted(step.op, answer);
    } else {
      const wanted = await expected(step.op);
      const before = await visibilityOfS();
      await holdFor(step.op);
      let write: ReturnType<typeof start> | undefined;
      let change: ReturnType<typeof changeVisibility> | undefined;
      try {
        write = start(step.op);
        await pausedOrSettled(write.settled, 1, step);
        const writeWaits = !write.settled();
        change = changeVisibility(step.to);
        await pausedOrSettled(change.settled, writeWaits ? 2 : 1, step);
      } finally {
        await client.query("rollback");
      }
      const [answer, changed] = await Promise.all([write.answer, change.answer]);
      // The write held its row before the visibility change started, so it comes first, whichever committed first.
      outcome(step, "write", answer, wanted);
      await noted(step.op, answer);
      await visibilityNoted(step.to, before, changed, step);
    }
    clock.advance(1000);
    await everyone(step);
  }
}

const db = useTestDatabase({ migrated: true });
let kysely: Db;
let watch: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
  // Its own connection, to count the writes waiting on a lock from outside any transaction.
  watch = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
  await watch.destroy();
});

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "../../src");

/** A copy of server/src with one change made in `file`, with the modules this world uses loaded from the copy. */
async function plant(name: string, file: string, from: string, to: string): Promise<{ code: Code; remove(): void }> {
  const directory = join(here, ".planted", `${name}-${randomBytes(3).toString("hex")}`);
  cpSync(source, directory, { recursive: true });
  const target = join(directory, file);
  const text = readFileSync(target, "utf8");
  if (!text.includes(from)) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error(`The planted bug "${name}" no longer fits ${file}: that code has changed shape. Plant it again in the new code.`);
  }
  writeFileSync(target, text.replace(from, to));
  const load = async (module: string) => import(pathToFileURL(join(directory, module)).href);
  const code = { boards: await load("boards.ts"), sharing: await load("sharing.ts"), spaces: await load("spaces.ts") } as Code;
  return { code, remove: () => rmSync(directory, { recursive: true, force: true }) };
}

const REAL: Code = { boards, sharing, spaces };
// Each race step waits on locks, so this runs a twentieth of SIMULATION_RUNS, as fewer and slower sequences.
const RUNS = Math.max(1, Math.round(Number(process.env.SIMULATION_RUNS ?? 300) / 20));

test(`G-07, G-05, M0-5: no board another member owns stays shared with a space that goes public while a share, a new board, or a move runs, over ${RUNS} random sequences`, async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(stepArbitrary, { maxLength: 10 }), async (steps) => {
      await play(REAL, { db: kysely, client: db.client, watch }, steps);
    }),
    { numRuns: RUNS },
  );
}, 600_000);

// Board 1's Owner, a Member, sets it to the link, then shares it with S while S goes public, held after it holds the
// board. S goes private, and a Member's new board starts shared with S while S goes public again. S goes private, and
// board 2, an Admin's, moves to T while S goes public. It moves back into S, and its Owner shares it again after the
// commit, which leaves it shared.
const SEQUENCE: Step[] = [
  { kind: "solo", op: { kind: "share", board: 1, general: "link", role: "voter" } },
  { kind: "race", op: { kind: "share", board: 1, general: "space", role: "voter" }, to: "public" },
  { kind: "visibility", to: "private" },
  { kind: "race", op: { kind: "new", person: 1, space: "S", general: "space" }, to: "public" },
  { kind: "visibility", to: "private" },
  { kind: "race", op: { kind: "move", board: 2, to: "T" }, to: "public" },
  { kind: "solo", op: { kind: "move", board: 2, to: "S" } },
  { kind: "solo", op: { kind: "share", board: 2, general: "space", role: "voter" } },
];

test("G-07, G-05, M0-5: the same sequence holds the check with the real code, so the failure below is the planted bug's", async () => {
  await play(REAL, { db: kysely, client: db.client, watch }, SEQUENCE);
}, 60_000);

test("G-07, G-05, M0-5: a planted Make public without its board locks, which misses a share that holds its board, is caught by the check", async () => {
  const planted = await plant("no-board-locks", "spaces.ts", 'await trx.selectFrom("board").select("id").where("space_id", "=", spaceId).orderBy("id").forNoKeyUpdate().execute();', "");
  try {
    await expect(play(planted.code, { db: kysely, client: db.client, watch }, SEQUENCE)).rejects.toThrow(NO_BOARD_STAYS_SHARED);
  } finally {
    planted.remove();
  }
}, 60_000);
