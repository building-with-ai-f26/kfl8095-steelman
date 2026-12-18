// A steelman's context (I-09, M7-2) is plain text. Each http or https address in it is drawn as a link, shown
// without its "https://", as Slack and GitHub link the addresses in their plain fields (from memory). Brackets the
// address doesn't open, and the punctuation that ends a sentence, stay outside the link.

export interface ContextPart {
  text: string;
  /** Present on an address: where the link goes. */
  href?: string;
}

const ADDRESS = /https?:\/\/[^\s<>]+/g;
const TRAILING = /[.,;:!?'"’”]$/;
const PAIRS: Record<string, string> = { ")": "(", "]": "[" };

/**
 * The address without what ends the sentence around it: its punctuation, and a closing bracket with no opening one
 * in the address. A bracket the address opens stays, as in Wikipedia's "Straw_man_(disambiguation)" (the second
 * reader, Dec 17), as GitHub and Slack keep balanced brackets in a link (from memory).
 */
function trimmed(address: string): string {
  let href = address;
  for (;;) {
    const last = href.at(-1) ?? "";
    const opens = PAIRS[last];
    if (TRAILING.test(last) || (opens !== undefined && href.split(last).length > href.split(opens).length)) href = href.slice(0, -1);
    else return href;
  }
}

export function contextParts(text: string): ContextPart[] {
  const parts: ContextPart[] = [];
  let from = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const href = trimmed(match[0]);
    if (!/^https?:\/\/[^/]/.test(href)) continue;
    // A name and an "@" before the host can show one site while going to another ("https://google.com@evil.test"),
    // so such an address stays plain text (the second reader, Dec 17).
    if (/^https?:\/\/[^/?#]*@/.test(href)) continue;
    if (match.index > from) parts.push({ text: text.slice(from, match.index) });
    parts.push({ text: href.replace(/^https?:\/\//, ""), href });
    from = match.index + href.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}
