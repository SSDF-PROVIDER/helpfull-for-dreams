import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import type { Worker } from "tesseract.js";
import { detectMime } from "./file-check";

/**
 * Reads a student's college ID card and compares it with what they typed (decisions register 8e). Everything runs on this
 * server: no picture is sent anywhere. It looks for the card of Government College of Engineering, Erode:
 *   front: the college's name, place, motto and phone; Name, Roll No. and Batch; a Code 128 barcode holding the roll number
 *   back:  D.O.B, B.Group, Address, Phone and the anti-ragging number
 * The roll number is taken only from the barcode: printed text is easily misread (O and 0), which would let one card open
 * two accounts. It cannot tell a genuine card from a well-made fake or an edited picture.
 */
export const CARD_PROBLEMS = ["not_photo", "front", "back", "barcode", "student_id", "name", "batch", "passing_year"] as const;
export type CardProblem = (typeof CARD_PROBLEMS)[number];
export interface TypedDetails { studentId: string; name: string; passingYear: number }

/** A roll number as compared and stored: capitals and digits only, so "23ece-01" and "23ECE01" are one student. */
export const cardId = (v: string): string => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
const letters = (v: string): string => v.toUpperCase().normalize("NFKD").replace(/[^A-Z]/g, "");
const countOf = (text: string, marks: RegExp[]): number => marks.filter((m) => m.test(text)).length;

// Letters the reader often drops at the edge of the coloured band are left out of the patterns.
const COLLEGE = [/GOVERN[\s\S]*ENGI|ENGI[\s\S]*GOVERN/, /[EF]RODE/, /638\s?316/, /OWLEDGE/, /25332?79|2533379/];
const FRONT_LABELS = [/\bNAME\b/, /COURSE/, /ROLL\s?N/, /BATCH/, /PRINCIPAL/, /IDENTITY/];
const BACK = [/D\W{0,2}[O0]{1,2}\W{0,2}B\b|\b\d{2}\.\d{2}\.(19|20)\d{2}\b/, /GROUP/, /ADDRESS/, /PHONE/, /RAGGING|TOLL|FREE\sNO/, /1800\W?180|180\W?5522/];
const PRINTED = new Set(["GOVERNMENT", "COLLEGE", "ENGINEERING", "ERODE", "KNOWLEDGE", "POWER", "STUDENT", "IDENTITY", "CARD", "NAME", "COURSE", "ROLL", "BATCH", "PRINCIPAL", "PHONE"]);

export const isFront = (text: string): boolean => countOf(text.toUpperCase(), COLLEGE) >= 2 && countOf(text.toUpperCase(), FRONT_LABELS) >= 2;
export const isBack = (text: string): boolean => countOf(text.toUpperCase(), BACK) >= 3;

/** True when `word` is in `text` with at most `slips` wrong, missing or extra letters. */
function contains(text: string, word: string, slips: number): boolean {
  let row = new Array<number>(text.length + 1).fill(0); // a match may start anywhere
  for (let i = 1; i <= word.length; i++) {
    const next = [i];
    for (let j = 1; j <= text.length; j++) next[j] = Math.min(row[j - 1]! + (word[i - 1] === text[j - 1] ? 0 : 1), row[j]! + 1, next[j - 1]! + 1);
    row = next;
  }
  return Math.min(...row) <= slips;
}

/** Every full word of the typed name is printed on the card. Initials are ignored, as people write them differently; long words may have a misread letter. */
export function nameOnCard(text: string, name: string): boolean {
  const words = name.split(/[\s.]+/).map(letters).filter((w) => w.length >= 3);
  if (words.length === 0 || words.some((w) => PRINTED.has(w))) return false;
  const lines = text.split("\n").map(letters).filter(Boolean);
  return words.every((w) => lines.some((l) => contains(l, w, w.length >= 10 ? 2 : w.length >= 6 ? 1 : 0)));
}

/** The last year of each "2023 - 2027" on the card. */
export const batchEnds = (text: string): number[] =>
  [...text.matchAll(/\b(20\d{2})\s?[-–—~_]+\s?(20\d{2})\b/g)].map((m) => [Number(m[1]), Number(m[2])] as const).filter(([a, b]) => b - a >= 1 && b - a <= 7).map(([, b]) => b);

/** What does not fit, from what was read. Empty: the card fits what was typed. */
export function compareCard(read: { front: string; back: string; barcodes: string[] }, typed: TypedDetails): CardProblem[] {
  const out: CardProblem[] = [];
  if (!isFront(read.front)) out.push("front"); // nothing else on it means anything
  else {
    const codes = read.barcodes.map(cardId).filter(Boolean);
    if (codes.length === 0) out.push("barcode");
    else if (!codes.includes(cardId(typed.studentId))) out.push("student_id");
    if (!nameOnCard(read.front, typed.name)) out.push("name");
    const ends = batchEnds(read.front);
    if (ends.length === 0) out.push("batch");
    else if (!ends.includes(typed.passingYear)) out.push("passing_year");
  }
  if (!isBack(read.back)) out.push("back");
  return out;
}

// ---- reading the pictures ----
const MAX_PIXELS = 120_000_000; // a phone's largest photo; stops a small file that unpacks into a huge picture
const MAX_WAITING = 8;
const IDLE_MS = 60_000;
const TIME_PER_SIDE_MS = 8_000; // no new attempt is started after this: the student is waiting
const packageDir = (name: string): string => path.join(process.cwd(), "node_modules", name);

