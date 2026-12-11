// The evidence check's report for the builder (K-02, K-04, M4e-7; the M4e
// backlog's choice, "A report for the builder"; plans/ai-buildout.md §6,
// finding 1). The operator job's `check-report` command prints it, so the
// share of sources read from Cloud Run can be measured without SQL run by hand
// on staging.
//
// For the evidence checks started in the last 7 days, it gives:
//   * how many there were, by state;
//   * the verdicts of those that saved a result;
//   * how many sources the results were given and how many were read, in all
//     and by kind of page (a web page, a PDF, another kind, or not fetched),
//     taken from the snapshot each source was read from;
//   * the reason words of the sources that weren't read;
//   * the mean and 95th-percentile cost of the checks with a recorded cost.
//
// It is plain numbers: it names no person, wording, steelman, or address, and
// it reads and changes nothing else.

import type { Kysely } from "kysely";
import { checkRead } from "@steelman/shared";
import type { Database } from "./db/database.ts";

/** How many days the report's week is. */
export const CHECK_REPORT_DAYS = 7;
const DAY = 24 * 60 * 60_000;

/** The kind of page a source was, from the content type its snapshot saw; "none" when it wasn't fetched or nothing came back. */
export type PageKind = "html" | "pdf" | "other" | "none";
const KINDS: readonly PageKind[] = ["html", "pdf", "other", "none"];

export interface CheckReport {
  now: Date;
  days: number;
  /** Evidence checks started in the week, and how many are in each state, by state's name. */
  checks: number;
  byState: { state: string; count: number }[];
  /** Those that saved a result, and how many had each verdict, by verdict's name. */
  results: number;
  verdicts: { verdict: string; count: number }[];
  /** The sources those results were given, how many were read, and the same by kind of page, in KINDS' order. */
  sources: number;
  read: number;
  byKind: { kind: PageKind; given: number; read: number }[];
  /** The sources not read, by reason word, alphabetically. A source with no reason word counts under its outcome. */
  notRead: { reason: string; count: number }[];
  /** The checks with a recorded cost, their mean, and the 95th percentile by nearest rank; null when none has one. */
  cost: { jobs: number; meanUsd: number; p95Usd: number } | null;
}

/** Works the report out from the database, as of `now`. */
export async function checkReport(db: Kysely<Database>, { now }: { now: Date }): Promise<CheckReport> {
  const weekStart = new Date(now.getTime() - CHECK_REPORT_DAYS * DAY);
  const jobs = await db
    .selectFrom("ai_job")
    .select(["id", "state", "cost_usd"])
    .where("kind", "=", "check")
    .where("created_at", ">", weekStart)
    .where("created_at", "<=", now)
    .execute();
  const jobIds = jobs.map((job) => job.id);
  const results = jobIds.length ? await db.selectFrom("ai_result").select(["job_id", "verdict"]).where("job_id", "in", jobIds).execute() : [];
  const sources = jobIds.length
    ? await db
        .selectFrom("ai_result_source as rs")
        .leftJoin("source_snapshot as n", "n.id", "rs.snapshot_id")
        .select(["rs.outcome", "rs.not_read_reason", "n.content_type"])
        .where("rs.job_id", "in", jobIds)
        .execute()
    : [];

  const counted = <T extends string>(words: readonly T[]) => {
    const counts = new Map<T, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  };
  const kindOf = (contentType: string | null): PageKind => {
    if (contentType === null) return "none";
    if (contentType.includes("pdf")) return "pdf";
    if (contentType.includes("html")) return "html";
    return "other";
  };
  const withKind = sources.map((source) => ({ kind: kindOf(source.content_type), read: checkRead(source.outcome), reason: source.not_read_reason ?? source.outcome }));
  const costs = jobs
    .filter((job) => job.cost_usd !== null)
    .map((job) => Number(job.cost_usd))
    .sort((a, b) => a - b);

  return {
    now,
    days: CHECK_REPORT_DAYS,
    checks: jobs.length,
    byState: counted(jobs.map((job) => job.state)).map(([state, count]) => ({ state, count })),
    results: results.length,
    verdicts: counted(results.map((result) => result.verdict)).map(([verdict, count]) => ({ verdict, count })),
    sources: withKind.length,
    read: withKind.filter((source) => source.read).length,
    byKind: KINDS.map((kind) => {
      const ofKind = withKind.filter((source) => source.kind === kind);
      return { kind, given: ofKind.length, read: ofKind.filter((source) => source.read).length };
    }).filter((line) => line.given > 0),
    notRead: counted(withKind.filter((source) => !source.read).map((source) => source.reason)).map(([reason, count]) => ({ reason, count })),
    cost:
      costs.length === 0
        ? null
        : { jobs: costs.length, meanUsd: costs.reduce((sum, usd) => sum + usd, 0) / costs.length, p95Usd: costs[Math.ceil(0.95 * costs.length) - 1]! },
  };
}

