// Turns one PDF into text for the fetcher (M4e-3) and the AI slice script
// (M4a-2), K-02. A PDF comes from a stranger and pdf.js is a large parser, so
// this runs in its own child process that pdf.ts starts with no environment
// (so no key), a memory cap, read access only to pdf.js and this file's
// folder, and a kill after a time limit. It reads the PDF's bytes on stdin and
// writes its text on stdout. The build copies it into server/dist/ beside the
// fetcher, and no other program the image runs starts it
// (app/test/fetcher-image.test.ts).
//
// It leaves out text a reader can't see, as html-text.ts does for a page.
// pdf.js's own text has no word on that, so this also walks each page's list
// of drawing operations, which places every glyph and every shape. A glyph is
// hidden when it isn't drawn (render modes 3 and 7), is on a layer that is
// turned off, is under one point in size, is cut away by a clip, is covered by
// a box or an image drawn later, or has nearly the color of what is behind it.
//
// A scan's text layer is drawn invisibly too, and it is what the page shows.
// It is kept on a page that is mostly image, over the image, when the page has
// little visible text of its own. So text hidden on such a page gets through.
// So does text over a pattern, text hidden by a shape that isn't a plain box,
// and a font whose shapes don't match its letters.
//
// TeX's bitmap fonts name their glyphs only by number, so nothing in the file
// says that a glyph is "fi", and pdf.js gives a control character for it. A
// bitmap font that is plainly a TeX text font is read with TeX's own encoding.
//
// A page with nothing hidden and no such glyph keeps pdf.js's own text. Any
// other page is put together from the glyphs that are left.

import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";

// pdf.js prints its warnings with console.log, and stdout carries only the
// text, so every console message goes to stderr. Its native canvas package is
// outside what the child may read, so it isn't loaded, and text needs no canvas.
console.log = console.info = console.warn = console.debug = (...args) => process.stderr.write(`${args.join(" ")}\n`);
const { AnnotationMode, getDocument, normalizeUnicode, OPS, Util } = await import("pdfjs-dist/legacy/build/pdf.mjs");

const MAX_PDF_PAGES = Number(process.argv[2] ?? "40");
/** The child stops collecting text past this many characters, so its output stays under the parent's buffer. */
const MAX_CHARS = Number(process.argv[3] ?? "60000");

/** Type smaller than this many points can't be read. */
const MIN_POINTS = 1;
/** Text whose contrast with what is behind it is under this can't be read. Black on white is 21, and equal colors are 1. */
const MIN_CONTRAST = 1.2;
/** A page is a scan when images cover at least this share of it, and its own visible text is at most this share of the invisible text. */
const SCAN_IMAGE_SHARE = 0.5;
const SCAN_VISIBLE_SHARE = 0.2;

/** TeX's newer text encoding (T1) and its older one (OT1), for the codes that aren't the same character in Unicode. */
const TEX_NEWER = new Map([[16, "“"], [17, "”"], [18, "„"], [21, "–"], [22, "—"], [27, "ff"], [28, "fi"], [29, "fl"], [30, "ffi"], [31, "ffl"], [159, "§"]]);
const TEX_OLDER = new Map([[11, "ff"], [12, "fi"], [13, "fl"], [14, "ffi"], [15, "ffl"], [34, "”"], [92, "“"], [123, "–"], [124, "—"]]);

const EMPTY_BOX = [0, 0, 0, 0];
const IMAGE_OPS = new Set([
  OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask,
]);
const FILL_OPS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const STROKE_OPS = new Set([OPS.stroke, OPS.closeStroke]);

