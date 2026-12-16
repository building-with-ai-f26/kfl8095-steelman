// The pages a draft opens (M4g-2, K-03; the M4g backlog's "Which pages are
// opened"). The search step's citations come only from the url_citation
// annotations in OpenRouter's answer, never from the model's own text or from
// a cited page's snippet, so an address the model or a page made up is never
// opened. candidates keeps the first `most` distinct http and https addresses
// among them, in order, and leaves out any address with a username or a
// password in it, and any `leaveOut` names (for a row's draft, the addresses
// its row already cites, M4f-8). The fetcher's address rule then refuses
// private addresses, as it does for a check.
//
// A side's draft opens at most 6 pages, and a row's at most 3.

/** The most pages a side's argument draft opens. */
export const SIDE_MOST_PAGES = 6;
/** The most new pages a row's wording draft opens (M4f-8). */
export const ROW_MOST_PAGES = 3;

/** An address in one form, so the same page cited twice counts once. Null when it may not be opened. */
function openable(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  return url.href;
}

/** The first `most` distinct addresses to open among the search's citations, in order, leaving out `leaveOut`. */
export function candidates(citations: readonly string[], most: number, leaveOut: readonly string[] = []): string[] {
  const skip = new Set(leaveOut.map(openable).filter((one) => one !== null));
  const found: string[] = [];
  for (const citation of citations) {
    if (found.length >= most) break;
    const address = openable(citation);
    if (address === null || skip.has(address) || found.includes(address)) continue;
    found.push(address);
  }
  return found;
}
