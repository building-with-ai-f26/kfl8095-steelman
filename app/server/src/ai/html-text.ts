// Turning a page into the text a model judges (M4a-1, K-02). Node has no
// HTML parser, and no page-to-text package is approved before decision record
// 010, so this is a small scanner of our own.
//
// It reads the page from start to end with indexOf, so a hostile page can't
// make it slow: each character is looked at a fixed number of times, and the
// page is cut at MAX_HTML_CHARS first. Only one simple regular expression runs
// over the whole page, to make an ASCII lower-case copy. The others read
// inside one tag of at most MAX_TAG_CHARS.
//
// It drops what a reader can't see: scripts, styles, navigation, headers,
// footers, and anything hidden by an attribute or an inline style. Text
// hidden from people can't then be quoted to a model as if it were the page.
// So it reads tags the way a browser does where that decides what is hidden:
// a '>' inside a quoted attribute doesn't end the tag, a '/>' doesn't close a
// div, and a close tag inside a comment, an attribute, or a script doesn't end
// a hidden element. A tag too long to read is treated as hidden. Styles set by
// a class in a style sheet are not read, so text hidden that way is kept, and
// only a short list of named entities is decoded.

import { MAX_HTML_CHARS } from "./limits.ts";

export { MAX_HTML_CHARS };

export type PageText = {
  title: string;
  text: string;
  /** True when the page was longer than MAX_HTML_CHARS and its end wasn't read. */
  htmlCut: boolean;
  /** The most words the page's own data says an article has ("wordCount" in a script), or 0 when it says nothing. */
  statedWords: number;
  signals: {
    /** The page has a password field. */
    passwordField: boolean;
    /** The page is mostly a form that asks for an email or user name. */
    emailOnlyForm: boolean;
    /** The page's own metadata says it isn't free to read. */
    notFree: boolean;
  };
};

const MAX_TAG_CHARS = 4096;

/** Text outside a form, below which an email form is the point of the page. */
const FORM_PAGE_CHARS = 1500;

/** Elements whose content is never page text. */
const SKIPPED = new Set([
  "script", "style", "noscript", "template", "svg", "math", "iframe", "object", "canvas", "nav", "header", "footer", "aside", "select",
  "button", "textarea", "noembed", "noframes", "plaintext",
]);

/** Elements whose content isn't markup, so they end at the first close tag. */
const RAW = new Set(["script", "style", "noscript", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]);

/** Elements from SVG and MathML, where a '/>' does close the element. */
const FOREIGN = new Set(["svg", "math"]);

/** Start tags that always end an open paragraph. A table is left out, because in an old page's quirks mode it doesn't. */
const ENDS_P = new Set([
  "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl", "dd", "dt", "fieldset", "figcaption",
  "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "listing", "main", "menu", "nav", "ol",
  "p", "pre", "search", "section", "summary", "ul",
]);

/**
 * Elements whose close tag may be left out, with the start tags and the
 * parent's close tags that end them. Either ends one only when nothing opened
 * inside it is still open, so a nested list or a table inside it can't end it
 * early and show what it hides.
 */
const ENDED_BY: Record<string, { openers: ReadonlySet<string>; closers: ReadonlySet<string> }> = {
  p: { openers: ENDS_P, closers: new Set() },
  li: { openers: new Set(["li"]), closers: new Set(["ul", "ol", "menu"]) },
  dt: { openers: new Set(["dt", "dd"]), closers: new Set(["dl"]) },
  dd: { openers: new Set(["dt", "dd"]), closers: new Set(["dl"]) },
};

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

/** Tags that start and end a line, so neighbouring cells and paragraphs don't run together. */
const BLOCK = new Set([
  "p", "br", "hr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "div", "tr", "td", "th", "dt", "dd", "blockquote",
  "figcaption", "section", "pre", "table", "ul", "ol", "article", "main", "caption", "address", "form", "label",
]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", deg: "°",
  middot: "·", bull: "•", times: "×", minus: "−", eacute: "é", euro: "€", pound: "£",
  colon: ":", semi: ";", lpar: "(", rpar: ")",
};

export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,9});/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

function attributes(tag: string, nameLength: number): Map<string, string> {
  const found = new Map<string, string>();
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const rest = tag.slice(nameLength + 1, tag.endsWith("/>") ? -2 : -1);
  for (const match of rest.matchAll(pattern)) {
    const name = match[1]!;
    if (!found.has(name)) found.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
  }
  return found;
}