let worker: Promise<Worker> | undefined;
let idle: NodeJS.Timeout | undefined;
async function stopWorker(): Promise<void> {
  const w = worker; worker = undefined;
  await w?.then((x) => x.terminate()).catch(() => undefined);
}
/** One reader, started when needed and stopped after a quiet minute, as it holds a lot of memory. */
async function reader(): Promise<Worker> {
  worker ??= import("tesseract.js").then(({ createWorker }) =>
    createWorker("eng", 1, { langPath: path.join(packageDir("@tesseract.js-data/eng"), "4.0.0_best_int"), gzip: true, cacheMethod: "none", errorHandler: () => undefined }));
  return worker;
}

type Prepare = (file: Buffer, turn: number) => Promise<Buffer>;
const open = (file: Buffer, turn: number) => sharp(file, { limitInputPixels: MAX_PIXELS }).autoOrient().rotate(turn);
const plain: Prepare = (f, turn) => open(f, turn).resize({ width: 1400 }).grayscale().normalise().png().toBuffer();
const evened: Prepare = (f, turn) => open(f, turn).resize({ width: 1600 }).grayscale().clahe({ width: 180, height: 180, maxSlope: 3 }).png().toBuffer(); // glare and shadow
const redOnly: Prepare = (f, turn) => open(f, turn).resize({ width: 1600 }).removeAlpha().toColourspace("srgb").extractChannel("red").normalise().png().toBuffer(); // the blue and purple bands

/** Reads the picture in several ways, and turned if it lies on its side, until `enough` of it has been read. */
async function readText(file: Buffer, recognised: (text: string) => boolean, enough: (text: string) => boolean): Promise<string> {
  const w = await reader();
  const pass = async (prepare: Prepare, turn: number, mode: "3" | "11") => {
    await w.setParameters({ tessedit_pageseg_mode: mode as never });
    return (await w.recognize(await prepare(file, turn))).data.text;
  };
  const started = Date.now();
  let text = "", turn = 0;
  for (const t of [0, 90, 270, 180]) {
    const first = await pass(plain, t, "11");
    if (t === 0 || recognised(first)) { text = first; turn = t; }
    if (recognised(first)) break;
  }
  if (!recognised(text) && text.replace(/[^A-Za-z]/g, "").length < 20) return text; // hardly any writing: not a card, or far too blurred
  for (const [prepare, mode] of [[evened, "11"], [evened, "3"], [redOnly, "3"]] as const) {
    if (enough(text) || Date.now() - started > TIME_PER_SIDE_MS) break;
    text += "\n" + (await pass(prepare, turn, mode));
  }
  return text;
}

let barcodeReady = false;
async function readBarcode(file: Buffer): Promise<string[]> {
  const { prepareZXingModule, readBarcodes } = await import("zxing-wasm/reader");
  if (!barcodeReady) {
    const wasm = createRequire(path.join(process.cwd(), "package.json")).resolve("zxing-wasm/reader/zxing_reader.wasm");
    prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(readFileSync(wasm)).buffer } }); // from disk: by default it would be fetched from a website
    barcodeReady = true;
  }
  for (const width of [1600, 2400, 1000]) {
    const png = await open(file, 0).resize({ width }).grayscale().normalise().png().toBuffer();
    const found = (await readBarcodes(new Uint8Array(png), { formats: ["Code128"], tryHarder: true, tryRotate: true })).filter((r) => r.isValid).map((r) => r.text);
    if (found.length > 0) return found;
  }
  return [];
}

async function check(front: Buffer, back: Buffer, typed: TypedDetails): Promise<CardProblem[]> {
  const barcodes = await readBarcode(front);
  const frontText = await readText(front, isFront, (x) => compareCard({ front: x, back: "", barcodes }, typed).every((p) => p === "back" || p === "barcode" || p === "student_id"));
  const backText = isFront(frontText) ? await readText(back, isBack, isBack) : "";
  const problems = compareCard({ front: frontText, back: backText, barcodes }, typed);
  return problems.includes("front") ? ["front"] : problems; // the back was not read, so nothing is said about it
}

export class CardReaderBusy extends Error { constructor() { super("Too many ID cards are being read"); this.name = "CardReaderBusy"; } }
let waiting = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Reads both sides and says what does not fit what was typed. One card at a time, so a rush of sign-ups cannot take all the memory. */
export async function checkIdCard(front: Buffer, back: Buffer, typed: TypedDetails): Promise<CardProblem[]> {
  if ([front, back].some((f) => !["image/jpeg", "image/png"].includes(detectMime(f) ?? ""))) return ["not_photo"];
  for (const f of [front, back]) {
    const readable = await sharp(f, { limitInputPixels: MAX_PIXELS }).stats().then(() => true, () => false);
    if (!readable) return ["not_photo"];
  }
  if (waiting >= MAX_WAITING) throw new CardReaderBusy();
  waiting++;
  clearTimeout(idle);
  const run = queue.then(() => check(front, back, typed));
  queue = run.catch(stopWorker); // a reader that failed is not used again
  try { return await run; }
  finally {
    if (--waiting === 0) { idle = setTimeout(() => void stopWorker(), IDLE_MS); idle.unref(); }
  }
}
export const closeCardReader = stopWorker;
