// Turns one PDF into text for the fetcher (M4e-3) and the AI slice script
// (M4a-2), K-02. A PDF comes from a stranger and pdf.js is a large parser, so
// this runs in its own child process that pdf.ts starts with no environment
// (so no key), a memory cap, read access only to pdf.js and this file's
// folder, and a kill after a time limit. It reads the PDF's bytes on stdin and
// writes its text on stdout. The build copies it into server/dist/ beside the
// fetcher, and no other program the image runs starts it
// (app/test/fetcher-image.test.ts).

import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";

// pdf.js prints its warnings with console.log, and stdout carries only the
// text, so every console message goes to stderr. Its native canvas package is
// outside what the child may read, so it isn't loaded, and text needs no canvas.
console.log = console.info = console.warn = console.debug = (...args) => process.stderr.write(`${args.join(" ")}\n`);
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");

const MAX_PDF_PAGES = Number(process.argv[2] ?? "40");
/** The child stops collecting text past this many characters, so its output stays under the parent's buffer. */
const MAX_CHARS = Number(process.argv[3] ?? "60000");

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const data = new Uint8Array(Buffer.concat(chunks));

const task = getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
const pdf = await task.promise;
const pages = Math.min(pdf.numPages, MAX_PDF_PAGES);
const parts = [];
let chars = 0;
for (let number = 1; number <= pages && chars < MAX_CHARS; number += 1) {
  const page = await pdf.getPage(number);
  const content = await page.getTextContent();
  const text = content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("");
  parts.push(text);
  chars += text.length;
}
await task.destroy();
process.stdout.write(parts.join("\n\n").slice(0, MAX_CHARS));