// The words.

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const percent = (part: number, whole: number) => `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`;
/** Dollars to a hundredth of a cent, since one check costs well under a cent. */
const dollars = (usd: number) => `$${usd.toFixed(4)}`;
const dayOf = (at: Date) => at.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
/** "a", "a and b", or "a, b, and c". */
const list = (items: readonly string[]) => (items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`);
/** The same for the verdict and reason lists, whose items can hold "and" themselves. */
const listWithComma = (items: readonly string[]) => (items.length === 1 ? items[0]! : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`);

const STATE_WORDS: Record<string, [one: string, many: string]> = {
  done: ["is done", "are done"],
  failed: ["failed", "failed"],
  stopped: ["was stopped", "were stopped"],
  cancelled: ["was cancelled", "were cancelled"],
  queued: ["is queued", "are queued"],
  running: ["is running", "are running"],
};
const VERDICT_WORDS: Record<string, string> = {
  supports: "found it supported",
  partly: "found it partly supported",
  doesnt: "found it not supported",
  unread: "read no source",
};
const KIND_WORDS: Record<PageKind, [one: string, many: string]> = {
  html: ["web page", "web pages"],
  pdf: ["PDF", "PDFs"],
  other: ["source of another kind", "sources of another kind"],
  none: ["source that wasn't fetched", "sources that weren't fetched"],
};

/** The lines the operator command prints: whole plain sentences. */
export function checkReportText(report: CheckReport): string[] {
  const days = report.days;
  const lines = [`This is Steelman's evidence check report for the ${days} days to ${dayOf(report.now)}, ${report.now.getUTCFullYear()}.`];
  if (report.checks === 0) {
    lines.push(`Nobody asked for an evidence check in those ${days} days.`);
    return lines;
  }

  const states = report.byState.map(({ state, count }) => `${count} ${(STATE_WORDS[state] ?? [`is ${state}`, `are ${state}`])[count === 1 ? 0 : 1]}`);
  lines.push(`In those ${days} days, people asked for ${plural(report.checks, "evidence check")}: ${list(states)}.`);

  if (report.results === 0) lines.push("No check saved a result.");
  else {
    // The first verdict names "the wording", and the rest say "it".
    const verdicts = report.verdicts.map(({ verdict, count }, index) => {
      const words = VERDICT_WORDS[verdict] ?? `had the verdict ${verdict}`;
      return `${count} ${index === 0 ? words.replace("found it", "found the wording") : words}`;
    });
    lines.push(`${plural(report.results, "check")} saved a result: ${listWithComma(verdicts)}.`);
  }

  if (report.sources > 0) {
    lines.push(`The checks were given ${plural(report.sources, "source")} and read ${report.read} of them, which is ${percent(report.read, report.sources)}.`);
    const kinds = report.byKind.map(({ kind, given, read }) => `${read} of ${given} ${KIND_WORDS[kind][given === 1 ? 0 : 1]} (${percent(read, given)})`);
    lines.push(`AI read ${list(kinds)}.`);
    if (report.notRead.length > 0) {
      const reasons = report.notRead.map(({ reason, count }) => `${count} with the reason ${reason}`);
      lines.push(`The sources that weren't read were ${listWithComma(reasons)}.`);
    }
  }

  lines.push(
    report.cost === null
      ? `No check in those ${days} days has a recorded cost.`
      : `The ${plural(report.cost.jobs, "check")} with a recorded cost cost ${dollars(report.cost.meanUsd)} on average, and the 95th-percentile cost is ${dollars(report.cost.p95Usd)}.`,
  );
  return lines;
}