/** An inline style's rules, with comments and "!important" removed. A later rule wins, as in a browser. */
function styleRules(style: string): Map<string, string> {
  let clean = "";
  for (let at = 0; at < style.length; ) {
    const open = style.indexOf("/*", at);
    if (open === -1) {
      clean += style.slice(at);
      break;
    }
    clean += style.slice(at, open);
    const close = style.indexOf("*/", open + 2);
    at = close === -1 ? style.length : close + 2;
  }
  const rules = new Map<string, string>();
  for (const part of clean.split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    rules.set(part.slice(0, colon).trim(), part.slice(colon + 1).replace(/!\s*important\s*$/, "").trim());
  }
  return rules;
}

/** A length of zero, in any spelling: 0, .0, 0.0px, or 0%. */
function isZero(value: string | undefined): boolean {
  return value !== undefined && /^[+-]?(\d*\.)?\d+[a-z%]*$/.test(value) && parseFloat(value) === 0;
}

/** A negative offset far enough to put the text off the screen. */
function isFarOff(value: string | undefined): boolean {
  const match = /^-(\d*\.?\d+)(px|pt|em|rem|vw|vh|%)?$/.exec(value ?? "");
  if (!match) return false;
  const size = Number(match[1]);
  const unit = match[2] ?? "px";
  if (unit === "px" || unit === "pt") return size >= 999;
  if (unit === "em" || unit === "rem") return size >= 50;
  return size >= 100;
}

/** At most one pixel wide or high, or no size at all. */
function isTiny(value: string | undefined): boolean {
  return value !== undefined && /^(\d*\.)?\d+(px)?$/.test(value) && parseFloat(value) <= 1;
}

/** Hidden by an attribute or an inline style, as a person reading the page would never see it. */
function isHidden(name: string, attrs: Map<string, string>): boolean {
  if (attrs.has("hidden") || attrs.get("aria-hidden") === "true" || attrs.get("type") === "hidden") return true;
  // A closed details element shows only its summary, which is dropped with the rest.
  if ((name === "details" || name === "dialog") && !attrs.has("open")) return true;
  const style = attrs.get("style") ?? "";
  if (style.trim() === "") return false;
  const rules = styleRules(style);
  const rule = (property: string) => rules.get(property)?.replace(/\s+/g, "");
  if (rule("display") === "none") return true;
  if (rule("visibility") === "hidden" || rule("visibility") === "collapse") return true;
  if (isZero(rule("opacity")) || isZero(rule("font-size"))) return true;
  if (rule("color") === "transparent" || /^scale\(0(\.0*)?(,0(\.0*)?)?\)$/.test(rule("transform") ?? "")) return true;
  if (/^(absolute|fixed)$/.test(rule("position") ?? "") && ["left", "right", "top"].some((side) => isFarOff(rule(side)))) return true;
  if (isFarOff(rule("text-indent"))) return true;
  const clip = /^rect\((.*)\)$/.exec(rules.get("clip") ?? "");
  if (clip && clip[1]!.split(/[,\s]+/).every((side) => side === "auto" || isTiny(side))) return true;
  const inset = /^inset\((\d+(\.\d+)?)%\)$/.exec(rule("clip-path") ?? "");
  if (inset && Number(inset[1]) >= 50) return true;
  if (/^(hidden|clip)$/.test(rule("overflow") ?? "") && (isTiny(rule("width")) || isZero(rule("width"))) && (isTiny(rule("height")) || isZero(rule("height")))) return true;
  return false;
}

/** True when the JSON-LD says, anywhere inside it, that the work isn't free to read. */
function lockedIn(value: unknown, depth = 0): boolean {
  if (depth > 32 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => lockedIn(item, depth + 1));
  for (const [key, inner] of Object.entries(value)) {
    if (key === "isAccessibleForFree" && (inner === false || (typeof inner === "string" && inner.toLowerCase() === "false"))) return true;
    if (lockedIn(inner, depth + 1)) return true;
  }
  return false;
}

