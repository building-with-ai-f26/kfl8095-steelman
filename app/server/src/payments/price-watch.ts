// The check on each model's list price (K-04, M4j-2; plans/build-plan.md,
// M4j; plans/ai-buildout.md §7, "Prices that follow costs"). A model's price
// on OpenRouter can change at any time, and the builder doesn't want to watch
// for it, so the weekly email (M4j-3) says when one moved.
//
// watchPrices reads OpenRouter's public list of models (GET /api/v1/models,
// which needs no key) through the fetch it is given, and compares it with the
// gateway's table in server/src/ai/model.ts, using checkPrices there to find
// the models the list leaves out. It answers one plain sentence for each model
// whose input, output, or search price moved by more than 10% either way, and
// one for each model missing from the list. A price the table has as free
// that the list now charges for is said too. The table gives no model a search
// price yet, so a search price is compared only for a model whose table entry
// gives one. A list that can't be read gives one sentence, and nothing here
// throws, so the report always goes out.
//
// Until a feature names a model (record 007), it watches every model in the
// table, so the builder sees a move before choosing. Once one is named, it
// watches only the named ones. Only the weekly email asks for it, so the plain
// `margin-report` command stays offline.

import { MODELS, OPENROUTER_MODELS_URL, checkPrices } from "../ai/model.ts";
import type { ModelPrice } from "../ai/model.ts";

/** A model in the table, with what one web search costs on OpenRouter, in dollars, when the table gives it. */
export type WatchedModel = ModelPrice & { searchUsd?: number };

/** The one sentence for a list that can't be fetched or read. */
export const LIST_UNREADABLE = "Steelman couldn't read OpenRouter's list of models, so no model's list price was checked.";

/** How far a price may move, as a share of the table's, before it is said. */
export const MOVE_SHARE = 0.1;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A price OpenRouter writes as a string of dollars, scaled, or null when it isn't one. */
function listed(value: unknown, scale: number): number | null {
  const number = Number(value);
  return typeof value === "string" && value.trim() !== "" && Number.isFinite(number) && number >= 0 ? number * scale : null;
}

/** Dollars, to the cent, or to three figures under 10¢, so a search's price isn't shown as $0.00. */
function dollars(usd: number): string {
  const clean = Number(usd.toPrecision(10));
  return clean >= 0.1 || clean === 0 ? `$${clean.toFixed(2)}` : `$${Number(clean.toPrecision(3))}`;
}

/**
 * Reads the list, or answers null when it can't be fetched, answers an error, or isn't a list of models. The weekly
 * reprice reads it too, to price each job's counts at the day's list (M4j-6).
 */
export async function readList(fetch: Fetch): Promise<{ data: unknown[] } | null> {
  try {
    const response = await fetch(OPENROUTER_MODELS_URL, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) return null;
    const json: unknown = JSON.parse(await response.text());
    const data = typeof json === "object" && json !== null ? (json as { data?: unknown }).data : undefined;
    return Array.isArray(data) ? { data } : null;
  } catch {
    return null;
  }
}

/**
 * The sentences for the models watched: every model in `table` when `named` names none, or only the named ones. Each
 * sentence is whole and plain. An empty answer means every watched price is within 10% of the table.
 */
export async function watchPrices({ fetch, named, table = MODELS }: { fetch: Fetch; named: readonly string[]; table?: readonly WatchedModel[] }): Promise<string[]> {
  const names = [...new Set(named.map((id) => id.trim()).filter((id) => id !== ""))];
  const sentences: string[] = [];
  for (const id of names) {
    if (!table.some((model) => model.id === id)) sentences.push(`The model ${id} has no price in the gateway's table, so its list price wasn't checked.`);
  }
  const watched = names.length === 0 ? table : table.filter((model) => names.includes(model.id));
  if (watched.length === 0) return sentences;

  const list = await readList(fetch);
  if (!list) return [...sentences, LIST_UNREADABLE];

  const missing = new Set(checkPrices(watched, list).missing);
  const pricing = new Map<string, Record<string, unknown>>();
  for (const entry of list.data) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, pricing: prices } = entry as { id?: unknown; pricing?: unknown };
    if (typeof id === "string" && typeof prices === "object" && prices !== null) pricing.set(id, prices as Record<string, unknown>);
  }

  for (const model of watched) {
    const prices = pricing.get(model.id);
    if (missing.has(model.id) || !prices) {
      sentences.push(`${model.name} isn't on OpenRouter's list of models, so its price wasn't checked.`);
      continue;
    }
    const input = listed(prices.prompt, 1_000_000);
    const output = listed(prices.completion, 1_000_000);
    if (input === null || output === null) {
      sentences.push(`OpenRouter's list gives no usable price for ${model.name}, so its price wasn't checked.`);
      continue;
    }
    const compared: { what: string; table: number; live: number | null; unit: string }[] = [
      { what: "input", table: model.price.input, live: input, unit: "a million tokens" },
      { what: "output", table: model.price.output, live: output, unit: "a million tokens" },
    ];
    if (model.searchUsd !== undefined) compared.push({ what: "search", table: model.searchUsd, live: listed(prices.web_search, 1), unit: "a search" });

    // A price the table has as free can't move by a share of itself, so a list that now charges is said on its own.
    for (const { what, table: was, live, unit } of compared) {
      if (was === 0 && live !== null && live > 0) {
        sentences.push(`${model.name}'s ${what} price is free in the gateway's table, and OpenRouter's list now charges ${dollars(live)} ${unit} for it.`);
      }
    }
    const moves = compared.flatMap(({ what, table: was, live, unit }) => {
      if (live === null || !(was > 0) || Math.abs(live - was) <= was * MOVE_SHARE) return [];
      const percent = Math.round((Math.abs(live - was) / was) * 100);
      return [{ what, change: `from ${dollars(was)} to ${dollars(live)} ${unit}, which is ${percent}% ${live > was ? "more" : "less"}` }];
    });
    if (moves.length === 0) continue;
    // "Gemini 4 Hydrogen's input price on OpenRouter moved from …, and its output price moved from …."
    const said = moves.map(({ what, change }, i) => (i === 0 ? `${model.name}'s ${what} price on OpenRouter moved ${change}` : `its ${what} price moved ${change}`));
    sentences.push(`${said.join(", and ")}.`);
  }
  return sentences;
}