/** The upright box around a box after a transform. */
function boxAfter(matrix, [x0, y0, x1, y1]) {
  const xs = [x0, x0, x1, x1].map((x, k) => matrix[0] * x + matrix[2] * (k % 2 ? y1 : y0) + matrix[4]);
  const ys = [x0, x0, x1, x1].map((x, k) => matrix[1] * x + matrix[3] * (k % 2 ? y1 : y0) + matrix[5]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const isUpright = (m) => (m[1] === 0 && m[2] === 0) || (m[0] === 0 && m[3] === 0);
const overlap = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const isEmpty = (box) => box[2] <= box[0] || box[3] <= box[1];
const contains = (outer, inner) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

/** The boxes a path is made of, or null when any part of it isn't a plain upright box. A path op is 0 move, 1 line, 2 and 3 curves, or 4 close. */
function plainBoxes(path, matrix) {
  if (!path || !isUpright(matrix)) return null;
  const boxes = [];
  for (let k = 0; k < path.length; ) {
    if (path[k] !== 0) return null;
    const points = [[path[k + 1], path[k + 2]]];
    for (k += 3; path[k] === 1; k += 3) points.push([path[k + 1], path[k + 2]]);
    if (path[k] === 4) k += 1;
    const [first, last] = [points[0], points.at(-1)];
    if (points.length === 5 && first[0] === last[0] && first[1] === last[1]) points.pop();
    const turns = points.every((point, n) => {
      const next = points[(n + 1) % 4];
      return points.length === 4 && (n % 2 === 0) === (points[0][1] === points[1][1]) ? point[1] === next?.[1] : point[0] === next?.[0];
    });
    if (points.length !== 4 || !turns) return null;
    const [xs, ys] = [points.map((point) => point[0]), points.map((point) => point[1])];
    boxes.push(boxAfter(matrix, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
  }
  return boxes;
}

const toRgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** The contrast between two colors, as WCAG measures it: from 1 to 21. */
function contrast(a, b) {
  const [high, low] = [a, b]
    .map((color) => color.map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4)))
    .map(([red, green, blue]) => 0.2126 * red + 0.7152 * green + 0.0722 * blue)
    .sort((one, two) => two - one);
  return (high + 0.05) / (low + 0.05);
}

/**
 * Walks a page's drawing operations and gives every glyph its place and whether a reader can see it.
 *
 * Decoding images is slow, so the first walk runs on a document with its images taken out (maxImageSize 0). An image
 * always fills the square the current matrix makes, so there every large enough square counts as a place an image may
 * be. With `exact`, the images are there, and only they count.
 */
function walkPage(list, page, layers, exact) {
  const glyphs = [];
  /** What was painted so far, from back to front: a box, and its color or null when that isn't one known color. */
  const painted = [];
  /** Where an image is, or may be. */
  const images = [];
  const layerStack = [];
  let softMask = 0;
  let pendingClip = false;
  const saved = [];
  let state = {
    matrix: [1, 0, 0, 1, 0, 0], clip: page.view, clipIsBox: true, fill: [0, 0, 0], stroke: [0, 0, 0], fillAlpha: 1, strokeAlpha: 1, blended: false,
    // What the group being drawn is drawn with, which its own content can't undo.
    groupAlpha: 1, groupBlended: false,
    lineWidth: 1, mode: 0, font: null, fontName: "", size: 0, charSpacing: 0, wordSpacing: 0, scale: 1, leading: 0, rise: 0, text: [1, 0, 0, 1, 0, 0], line: [1, 0, 0, 1, 0, 0],
  };

  const isBlended = () => state.blended || state.groupBlended;
  const isSolid = () => state.clipIsBox && state.fillAlpha * state.groupAlpha === 1 && !isBlended();

  const paint = (box, color) => {
    const shown = overlap(box, state.clip);
    if (isEmpty(shown)) return;
    const solid = color !== null && isSolid();
    painted.push({ box: shown, color: solid ? color : null });
    if (solid) for (const glyph of glyphs) if (contains(shown, glyph.core)) glyph.hidden ??= "covered";
  };

  const image = (opaque) => {
    const box = overlap(boxAfter(state.matrix, [0, 0, 1, 1]), state.clip);
    if (box[2] - box[0] < 4 || box[3] - box[1] < 4) return;
    images.push(box);
    painted.push({ box, color: null });
    if (!opaque || !isSolid() || !isUpright(state.matrix)) return;
    for (const glyph of glyphs) if (contains(box, glyph.core)) glyph.hidden ??= "under an image";
  };

  const transform = (matrix) => {
    state.matrix = Util.transform(state.matrix, matrix);
    if (!exact) image(true);
  };

  const clipTo = (box, isBox) => {
    const clip = overlap(state.clip, box);
    state.clip = isEmpty(clip) ? EMPTY_BOX : clip;
    state.clipIsBox &&= isBox;
  };

  const path = ([op, [data], bounds]) => {
    const boxes = plainBoxes(data, state.matrix);
    if (bounds) {
      const whole = boxAfter(state.matrix, bounds);
      if (FILL_OPS.has(op)) {
        // With the even-odd rule, boxes inside each other leave holes.
        const evenOdd = op === OPS.eoFill || op === OPS.eoFillStroke || op === OPS.closeEOFillStroke;
        if (boxes && (boxes.length === 1 || !evenOdd)) for (const box of boxes) paint(box, state.fill);
        else paint(whole, null);
      } else if (STROKE_OPS.has(op)) {
        const half = (state.lineWidth * Math.hypot(state.matrix[0], state.matrix[1])) / 2;
        if (half > 2) paint([whole[0] - half, whole[1] - half, whole[2] + half, whole[3] + half], null);
      }
      if (pendingClip) clipTo(whole, boxes?.length === 1);
    }
    pendingClip = false;
  };

  /** Why a reader can't see a glyph drawn now, or null. */
  const whyHidden = (core, points) => {
    if (layerStack.includes(false)) return "layer";
    if (points < MIN_POINTS) return "tiny";
    if (isEmpty(overlap(core, state.clip))) return "clipped";
    if (state.mode === 3 || state.mode === 7) return "not drawn";
    const fills = state.mode % 4 !== 1;
    const strokes = state.mode % 4 === 1 || state.mode % 4 === 2;
    const behind = painted.findLast((item) => contains(item.box, core));
    const background = behind ? behind.color : [255, 255, 255];
    const isSeen = (color, alpha) => {
      if (alpha < 0.05) return false;
      if (color === null || background === null || isBlended()) return true;
      return contrast(color.map((part, k) => part * alpha + background[k] * (1 - alpha)), background) >= MIN_CONTRAST;
    };
    return (fills && isSeen(state.fill, state.fillAlpha * state.groupAlpha)) || (strokes && isSeen(state.stroke, state.strokeAlpha * state.groupAlpha)) ? null : "same color";
  };

  const show = (items) => {
    const { font, size, scale } = state;
    if (!font) return;
    const unit = font.fontMatrix?.[0] ?? 0.001;
    // A bitmap font's size is in its own units, so its height comes from its box.
    const bitmapHeight = font.isType3Font && font.bbox ? (font.bbox[3] - font.bbox[1]) * font.fontMatrix[3] : 0;
    const height = size * (bitmapHeight > 0 ? bitmapHeight : 1);
    const advance = (by) => {
      state.text = Util.transform(state.text, font.vertical ? [1, 0, 0, 1, 0, by] : [1, 0, 0, 1, by * scale, 0]);
    };
    for (const item of items) {
      if (typeof item === "number") {
        advance((-item * size) / 1000);
        continue;
      }
      const width = (font.vertical ? item.vmetric[0] : item.width) * unit * size;
      const from = Util.transform(state.matrix, Util.transform(state.text, [1, 0, 0, 1, 0, state.rise]));
      const points = Math.abs(height) * Math.min(Math.hypot(from[2], from[3]), Math.abs(scale) * Math.hypot(from[0], from[1]));
      // The middle of the glyph, so a line struck through it doesn't count as covering it.
      const core = boxAfter(from, font.vertical ? [-0.3 * height, 0.8 * width, 0.3 * height, 0.2 * width] : [0.1 * width * scale, 0.1 * height, 0.9 * width * scale, 0.45 * height]);
      advance(width + state.charSpacing + (item.isSpace ? state.wordSpacing : 0));
      if (softMask > 0) continue;
      const to = Util.transform(state.matrix, Util.transform(state.text, [1, 0, 0, 1, 0, state.rise]));
      // pdf.js leaves out text off the page, so it is left out here too.
      const [left, bottom, right, top] = page.view;
      if (Math.max(from[4], to[4]) < left || from[4] > right || Math.max(from[5], to[5]) < bottom || from[5] > top) continue;
      // pdf.js gives a bitmap font's unnamed glyph its own number as text. This is one where TeX's encodings have something else.
      const code = item.unicode.charCodeAt(0);
      const numbered = font.isType3Font && (TEX_NEWER.has(code) || TEX_OLDER.has(code));
      if (font.isType3Font) codesOf(state.fontName).add(code);
      const isSpace = !numbered && /^\s*$/.test(item.unicode);
      glyphs.push({ text: item.unicode, isSpace, font: numbered ? state.fontName : null, core, from, to: [to[4], to[5]], height: Math.abs(height) * Math.hypot(from[2], from[3]), hidden: isSpace ? null : whyHidden(core, points) });
    }
  };

  const moveText = (x, y) => {
    state.line = Util.transform(state.line, [1, 0, 0, 1, x, y]);
    state.text = state.line;
  };

  const setFont = (name, size) => {
    state.fontName = name;
    state.font = page.commonObjs.has(name) ? page.commonObjs.get(name) : null;
    state.size = size;
  };

  for (const [at, op] of list.fnArray.entries()) {
    const args = list.argsArray[at];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin || op === OPS.beginGroup) saved.push({ ...state });
    if (op === OPS.restore || op === OPS.paintFormXObjectEnd || op === OPS.endGroup) state = saved.pop() ?? state;
    if (op === OPS.beginGroup) {
      state.groupAlpha *= state.fillAlpha;
      state.groupBlended = isBlended();
      state.fillAlpha = state.strokeAlpha = 1;
      state.blended = false;
      if (args[0].smask) softMask += 1;
    }
    if (op === OPS.endGroup && args[0].smask) softMask -= 1;
    if (op === OPS.transform) transform(args);
    if (op === OPS.paintFormXObjectBegin) {
      if (args[0]) transform(args[0]);
      if (args[1]) clipTo(boxAfter(state.matrix, args[1]), isUpright(state.matrix));
    }
    if (op === OPS.beginMarkedContent) layerStack.push(true);
    if (op === OPS.beginMarkedContentProps) layerStack.push(args[0] !== "OC" || args[1] === null || args[1] === undefined || layers.isVisible(args[1]));
    if (op === OPS.endMarkedContent) layerStack.pop();
    if (op === OPS.setGState) {
      for (const [key, value] of args[0]) {
        if (key === "ca") state.fillAlpha = value;
        if (key === "CA") state.strokeAlpha = value;
        if (key === "LW") state.lineWidth = value;
        if (key === "Font") setFont(...value);
        if (key === "BM") state.blended = value !== "source-over";
        if (key === "SMask" && value) state.blended = true;
      }
    }
    if (op === OPS.setFillRGBColor) state.fill = toRgb(args[0]);
    if (op === OPS.setStrokeRGBColor) state.stroke = toRgb(args[0]);
    if (op === OPS.setFillColorN) state.fill = null;
    if (op === OPS.setStrokeColorN) state.stroke = null;
    if (op === OPS.setLineWidth) state.lineWidth = args[0];
    if (op === OPS.clip || op === OPS.eoClip) pendingClip = true;
    if (op === OPS.beginText) state.text = state.line = [1, 0, 0, 1, 0, 0];
    if (op === OPS.setTextMatrix) state.text = state.line = [...args[0]];
    if (op === OPS.setFont) setFont(...args);
    if (op === OPS.setTextRenderingMode) state.mode = args[0];
    if (op === OPS.setCharSpacing) state.charSpacing = args[0];
    if (op === OPS.setWordSpacing) state.wordSpacing = args[0];
    if (op === OPS.setHScale) state.scale = args[0] / 100;
    if (op === OPS.setTextRise) state.rise = args[0];
    if (op === OPS.setLeading) state.leading = -args[0];
    if (op === OPS.setLeadingMoveText) state.leading = args[1];
    if (op === OPS.moveText || op === OPS.setLeadingMoveText) moveText(...args);
    if (op === OPS.nextLine) moveText(0, state.leading);
    if (op === OPS.showText) show(args[0]);
    if (softMask > 0) continue;
    if (op === OPS.constructPath) path(args);
    if (op === OPS.shadingFill) paint(state.clip, null);
    // pdf.js marks an image that has a mask of its own with a graphics state just before it.
    if (IMAGE_OPS.has(op)) image(op !== OPS.paintImageMaskXObject && !(list.fnArray[at - 1] === OPS.setGState && list.argsArray[at - 1][0][0]?.[0] === "SMask"));
  }
  return { glyphs, images };
}

/** The share of the page that images cover, from a grid of points. */
function imageShare(images, [left, bottom, right, top]) {
  const steps = 20;
  let inside = 0;
  for (let k = 0; k < steps * steps; k += 1) {
    const x = left + (((k % steps) + 0.5) / steps) * (right - left);
    const y = bottom + ((Math.floor(k / steps) + 0.5) / steps) * (top - bottom);
    if (images.some((box) => contains(box, [x, y, x, y]))) inside += 1;
  }
  return inside / (steps * steps);
}

/** Marks a scan's text layer as seen: the invisible text over the images of a page that is mostly image. */
function keepScanText({ glyphs, images }, view) {
  const layer = glyphs.filter((glyph) => (glyph.hidden === "not drawn" || glyph.hidden === "under an image") && images.some((box) => contains(box, glyph.core)));
  const visible = glyphs.filter((glyph) => !glyph.isSpace && glyph.hidden === null).length;
  if (layer.length === 0 || visible > layer.length * SCAN_VISIBLE_SHARE || imageShare(images, view) < SCAN_IMAGE_SHARE) return;
  for (const glyph of layer) glyph.hidden = null;
}

/** The codes each bitmap font uses, in the whole document. */
const fontCodes = new Map();
function codesOf(font) {
  if (!fontCodes.has(font)) fontCodes.set(font, new Set());
  return fontCodes.get(font);
}

/**
 * The TeX encoding a bitmap font uses, or null when that isn't plain. A text font has many small letters and a comma,
 * a hyphen, or a period at their usual places, which TeX's math fonts don't. The two encodings keep their ligatures at
 * different codes, so a font that uses codes from both places, or from neither, is left as it is.
 */
function texEncoding(codes) {
  const uses = (from, to) => [...codes].filter((code) => code >= from && code <= to).length;
  if (uses(97, 122) < 10 || uses(44, 46) === 0) return null;
  const [older, newer] = [uses(11, 15) > 0, uses(27, 31) > 0];
  if (older === newer) return null;
  return older ? TEX_OLDER : TEX_NEWER;
}

/** Gives a page's numbered glyphs their letters, and says whether there were any. */
function readNumbered(glyphs) {
  let found = false;
  for (const glyph of glyphs) {
    if (glyph.font === null) continue;
    const letters = texEncoding(codesOf(glyph.font))?.get(glyph.text.charCodeAt(0));
    if (letters) found = true;
    glyph.text = letters ?? glyph.text;
    glyph.isSpace = /^\s*$/.test(glyph.text);
  }
  return found;
}

/** Puts the glyphs that are left together as text, with pdf.js's own measures for a space, a new piece, and a new line. */
function textOf(glyphs) {
  const pieces = [];
  let piece = "";
  let last = null;
  let space = false;
  // Right-to-left letters are drawn from left to right, so a run of them is turned around.
  const finish = (after) => {
    pieces.push(normalizeUnicode(piece).replace(/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc][\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc ]*/g, (run) => [...run].reverse().join("")), after);
    piece = "";
  };
  for (const glyph of glyphs) {
    if (glyph.isSpace || glyph.hidden) {
      space = true;
      continue;
    }
    if (last) {
      const [a, b] = glyph.from;
      const length = Math.hypot(a, b) || 1;
      const [dx, dy] = [glyph.from[4] - last.to[0], glyph.from[5] - last.to[1]];
      const along = (dx * a + dy * b) / length;
      const across = Math.abs(dy * a - dx * b) / length;
      if (across > last.height || (along < -0.2 * last.height && across > 0.5 * last.height)) finish("\n");
      else if (along < -0.2 * last.height) finish(space ? " " : "");
      // A raised footnote number stays apart from the word or the number before it.
      else if (space || along > 0.102 * last.height || across > 0.25 * Math.min(last.height, glyph.height)) piece += " ";
    }
    piece += glyph.text;
    last = glyph;
    space = false;
  }
  finish("");
  return pieces.join("");
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const bytes = Buffer.concat(chunks);

/** pdf.js takes the bytes it is given, so each document gets its own copy. */
const open = (maxImageSize) => getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0, maxImageSize });

