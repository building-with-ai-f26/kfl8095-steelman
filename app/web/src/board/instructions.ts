// A steelman's instructions (I-09, M7-2) are plain text. Each http or https address in them is drawn as a link, shown
// without its "https://", as Slack and GitHub link the addresses in their plain fields (from memory). Brackets and
// the punctuation that ends a sentence stay outside the link.

export interface InstructionPart {
  text: string;
  /** Present on an address: where the link goes. */
  href?: string;
}

const ADDRESS = /https?:\/\/[^\s()<>]+/g;
const TRAILING = /[.,;:!?'"’”]+$/;

export function instructionParts(text: string): InstructionPart[] {
  const parts: InstructionPart[] = [];
  let from = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const href = match[0].replace(TRAILING, "");
    if (!/^https?:\/\/[^/]/.test(href)) continue;
    if (match.index > from) parts.push({ text: text.slice(from, match.index) });
    parts.push({ text: href.replace(/^https?:\/\//, ""), href });
    from = match.index + href.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}
