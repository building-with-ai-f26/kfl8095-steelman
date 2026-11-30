// A small QR code reader for the tests of the Share dialog's QR code (M3d-47, H-02). It is written from the QR code
// standard (ISO/IEC 18004), not from the encoder the app uses, so that a code the app draws is read the way a phone
// reads it: the format information is checked against its BCH code, the data is read in the standard's zigzag order
// with every function pattern skipped and the mask undone, each block's error-correction codewords are checked
// against a Reed-Solomon code computed here, and the byte-mode text is returned. It reads versions 1 to 10, which
// covers every link the app makes, and it throws on anything it can't read rather than guessing.

export type Level = "L" | "M" | "Q" | "H";

export interface Read {
  text: string;
  version: number;
  level: Level;
  mask: number;
}

/** The two format bits that name each error correction level (ISO/IEC 18004 table 12). */
const LEVEL_BITS: Record<number, Level> = { 0b01: "L", 0b00: "M", 0b11: "Q", 0b10: "H" };

/** Where the alignment patterns' centres are, for versions 1 to 10 (annex E). */
const ALIGNMENT: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

/** Level M's blocks for versions 1 to 10 (table 9): error-correction codewords per block, and each block's data codewords. */
const BLOCKS_M: Record<number, { ec: number; data: number[] }> = {
  1: { ec: 10, data: [16] },
  2: { ec: 16, data: [28] },
  3: { ec: 26, data: [44] },
  4: { ec: 18, data: [32, 32] },
  5: { ec: 24, data: [43, 43] },
  6: { ec: 16, data: [27, 27, 27, 27] },
  7: { ec: 18, data: [31, 31, 31, 31] },
  8: { ec: 22, data: [38, 38, 39, 39] },
  9: { ec: 22, data: [36, 36, 36, 37, 37] },
  10: { ec: 26, data: [43, 43, 43, 43, 44] },
};

const MASKS: ((i: number, j: number) => boolean)[] = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

/** The 15-bit format word for five data bits: a BCH(15,5) code with generator 0x537, masked with 0x5412 (annex C). */
function formatWord(data: number): number {
  let rest = data << 10;
  for (let bit = 14; bit >= 10; bit--) if (rest & (1 << bit)) rest ^= 0x537 << (bit - 10);
  return ((data << 10) | rest) ^ 0x5412;
}

const distance = (a: number, b: number) => [...(a ^ b).toString(2)].filter((bit) => bit === "1").length;

/** Reads the format information from both of its copies, and takes the valid word nearest to each. */
function readFormat(dark: (row: number, col: number) => boolean, size: number): { level: Level; mask: number } {
  const bit = (on: boolean, at: number) => (on ? 1 << at : 0);
  let first = 0;
  let second = 0;
  // The first copy is around the top-left finder: bits 0 to 8 down column 8, bits 9 to 14 along row 8 (figure 25).
  for (let at = 0; at <= 5; at++) first |= bit(dark(at, 8), at);
  first |= bit(dark(7, 8), 6) | bit(dark(8, 8), 7) | bit(dark(8, 7), 8);
  for (let at = 9; at <= 14; at++) first |= bit(dark(8, 14 - at), at);
  // The second copy is split: bits 0 to 7 along row 8 at the right, bits 8 to 14 up column 8 at the bottom.
  for (let at = 0; at <= 7; at++) second |= bit(dark(8, size - 1 - at), at);
  for (let at = 8; at <= 14; at++) second |= bit(dark(size - 15 + at, 8), at);
  const nearest = (word: number) => {
    let best = { data: -1, off: 16 };
    for (let data = 0; data < 32; data++) {
      const off = distance(word, formatWord(data));
      if (off < best.off) best = { data, off };
    }
    return best;
  };
  const [a, b] = [nearest(first), nearest(second)];
  if (a.off !== 0 || b.off !== 0 || a.data !== b.data) throw new Error(`The format information doesn't read cleanly (${a.off} and ${b.off} bits off).`);
  return { level: LEVEL_BITS[a.data >> 3]!, mask: a.data & 0b111 };
}

/** Whether a module belongs to a function pattern, which carries no data. */
function functionModules(size: number, version: number): boolean[][] {
  const used = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const mark = (top: number, left: number, height: number, width: number) => {
    for (let row = top; row < top + height; row++) for (let col = left; col < left + width; col++) used[row]![col] = true;
  };
  // The three finders with their separators and the format information next to them (9 by 9, 9 by 8, 8 by 9).
  mark(0, 0, 9, 9);
  mark(0, size - 8, 9, 8);
  mark(size - 8, 0, 8, 9);
  // The timing patterns.
  mark(6, 0, 1, size);
  mark(0, 6, size, 1);
  const centres = ALIGNMENT[version]!;
  const last = centres.length - 1;
  for (const [r, row] of centres.entries()) {
    for (const [c, col] of centres.entries()) {
      if ((r === 0 && c === 0) || (r === 0 && c === last) || (r === last && c === 0)) continue;
      mark(row - 2, col - 2, 5, 5);
    }
  }
  // The version information, from version 7.
  if (version >= 7) {
    mark(0, size - 11, 6, 3);
    mark(size - 11, 0, 3, 6);
  }
  return used;
}

/** Checks the three finder patterns and the timing patterns, so a matrix that isn't a QR code fails here. */
function checkPatterns(dark: (row: number, col: number) => boolean, size: number): void {
  for (const [top, left] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ] as const) {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        if (dark(top + r, left + c) !== (ring !== 2)) throw new Error(`The finder at ${top},${left} isn't one.`);
      }
    }
  }
  for (let at = 8; at < size - 8; at++) {
    if (dark(6, at) !== (at % 2 === 0) || dark(at, 6) !== (at % 2 === 0)) throw new Error(`The timing pattern is wrong at ${at}.`);
  }
  if (!dark(size - 8, 8)) throw new Error("The dark module is missing.");
}

