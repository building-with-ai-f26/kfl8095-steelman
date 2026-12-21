// The AI mark (K-01, K-03, J-02, M4f-5; the M4f backlog's choices): a wording
// whose first revision an AI job wrote, and that its author hasn't edited,
// carries the mark. The board's answers send it as `ai` on the wording's row
// (read.ts), History marks the draft's addition and its first edit
// (history.ts), and only a marked wording may be hidden as "AI draft"
// (moderation.ts). The mark says who wrote what, so it goes to every reader,
// whatever their own AI switch.
//
// Everything in it comes from the job's own columns: its kind, its model, when
// it was asked for, and `draft_counts`, which the runner records as numbers
// (M4f-2): `wordings`, `sources`, and `sourcesRead`. The model writes none of
// it, so a page can't put words into the hover.

import { sql } from "kysely";
import type { DraftCounts, VersionAi } from "@steelman/shared";
import type { Trx } from "./write-path.ts";

/**
 * The display names of the models a job may record, as OpenRouter names them (server/src/ai/model.ts MODELS, which the
 * running service may not import; a test keeps the two the same). The fake model says it is Steelman's own, so a fake
 * draft on staging isn't taken for a real one. OpenRouter may record a model with a date or a variant after its ID
 * ("anthropic/claude-haiku-5.5-20261101", "…:thinking"), which still names it. Any other model is called "AI", so a
 * hint never starts with a raw lowercase ID.
 */
const MODEL_NAMES: Record<string, string> = {
  fake: "Steelman’s test model",
  "anthropic/claude-opus-5.5": "Claude Opus 5.5",
  "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5",
  "anthropic/claude-haiku-5.5": "Claude Haiku 5.5",
  "openai/gpt-6.1-terra": "GPT-6.1 Terra",
  "openai/gpt-6-luna": "GPT-6 Luna",
  "google/gemini-4-hydrogen": "Gemini 4 Hydrogen",
};

/** What may follow a known model's ID and still name it: a date ("-20261101") or a variant (":thinking"), or both. */
const DATED_OR_VARIANT = /^(?:-\d{8})?(?::[a-z0-9-]+)?$/u;

export function modelName(model: string | null): string {
  if (model === null || model === "") return "AI";
  for (const [id, name] of Object.entries(MODEL_NAMES)) {
    if (model.startsWith(id) && DATED_OR_VARIANT.test(model.slice(id.length))) return name;
  }
  return "AI";
}

/** A count from `draft_counts`, which the database keeps as JSON: a whole number of at least 0, or 0. */
const count = (counts: Record<string, unknown> | null, key: keyof DraftCounts | "pagesRead"): number => {
  const value = counts?.[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
};

/** The mark from the origin job's columns, as read.ts selects them. */
export function aiMarkOf(job: { kind: string; model: string | null; createdAt: Date; counts: Record<string, unknown> | null }): VersionAi {
  return {
    kind: job.kind,
    model: modelName(job.model),
    at: job.createdAt.toISOString(),
    counts: {
      wordings: count(job.counts, "wordings"),
      sources: count(job.counts, "sources"),
      sourcesRead: count(job.counts, "sourcesRead"),
      // A draft that searched (M4f-8) carries its search counts; one from before keeps the counts it had (M4f-9). An
      // argument draft records the pages it read as `pagesRead`, all of them new (M4g-5).
      ...(job.counts !== null && "searches" in job.counts
        ? {
            searches: count(job.counts, "searches"),
            newPagesRead: count(job.counts, job.kind === "argument_draft" ? "pagesRead" : "newPagesRead"),
            // How many new pages the model cited before its check, where the job counted them (M4f-9).
            ...("citations" in job.counts ? { citations: count(job.counts, "citations") } : {}),
            citationsKept: count(job.counts, "citationsKept"),
            ...("citationsPartly" in job.counts ? { citationsPartly: count(job.counts, "citationsPartly") } : {}),
            ...("withoutSources" in job.counts ? { withoutSources: count(job.counts, "withoutSources") } : {}),
          }
        : {}),
    },
  };
}

/**
 * Whether the wording carries the AI mark now, for the hide reason "AI draft": its first revision names a job, and none
 * of its revisions is an edit. A change of its sources makes a revision too, and keeps the mark. read.ts asks the same.
 */
export async function isMarked(trx: Trx, boardId: string, versionId: string): Promise<boolean> {
  const found = await sql<{ marked: boolean }>`
    select exists (select 1 from version_revision first where first.version_id = v.id and first.rev = 1 and first.origin_job is not null)
       and not exists (select 1 from version_revision e where e.version_id = v.id and e.why = 'edited') as marked
    from version v where v.board_id = ${boardId} and v.id = ${versionId}`.execute(trx);
  return found.rows[0]?.marked === true;
}
