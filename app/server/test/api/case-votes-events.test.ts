import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import type { ServerEvent } from "../../src/events.ts";
import { createDatabase } from "../../src/db/database.ts";
import { NOON, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// Server events for the two votes on a side's whole case (B-10, M-07, M5-4):
// vote_agree and vote_strongest, sent as the other votes' are (M2-12,
// server/test/api/server-events.test.ts), with the action name and the
// environment only: no side, no option, no answer, no account.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(4542);
const POSTHOG = { key: "phc_test", host: "https://posthog.invalid" };
const sent: ServerEvent[] = [];
let app: FastifyInstance;
let b: SeededBoard;

beforeAll(async () => {
  app = buildApp({ clock: createFakeClock(new Date(NOON)), ids: createSeededIds(4543), database: createDatabase(db.url), mode: "test", analytics: POSTHOG, sendEvent: async (event) => void sent.push(event) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
  sent.length = 0;
});

const put = async (url: string, body: object) =>
  (await app.inject({ method: "PUT", url, headers: { "x-steelman-test-user": b.ben, "x-steelman-analytics": "on" }, payload: body })).json() as { status: string };
const agree = (option: string, value = true) => put(`/api/boards/${b.board}/options/${option}/agreement`, { agree: value });
const answer = (option: string, strongest: boolean | null) => put(`/api/boards/${b.board}/options/${option}/strongest`, { strongest });
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test("M5-4, B-10, M-07: each saved case vote sends one event that carries only the action name and the environment", async () => {
  expect((await agree(b.yes)).status).toBe("done");
  expect((await answer(b.yes, true)).status).toBe("done");
  expect((await answer(b.yes, false)).status).toBe("done");
  expect((await agree(b.no)).status).toBe("done");
  expect((await agree(b.no, false)).status).toBe("done");
  await settled();

  expect(sent.map((event) => event.event)).toEqual(["vote_agree", "vote_strongest", "vote_strongest", "vote_agree", "vote_agree"]);
  for (const event of sent) {
    expect(Object.keys(event).sort()).toEqual(["api_key", "distinct_id", "event", "properties"]);
    expect(event.properties).toEqual({ environment: "local", source: "service", $process_person_profile: false, $geoip_disable: true });
  }
  // The exact keys and properties above leave no room for an answer; nothing names the person, the steelman, or a side.
  const everything = JSON.stringify(sent);
  for (const secret of [b.ben, "ben", b.board, b.yes, b.no, "Yes"]) expect(everything).not.toContain(secret);
});

test("M5-4, B-10, M-07: a case vote that changes nothing, or is refused, sends nothing", async () => {
  await agree(b.yes);
  await settled();
  sent.length = 0;

  expect((await agree(b.yes)).status).toBe("already_done");
  // Ben doesn't agree with No, so his answer on it is refused.
  expect((await answer(b.no, true)).status).toBe("refused");
  await settled();

  expect(sent).toEqual([]);
});
