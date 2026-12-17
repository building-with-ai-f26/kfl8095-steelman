import { afterAll, beforeAll, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { provisionServiceLogin } from "../../src/db/service-login.ts";
import { eraseDeletedBoards } from "../../src/deleted-boards.ts";
import { asRole, seedBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// Deleting a steelman with only the rights a deployment has (I-08; migration
// 0038): the service's login deletes, restores, and erases, and neither
// database role may do more than it could before.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3811);
const clock = createFakeClock(new Date("2026-12-17T12:00:00Z"));
const LOGIN = `test_service_login_${ids.itemId().slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
const PASSWORD = "a-password-for-this-test-only";

let app: FastifyInstance;
let service: Db;
beforeAll(async () => {
  await provisionServiceLogin(db.url, { name: LOGIN, password: PASSWORD });
  const url = new URL(db.url);
  url.username = LOGIN;
  url.password = PASSWORD;
  service = createDatabase(url.href);
  app = buildApp({ clock, ids, mode: "test", database: createDatabase(url.href) });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await service?.destroy();
  await db.client.query(`drop role if exists ${LOGIN}`);
});

const call = async (method: "DELETE" | "PUT", url: string, as: string) => (await app.inject({ method, url, headers: { "x-steelman-test-user": as } })).statusCode;
const question = async (board: string) => (await db.client.query("select question from board where id = $1", [board])).rows[0].question;

test("I-08, M-01: the service's own login deletes, restores, and erases a steelman, and the daily run erases one", async () => {
  const now = await seedBoard(db.client, ids);
  expect(await call("DELETE", `/api/boards/${now.board}`, now.ana)).toBe(200);
  expect(await call("PUT", `/api/boards/${now.board}/restore`, now.ana)).toBe(200);
  expect(await call("DELETE", `/api/boards/${now.board}`, now.ana)).toBe(200);
  expect(await call("DELETE", `/api/boards/deleted/${now.board}`, now.ana)).toBe(200);
  expect(await question(now.board)).toBe("");

  const later = await seedBoard(db.client, ids);
  expect(await call("DELETE", `/api/boards/${later.board}`, later.ana)).toBe(200);
  clock.advance(30 * 86_400_000);
  expect(await eraseDeletedBoards({ db: service, clock })).toBe(1);
  expect(await question(later.board)).toBe("");
});

test("I-08, M-07: the deletion role may not mark a steelman as one that can be restored, and the service's role may not remove its rows", async () => {
  const b = await seedBoard(db.client, ids);
  await asRole(db.client, "steelman_account_deletion", () => expect(db.client.query("update board set trashed_at = now() where id = $1", [b.board])).rejects.toThrow(/permission denied/));
  await asRole(db.client, "steelman_app", () => expect(db.client.query("delete from board where id = $1", [b.board])).rejects.toThrow(/permission denied/));
});

test("I-08: a steelman that an account's deletion erased before this migration isn't one that can be restored", async () => {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update board set question = '', deleted_at = now() where id = $1", [b.board]);
  expect(await call("PUT", `/api/boards/${b.board}/restore`, b.ana)).toBe(404);
});
