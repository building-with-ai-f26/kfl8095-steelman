// Each job's token and search counts (K-04, M4j-4; plans/build-plan.md, M4j,
// "The counts on each job"). The weekly reprice (payments/reprice.ts) prices
// a job's counts again at the day's list on OpenRouter, so a model whose list
// price rose shows before its measured cost does.
//
// A gateway reads each answer's counts from OpenRouter's `usage`
// (readCallCounts) and adds them up for the job (callCounts). The runner takes
// them once when the job's run ends, whatever ended it, and records them on
// the job (recordCounts in jobs.ts). An answer with no usage adds nothing, so
// a job none of whose calls reported any keeps empty counts, and the reprice
// prices it from its measured cost alone.

/** What a job's model calls used: prompt tokens, completion tokens, and web searches. */
export interface CallCounts {
  inputTokens: number;
  outputTokens: number;
  searches: number;
}

const whole = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null);

/**
 * One answer's counts from OpenRouter's `usage`, or null when it has no usage with both token counts. A search step's
 * searches are `usage.server_tool_use_details.web_search_requests` when OpenRouter gives it, and otherwise 1, because
 * the web plugin always searches once a request (draft-model.ts). Any other step searches nothing.
 */
export function readCallCounts(body: unknown, { search }: { search: boolean }): CallCounts | null {
  const usage = typeof body === "object" && body !== null ? (body as { usage?: unknown }).usage : undefined;
  if (typeof usage !== "object" || usage === null) return null;
  const { prompt_tokens, completion_tokens, server_tool_use_details } = usage as Record<string, unknown>;
  const inputTokens = whole(prompt_tokens);
  const outputTokens = whole(completion_tokens);
  if (inputTokens === null || outputTokens === null) return null;
  const reported = typeof server_tool_use_details === "object" && server_tool_use_details !== null ? whole((server_tool_use_details as Record<string, unknown>).web_search_requests) : null;
  return { inputTokens, outputTokens, searches: search ? (reported ?? 1) : 0 };
}

/** Two counts added up, or whichever one there is. */
export function addCounts(a: CallCounts | null, b: CallCounts | null): CallCounts | null {
  if (!a) return b;
  if (!b) return a;
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, searches: a.searches + b.searches };
}

/** Each job's counts so far, inside one gateway. `take` answers them once and forgets them. */
export function callCounts(): { add(job: string, counts: CallCounts | null): void; take(job: string): CallCounts | null } {
  const byJob = new Map<string, CallCounts>();
  return {
    add(job, counts) {
      const sum = addCounts(byJob.get(job) ?? null, counts);
      if (sum) byJob.set(job, sum);
    },
    take(job) {
      const counts = byJob.get(job) ?? null;
      byJob.delete(job);
      return counts;
    },
  };
}
