import { expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { draftPromptVersion } from "../../src/runner/draft-model.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// A row's draft records, at its start, the fingerprint of the row draft's
// prompt and model (K-03, M4f-3; runner/draft-model.ts). The drafts'
// OpenRouter gateway refuses a job started for another fingerprint, so a
// deploy that changes the prompt between a draft's start and its run never
// sends the old job to the new prompt.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 6711);
const ids = createSeededIds(6713);

test("M4f-3, K-03: a wording draft started through the route records the row draft's prompt version", async () => {
  const b = await draftBoard(db.client, api, ids, 20);
  const answer = await api.draft(b.board, b.argument, { focus: "" }, b.ben);
  expect(answer.status).toBe(200);
  const row = (await db.client.query("select prompt_version from ai_job where id = $1", [answer.body.job.job])).rows[0];
  expect(row.prompt_version).toBe(draftPromptVersion("wording_draft"));
  expect(row.prompt_version).toMatch(/^wording-draft-[0-9a-f]{16}$/);
});