/** GF(256) with the primitive polynomial 0x11d, and the Reed-Solomon remainder of a block's data (clause 7.5.2). */
const EXP: number[] = [];
const LOG: number[] = Array<number>(256).fill(0);
for (let at = 0, value = 1; at < 255; at++) {
  EXP[at] = value;
  LOG[value] = at;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
const times = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[(LOG[a]! + LOG[b]!) % 255]!);

export function reedSolomon(data: number[], ecCount: number): number[] {
  // The generator polynomial (x - α^0)(x - α^1)…(x - α^(n-1)), highest power first.
  let generator = [1];
  for (let at = 0; at < ecCount; at++) {
    const next = Array<number>(generator.length + 1).fill(0);
    for (const [index, coefficient] of generator.entries()) {
      next[index] = next[index]! ^ coefficient;
      next[index + 1] = next[index + 1]! ^ times(coefficient, EXP[at]!);
    }
    generator = next;
  }
  const rest = [...data, ...Array<number>(ecCount).fill(0)];
  for (let at = 0; at < data.length; at++) {
    const lead = rest[at]!;
    if (lead === 0) continue;
    for (const [index, coefficient] of generator.entries()) rest[at + index] = rest[at + index]! ^ times(coefficient, lead);
  }
  return rest.slice(data.length);
}

/** Reads a square matrix of modules (true is dark), without its quiet zone, as a phone would. */
export function readQr(modules: boolean[][]): Read {
  const size = modules.length;
  if (modules.some((row) => row.length !== size)) throw new Error("The matrix isn't square.");
  const version = (size - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 10) throw new Error(`A ${size}-module matrix isn't a version this reader knows.`);
  const dark = (row: number, col: number) => modules[row]![col]!;
  checkPatterns(dark, size);
  const { level, mask } = readFormat(dark, size);
  if (level !== "M") throw new Error(`This reader knows level M's blocks only, and the code is level ${level}.`);
  const used = functionModules(size, version);
  const masked = MASKS[mask]!;

  // The zigzag: two columns at a time from the right, up then down, skipping the vertical timing column (figure 18).
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (const col of [right, right - 1]) {
        if (used[row]![col]) continue;
        bits.push(dark(row, col) !== masked(row, col) ? 1 : 0);
      }
    }
    upward = !upward;
  }
  const codewords: number[] = [];
  for (let at = 0; at + 8 <= bits.length; at += 8) codewords.push(bits.slice(at, at + 8).reduce((byte, bit) => (byte << 1) | bit, 0));

  // De-interleave: data codewords go round the blocks in turn, then the error-correction codewords do (clause 7.6).
  const { ec, data } = BLOCKS_M[version]!;
  const total = data.reduce((sum, count) => sum + count, 0) + ec * data.length;
  if (codewords.length < total) throw new Error(`Only ${codewords.length} of ${total} codewords were read.`);
  const blocks = data.map(() => [] as number[]);
  let next = 0;
  for (let at = 0; at < Math.max(...data); at++) for (const [index, count] of data.entries()) if (at < count) blocks[index]!.push(codewords[next++]!);
  const corrections = data.map(() => [] as number[]);
  for (let at = 0; at < ec; at++) for (const index of data.keys()) corrections[index]!.push(codewords[next++]!);
  for (const [index, block] of blocks.entries()) {
    const expected = reedSolomon(block, ec);
    if (expected.join() !== corrections[index]!.join()) throw new Error(`Block ${index + 1}'s error-correction codewords are wrong.`);
  }

  // Byte mode (0100), with an 8-bit count up to version 9 and a 16-bit count from version 10 (table 3).
  const stream = blocks.flat().flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((shift) => (byte >> shift) & 1));
  let read = 0;
  const take = (count: number) => {
    let value = 0;
    for (let at = 0; at < count; at++) value = (value << 1) | stream[read++]!;
    return value;
  };
  const modeBits = take(4);
  if (modeBits !== 0b0100) throw new Error(`The data is in mode ${modeBits.toString(2)}, not byte mode.`);
  const length = take(version <= 9 ? 8 : 16);
  const bytes = Array.from({ length }, () => take(8));
  if (read + 4 <= stream.length && take(4) !== 0) throw new Error("The terminator is missing.");
  return { text: new TextDecoder().decode(new Uint8Array(bytes)), version, level, mask };
}

/** Rebuilds the matrix from the SVG path the app draws (one unit per module, with the quiet zone around it). */
export function modulesFromPath(path: string, viewBox: string, quiet: number): boolean[][] {
  const [, , width, height] = viewBox.split(/\s+/).map(Number);
  if (width !== height || !width) throw new Error(`The viewBox ${viewBox} isn't square.`);
  const size = width - quiet * 2;
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  // Each dark run is "M x y h n v1 h -n z", which every path the app draws is made of.
  const runs = [...path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)];
  if (runs.map((run) => run[0]).join("") !== path) throw new Error("The path holds something other than runs of modules.");
  for (const [, x, y, run] of runs) {
    const [col, row] = [Number(x) - quiet, Number(y) - quiet];
    if (row < 0 || row >= size || col < 0 || col + Number(run) > size) throw new Error(`A run at ${x},${y} lies in the quiet zone.`);
    for (let at = 0; at < Number(run); at++) modules[row]![col + at] = true;
  }
  return modules;
}
