// The one way a value enters the slice's table (M4a-2, K-02). The CSV and the
// Markdown are both made from these cells, so the two files hold the same
// text and numbers. A model's basis and a page's address are written by
// strangers, so a cell can't start a spreadsheet formula (OWASP's
// CSV-injection guidance), and the Markdown can't show a live link, an image,
// or HTML. That includes the bare addresses GitHub-flavoured Markdown turns
// into links by itself, so every colon, dot, slash, and at sign is escaped
// there too: an escaped character still shows as itself, but it can't start
// or continue an automatic link.

export type CellValue = string | number | boolean | null;

/** A formula sign, even after spacing, since a tab or a line break becomes a space here. */
const FORMULA_START = /^\s*[=+\-@]/;

/** A control character other than the tab, the line feed, and the carriage return, which become spaces first. */
function isControl(char: string): boolean {
  const code = char.codePointAt(0)!;
  return code < 0x20 || code === 0x7f;
}

/** A cell's text: one line, with no control characters, and never the start of a formula. */
export function cell(value: CellValue, kind: "text" | "usd" | "count" = "text"): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") {
    if (kind === "usd") return value.toPrecision(6);
    if (kind === "count") return String(Math.round(value));
    return String(value);
  }
  const line = [...value.replace(/[\r\n\t]/g, " ")].filter((char) => !isControl(char)).join("");
  return FORMULA_START.test(line) ? `'${line}` : line;
}

/** One CSV field, quoted per RFC 4180 when it holds a comma or a quote mark. */
export function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsvText(header: readonly string[], rows: readonly string[][]): string {
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

const MARKDOWN_SPECIAL = /[\\`*_[\]!<>|:./@]/g;

/** A Markdown table cell, with every character that could make a link, an automatic link, an image, HTML, or a new column escaped. */
export function markdownField(text: string): string {
  return text.replace(MARKDOWN_SPECIAL, (char) => `\\${char}`);
}

export function toMarkdownText(header: readonly string[], rows: readonly string[][]): string {
  const line = (cells: readonly string[]) => `| ${cells.map(markdownField).join(" | ")} |`;
  return [line(header), `|${header.map(() => "---").join("|")}|`, ...rows.map(line)].join("\n") + "\n";
}

/** Splits a Markdown table line back into its cells, undoing the escapes. The agreement test uses it. */
export function splitMarkdownRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  for (let k = 0; k < line.length; k += 1) {
    const char = line[k]!;
    if (char === "\\" && k + 1 < line.length) {
      current += line[k + 1];
      k += 1;
    } else if (char === "|") {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  // The line starts and ends with a bar, and each cell has one space on each side.
  return cells.slice(1, -1).map((text) => text.slice(1, -1));
}
