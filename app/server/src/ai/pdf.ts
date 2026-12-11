// Starts the PDF child (pdf-child.mjs, beside this file) for the fetcher
// (M4e-3) and the AI slice script (M4a-2), K-02. The build copies the child
// into server/dist/ beside the fetcher's bundle, so the same path works from
// the source and from the image. The child gets an empty environment, so it
// never holds a key; a memory cap; Node's permission model with read access
// only to pdf.js and the child's own folder; and a kill after a time limit. A
// kill counts as a timeout, and any other failure as a kind this reader can't
// open.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAX_TEXT_BYTES } from "./limits.ts";

export const MAX_PDF_PAGES = 40;
export const PDF_TIME_LIMIT_MS = 20_000;

/** The child's heap may grow to this many megabytes. */
export const PDF_CHILD_HEAP_MB = 256;

export const PDF_CHILD = join(import.meta.dirname, "pdf-child.mjs");

export type PdfOptions = {
  /** The child to start. Tests swap in a fake one. */
  child?: string;
  /** Extra folders the child may read. */
  readable?: string[];
  timeLimitMs?: number;
};

/** Why the child gave no text: it was killed at the time limit, or it failed. */
export class PdfError extends Error {
  constructor(
    readonly reason: "timeout" | "unsupported_kind",
    message: string,
  ) {
    super(message);
  }
}

/** pdf.js's folder: the first node_modules/pdfjs-dist above this file, as Node's own lookup finds it. */
function pdfjsFolder(): string {
  for (let folder = import.meta.dirname; ; folder = dirname(folder)) {
    const candidate = join(folder, "node_modules", "pdfjs-dist");
    if (existsSync(candidate)) return candidate;
    if (dirname(folder) === folder) return candidate;
  }
}

function permissionFlags(child: string, readable: string[]): string[] {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  // Node's permission model is stable from 22.13. On an older Node the child
  // still has no environment, a memory cap, and a time limit.
  if (major < 22 || (major === 22 && minor < 13)) return [];
  return ["--permission", ...[pdfjsFolder(), child, dirname(child), ...readable].map((path) => `--allow-fs-read=${path}`)];
}

export function pdfToText(bytes: Uint8Array, options: PdfOptions = {}): Promise<string> {
  const child = options.child ?? PDF_CHILD;
  const timeLimitMs = options.timeLimitMs ?? PDF_TIME_LIMIT_MS;
  const args = [`--max-old-space-size=${PDF_CHILD_HEAP_MB}`, ...permissionFlags(child, options.readable ?? []), child, String(MAX_PDF_PAGES), String(MAX_TEXT_BYTES)];
  return new Promise((resolve, reject) => {
    const process_ = execFile(
      process.execPath,
      args,
      { env: {}, timeout: timeLimitMs, killSignal: "SIGKILL", maxBuffer: MAX_TEXT_BYTES * 4, encoding: "utf8" },
      (error, stdout) => {
        if (!error) return resolve(stdout);
        const killed = (error as { killed?: boolean; signal?: string | null }).killed || (error as { signal?: string | null }).signal === "SIGKILL";
        if (killed) reject(new PdfError("timeout", `The PDF took longer than ${timeLimitMs} milliseconds to read, so it was stopped.`));
        else reject(new PdfError("unsupported_kind", "The PDF couldn't be turned into text."));
      },
    );
    process_.stdin?.on("error", () => {
      // The child may exit before it reads everything; the exit decides the outcome.
    });
    process_.stdin?.end(Buffer.from(bytes));
  });
}
