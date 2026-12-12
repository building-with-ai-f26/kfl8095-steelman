import { expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { CHECK } from "../../src/runner/check-model.ts";
import { useCheckApi } from "../support/check-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard } from "../runner/check-world.ts";

// A check records, at its start, the version of the check's prompt and model
// it was started for (K-02, M4e-6; runner/check-model.ts). The OpenRouter
// gateway refuses a job started for another version (M4e-4), so a deploy
// that changes the prompt between a check's start and its run never sends
// the old job to the new prompt.

const db = useTestDatabase({ migrated: true });
const api = useCheckApi(db, 6631);
const ids = createSeededIds(6633);

test("M4e-6, K-02: a check started through the route records the check's prompt version", async () => {
  const b = await checkBoard(db.client, api.db, ids, api.clock, ["https://news.example/story-1"]);
  const answer = await api.check(b.board, b.version, 1, b.ben);
  expect(answer.status).toBe(200);
  const row = (await db.client.query("select prompt_version from ai_job where id = $1", [answer.body.job.job])).rows[0];
  expect(row.prompt_version).toBe(CHECK.promptVersion);
});