function isBoundary(code: number): boolean {
  // Whitespace, '>', '/', or the end of the page.
  return Number.isNaN(code) || code === 0x3e || code === 0x2f || code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

export function htmlToText(input: string): PageText {
  const htmlCut = input.length > MAX_HTML_CHARS;
  const html = htmlCut ? input.slice(0, MAX_HTML_CHARS) : input;
  // ASCII-only lower case keeps every index the same as in the page itself.
  const lower = html.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const end = html.length;

  const isLetter = (code: number) => code >= 0x61 && code <= 0x7a;
  const isSpace = (code: number) => code === 0x20 || (code >= 0x09 && code <= 0x0d);

  /**
   * Where a tag that starts at `lt` ends: the '>' that closes it, or -1 when
   * the page ends first. A quoted attribute value is jumped over whole, so a
   * '>' inside it doesn't end the tag. Each character is read once.
   */
  const tagEnd = (lt: number): number => {
    let afterEquals = false;
    for (let k = lt + 1; k < end; k += 1) {
      const code = html.charCodeAt(k);
      if (code === 0x3e) return k;
      if (afterEquals && (code === 0x22 || code === 0x27)) {
        const close = html.indexOf(code === 0x22 ? '"' : "'", k + 1);
        if (close === -1) return -1;
        k = close;
        afterEquals = false;
      } else if (code === 0x3d) {
        afterEquals = true;
      } else if (!isSpace(code)) {
        afterEquals = false;
      }
    }
    return -1;
  };

  type Markup =
    | { kind: "text" }
    | { kind: "comment"; after: number }
    | { kind: "tag"; after: number; name: string; closing: boolean; selfClosing: boolean; tag: string | null };

  /** Reads the markup that starts with the '<' at `lt`, the way a browser would. */
  const readMarkup = (lt: number): Markup => {
    if (html.startsWith("<!--", lt)) {
      if (html.startsWith("<!-->", lt)) return { kind: "comment", after: lt + 5 };
      if (html.startsWith("<!--->", lt)) return { kind: "comment", after: lt + 6 };
      const close = html.indexOf("-->", lt + 4);
      return { kind: "comment", after: close === -1 ? end : close + 3 };
    }
    const next = lower.charCodeAt(lt + 1);
    const closing = next === 0x2f;
    const nameAt = closing ? lt + 2 : lt + 1;
    if (!isLetter(lower.charCodeAt(nameAt))) {
      // <!DOCTYPE …>, <?xml …?>, and a '</' that no letter follows are bogus comments up to the next '>'.
      if (next === 0x21 || next === 0x3f || (closing && nameAt < end)) {
        const gt = html.indexOf(">", lt);
        return { kind: "comment", after: gt === -1 ? end : gt + 1 };
      }
      return { kind: "text" };
    }
    const gt = tagEnd(lt);
    // A tag the page never closes swallows the rest of the page, as in a browser.
    const after = gt === -1 ? end : gt + 1;
    let nameEnd = nameAt;
    while (nameEnd < after - 1 && !isSpace(lower.charCodeAt(nameEnd)) && lower.charCodeAt(nameEnd) !== 0x2f && lower.charCodeAt(nameEnd) !== 0x3e) nameEnd += 1;
    const name = lower.slice(nameAt, nameEnd);
    // A tag too long to read is kept as null, and an open tag of that kind is treated as hidden.
    const tag = gt !== -1 && after - lt <= MAX_TAG_CHARS ? lower.slice(lt, after) : null;
    return { kind: "tag", after, name, closing, selfClosing: tag !== null && tag.endsWith("/>"), tag };
  };

  /** The next "<name" or "</name" that is a whole tag name, searching from `from`. */
  const findTag = (needle: string, from: number): number => {
    for (let at = lower.indexOf(needle, from); at !== -1; at = lower.indexOf(needle, at + 1)) {
      if (isBoundary(lower.charCodeAt(at + needle.length))) return at;
    }
    return -1;
  };

  /** Where a raw element's content ends, past its first close tag. */
  const skipRaw = (name: string, from: number): number => {
    if (name === "plaintext") return end;
    const at = findTag(`</${name}`, from);
    if (at === -1) return end;
    const gt = tagEnd(at);
    return gt === -1 ? end : gt + 1;
  };

  /**
   * Where an element's content ends, past its close tag. Raw elements end at
   * their first close tag. Others are read as markup: comments and raw
   * children are jumped over, and only real tags count, so a close tag inside
   * a comment, an attribute, or a script doesn't end it. A paragraph or list
   * item whose close tag is left out ends where a browser would end it, and
   * where that is unclear it runs on, so hidden text is never shown.
   */
  const skipElement = (name: string, from: number): number => {
    if (RAW.has(name) || name === "plaintext") return skipRaw(name, from);
    const ending = ENDED_BY[name];
    // Open elements of the same name, for an element that needs its close tag.
    let depth = 1;
    // Elements opened inside, for an element whose close tag may be left out.
    let inner = 0;
    let pos = from;
    while (pos < end) {
      const lt = html.indexOf("<", pos);
      if (lt === -1) return end;
      const markup = readMarkup(lt);
      if (markup.kind === "text") {
        pos = lt + 1;
        continue;
      }
      pos = markup.after;
      if (markup.kind === "comment") continue;
      const opens = !VOID.has(markup.name) && !(markup.selfClosing && FOREIGN.has(markup.name));
      if (markup.closing) {
        if (ending) {
          if (inner <= 0 && (markup.name === name || ending.closers.has(markup.name))) return markup.name === name ? markup.after : lt;
          if (opens) inner -= 1;
        } else if (markup.name === name) {
          depth -= 1;
          if (depth === 0) return markup.after;
        }
        continue;
      }
      if (ending) {
        if (inner <= 0 && ending.openers.has(markup.name)) return lt;
      } else if (markup.name === name && opens) {
        depth += 1;
      }
      if (RAW.has(markup.name) || markup.name === "plaintext") pos = skipRaw(markup.name, markup.after);
      else if (ending && opens) inner += 1;
    }
    return end;
  };

  const all: string[] = [];
  const inMain: string[] = [];
  const inArticle: string[] = [];
  let articleDepth = 0;
  let mainDepth = 0;
  let formDepth = 0;
  let outsideForms = 0;
  let title = "";
  let titleSeen = false;
  let statedWords = 0;
  const signals = { passwordField: false, emailOnlyForm: false, notFree: false };
  let formAsksEmail = false;
  let formCanSubmit = false;

  const emit = (text: string) => {
    if (text === "") return;
    all.push(text);
    if (mainDepth > 0) inMain.push(text);
    if (articleDepth > 0) inArticle.push(text);
    if (formDepth === 0) outsideForms += text.trim().length;
  };

  let i = 0;
  while (i < end) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      emit(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) emit(decodeEntities(html.slice(i, lt)));

    const markup = readMarkup(lt);
    if (markup.kind === "text") {
      emit("<");
      i = lt + 1;
      continue;
    }
    i = markup.after;
    if (markup.kind === "comment") continue;
    const { name, tag } = markup;

    if (markup.closing) {
      if (name === "article") articleDepth = Math.max(0, articleDepth - 1);
      if (name === "main") mainDepth = Math.max(0, mainDepth - 1);
      if (name === "form") formDepth = Math.max(0, formDepth - 1);
      if (BLOCK.has(name)) emit("\n");
      continue;
    }

    if (tag === null) {
      // An open tag too long to read can't be checked for hiding, so its element is dropped.
      if (!VOID.has(name)) i = skipElement(name, i);
      continue;
    }

    const attrs = attributes(tag, name.length);
    if (name === "input") {
      const type = attrs.get("type") ?? "text";
      if (type === "password") signals.passwordField = true;
      const naming = `${attrs.get("name") ?? ""} ${attrs.get("id") ?? ""} ${attrs.get("autocomplete") ?? ""}`;
      if (formDepth > 0 && (type === "email" || /email|username/.test(naming))) formAsksEmail = true;
      if (formDepth > 0 && (type === "submit" || type === "image")) formCanSubmit = true;
    }
    if (name === "meta" && attrs.get("property") === "article:content_tier" && /^(locked|metered)$/.test(attrs.get("content") ?? "")) {
      signals.notFree = true;
    }
    if (name === "button" && formDepth > 0 && (attrs.get("type") ?? "submit") === "submit") formCanSubmit = true;
    if (name === "title" && !titleSeen) {
      titleSeen = true;
      const stop = skipElement("title", i);
      const close = findTag("</title", i);
      title = decodeEntities(html.slice(i, close === -1 ? end : close)).replace(/\s+/g, " ").trim();
      i = stop;
      continue;
    }
    if (name === "script") {
      const close = findTag("</script", i);
      // Page data inside a string has its quotation marks escaped.
      for (const match of html.slice(i, close === -1 ? end : close).matchAll(/"wordCount\\?"\s{0,5}:\s{0,5}\\?"?(\d{1,7})\b/g)) statedWords = Math.max(statedWords, Number(match[1]));
    }
    if (name === "script" && (attrs.get("type") ?? "").trim() === "application/ld+json") {
      const close = findTag("</script", i);
      try {
        if (lockedIn(JSON.parse(html.slice(i, close === -1 ? end : close)))) signals.notFree = true;
      } catch {
        // A broken block says nothing about the page.
      }
    }

    if (VOID.has(name)) {
      if (BLOCK.has(name)) emit("\n");
      continue;
    }
    // Only SVG and MathML elements close with '/>'. On any other element a browser ignores the slash, so the element stays open.
    if (markup.selfClosing && FOREIGN.has(name)) continue;
    if (SKIPPED.has(name) || RAW.has(name) || isHidden(name, attrs)) {
      i = skipElement(name, i);
      continue;
    }
    if (name === "article") articleDepth += 1;
    if (name === "main") mainDepth += 1;
    if (name === "form") formDepth += 1;
    if (BLOCK.has(name)) emit("\n");
  }

  signals.emailOnlyForm = formAsksEmail && formCanSubmit && outsideForms < FORM_PAGE_CHARS;
  const hasWords = (parts: string[]) => parts.some((part) => part.trim() !== "");
  const chosen = hasWords(inArticle) ? inArticle : hasWords(inMain) ? inMain : all;
  return { title, text: tidy(chosen.join("")), htmlCut, statedWords, signals };
}

/** One line per block, with the spacing inside each line collapsed. */
export function tidy(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
}