const task = open(0);
const pdf = await task.promise;
const layers = await pdf.getOptionalContentConfig();
let withImages = null;

/** A page's glyphs, with the ones a reader can't see marked. */
async function glyphsOf(page, number) {
  const list = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  const walked = walkPage(list, page, layers, false);
  keepScanText(walked, page.view);
  if (!walked.glyphs.some((glyph) => glyph.hidden === "under an image")) return walked.glyphs;
  // Text may be under an image, so this page is walked again with its images in place.
  withImages ??= open(-1);
  const same = await (await withImages.promise).getPage(number);
  const exact = walkPage(await same.getOperatorList({ annotationMode: AnnotationMode.DISABLE }), same, layers, true);
  keepScanText(exact, same.view);
  same.cleanup();
  return exact.glyphs;
}

const pages = Math.min(pdf.numPages, MAX_PDF_PAGES);
const texts = [];
/** Pages with numbered glyphs wait until every page is read, because the whole document shows what a font is. */
const waiting = new Map();
let chars = 0;
for (let number = 1; number <= pages && chars < MAX_CHARS; number += 1) {
  const page = await pdf.getPage(number);
  const glyphs = await glyphsOf(page, number);
  const isHidden = glyphs.some((glyph) => glyph.hidden);
  const content = isHidden ? null : await page.getTextContent();
  const text = content?.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("") ?? textOf(glyphs);
  if (glyphs.some((glyph) => glyph.font !== null)) waiting.set(texts.length, { glyphs, isHidden });
  page.cleanup();
  texts.push(text);
  chars += text.length;
}
for (const [at, { glyphs, isHidden }] of waiting) if (readNumbered(glyphs) || isHidden) texts[at] = textOf(glyphs);
await task.destroy();
await withImages?.destroy();
process.stdout.write(texts.join("\n\n").slice(0, MAX_CHARS));
