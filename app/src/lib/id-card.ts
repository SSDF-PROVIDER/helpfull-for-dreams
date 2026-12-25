import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import type { Worker } from "tesseract.js";
import { detectMime } from "./file-check";
import { nameInLines, nameWords } from "./identity";

/**
 * Reads a student's college ID card and accepts any card with the college's pattern (decisions register 8e, 8g). Everything runs on this
 * server: no picture is sent anywhere. It looks for the card of Government College of Engineering, Erode:
 *   front: the college's name, place, motto and phone; Name, Roll No. and Batch; a Code 128 barcode holding the roll number
 *   back:  D.O.B, B.Group, Address, Phone and the anti-ragging number
 * Every department's card has this pattern; only the details change. The typed details are not checked at sign-up. Details
 * that differ and signs of editing are only noted (CARD_FLAGS), for the sponsor who checks the bank account before the first
 * payment (decision 8f). The card's roll number is taken only from the barcode: printed text is easily misread (O and 0).
 */
export const CARD_PROBLEMS = ["not_photo", "front", "back", "barcode"] as const;
export type CardProblem = (typeof CARD_PROBLEMS)[number];
export interface TypedDetails { studentId: string; name: string; passingYear: number }

/** A roll number as compared and stored: capitals and digits only, so "23ece-01" and "23ECE01" are one student. */
export const cardId = (v: string): string => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
const countOf = (text: string, marks: RegExp[]): number => marks.filter((m) => m.test(text)).length;

// Letters the reader often drops at the edge of the coloured band are left out of the patterns.
const COLLEGE = [/GOVERN[\s\S]*ENGI|ENGI[\s\S]*GOVERN/, /[EF]RODE/, /638\s?316/, /OWLEDGE/, /25332?79|2533379/];
const FRONT_LABELS = [/\bNAME\b/, /COURSE/, /ROLL\s?N/, /BATCH/, /PRINCIPAL/, /IDENTITY/];
const BACK = [/D\W{0,2}[O0]{1,2}\W{0,2}B\b|\b\d{2}\.\d{2}\.(19|20)\d{2}\b/, /GROUP/, /ADDRESS/, /PHONE/, /RAGGING|TOLL|FREE\sNO/, /1800\W?180|180\W?5522/];
const PRINTED = new Set(["GOVERNMENT", "COLLEGE", "ENGINEERING", "ERODE", "KNOWLEDGE", "POWER", "STUDENT", "IDENTITY", "CARD", "NAME", "COURSE", "ROLL", "BATCH", "PRINCIPAL", "PHONE"]);

export const isFront = (text: string): boolean => countOf(text.toUpperCase(), COLLEGE) >= 2 && countOf(text.toUpperCase(), FRONT_LABELS) >= 2;
export const isBack = (text: string): boolean => countOf(text.toUpperCase(), BACK) >= 3;

/** The typed name is printed on the card. Words that are on every card are not a name. */
export function nameOnCard(text: string, name: string): boolean {
  const words = nameWords(name);
  if (words.length > 0) return !words.some((w) => PRINTED.has(w)) && nameInLines(text.split("\n"), name);
  const short = name.toUpperCase().split(/[^A-Z]+/).filter((w) => w.length === 2); // "Om S": looked for as it is, beside "Name" only
  const lines = [...text.toUpperCase().matchAll(/NAME\W*([^\n]*)/g)].map((m) => m[1]!.split(/[^A-Z]+/));
  return short.length > 0 && short.every((w) => lines.some((l) => l.includes(w)));
}

/** The last year of each "2023 - 2027" on the card. */
export const batchEnds = (text: string): number[] => batches(text).map(([, end]) => end);
const batches = (text: string): (readonly [number, number])[] =>
  [...text.matchAll(/\b(20\d{2})\s?[-–—~_]+\s?(20\d{2})\b/g)].map((m) => [Number(m[1]), Number(m[2])] as const).filter(([a, b]) => b - a >= 1 && b - a <= 7);

/** Whether it is the college's card at all. What is written on it is not compared with what the student typed (decision 8g). Empty: accepted. */
export function cardProblems(read: { front: string; back: string; barcodes: string[] }): CardProblem[] {
  if (!isFront(read.front)) return ["front"]; // nothing else on it means anything
  return [...(read.barcodes.some((c) => cardId(c) !== "") ? [] : ["barcode" as const]), ...(isBack(read.back) ? [] : ["back" as const])];
}

/** Typed details that are not on the card. Only for the sponsor: the sign-up is accepted all the same. */
export function typedFlags(front: string, barcodes: string[], typed: TypedDetails): CardFlag[] {
  const ends = batchEnds(front);
  return [
    ...(barcodes.map(cardId).includes(cardId(typed.studentId)) ? [] : ["typed_id" as const]),
    ...(nameOnCard(front, typed.name) ? [] : ["typed_name" as const]),
    ...(ends.length === 0 || ends.includes(typed.passingYear) ? [] : ["typed_year" as const]),
  ];
}

/** What looks wrong: typed details that are not on the card, and signs of editing. They warn a person and never refuse a sign-up: a wrong guess must not lock out a real student. */
export const CARD_FLAGS = ["typed_id", "typed_name", "typed_year", "printed_roll", "roll_batch", "roll_course", "editor"] as const;
export type CardFlag = (typeof CARD_FLAGS)[number];
/** Letters and digits the reader confuses, made equal. */
const alike = (v: string): string => cardId(v).replace(/[OQD]/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2").replace(/G/g, "6");

/** Whether the printed roll number is the barcode's: seen, another one read instead, or not read clearly. */
function printedRoll(text: string, codes: string[]): "same" | "other" | "unread" {
  const upper = text.toUpperCase();
  if (codes.some((c) => upper.split("\n").some((l) => alike(l).includes(alike(c))))) return "same";
  const read = [...upper.matchAll(/ROLL\s?N[O0]?[^A-Z0-9]*([A-Z0-9]{5,14})\b/g)].map((m) => m[1]!).filter((v) => /[A-Z]/.test(v) && /\d/.test(v) && codes.some((c) => c.length === v.length));
  return read.length > 0 ? "other" : "unread";
}

/** Where the printed front disagrees with its own barcode. Only what was clearly read counts; nothing read, nothing noted. */
export function textFlags(text: string, barcodes: string[]): CardFlag[] {
  const upper = text.toUpperCase(), codes = barcodes.map(cardId).filter(Boolean), out: CardFlag[] = [];
  if (codes.length === 0) return out;
  if (printedRoll(text, codes) === "other") out.push("printed_roll");
  const parts = codes.map((c) => /^(\d{2})([A-Z]{2,})\d+$/.exec(c)).find(Boolean); // 23 ECE 01: joined, department, number
  if (!parts) return out;
  const starts = batches(text).map(([from]) => from % 100), joined = Number(parts[1]);
  if (starts.length > 0 && !starts.some((y) => Math.abs(y - joined) <= 1)) out.push("roll_batch"); // one year apart: joined in the second year
  // Departments shorten their names in many ways (CE: CIVIL, AD: AI & DS, CS: COMPUTER SCIENCE), so only the first letter is compared.
  const courses = [...upper.matchAll(/COURSE\W*([^\n]*)/g)].map((m) => m[1]!.split(/[^A-Z]+/).filter((w) => w.length >= 2 && !["BE", "ME", "TECH"].includes(w))).filter((w) => w.length > 0);
  if (courses.length > 0 && !courses.some((words) => words.some((w) => alike(w[0]!) === alike(parts[2]![0]!)))) out.push("roll_course");
  return out;
}

const EDITORS = /\b(photoshop|illustrator|canva|gimp|picsart|pixlr|figma|coreldraw)\b/i;
/** The picture's hidden data says an editing program saved it. Most apps remove this, so its absence means nothing. */
async function savedByEditor(file: Buffer): Promise<boolean> {
  const m = await sharp(file, { limitInputPixels: MAX_PIXELS }).metadata();
  return [m.exif, m.xmp].some((d) => d && EDITORS.test(d.toString("latin1"))); // not IPTC: ordinary apps write "Photoshop 3.0" there
}

/** The picture shrunk to 16 x 16 grey dots, to find copies (picture-look.ts). */
export const pictureLook = (file: Buffer): Promise<Buffer> => open(file, 0).grayscale().resize({ width: 16, height: 16, fit: "fill" }).raw().toBuffer();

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

async function check(front: Buffer, back: Buffer, typed: TypedDetails): Promise<CardCheck> {
  const barcodes = await readBarcode(front);
  const frontText = await readText(front, isFront, (x) =>
    isFront(x) && typedFlags(x, barcodes, typed).every((f) => f === "typed_id") // reading again does not change the barcode
    && printedRoll(x, barcodes.map(cardId)) === "same" && textFlags(x, barcodes).length === 0); // a warning is read again before it is believed
  const backText = isFront(frontText) ? await readText(back, isBack, isBack) : "";
  const problems = cardProblems({ front: frontText, back: backText, barcodes });
  if (problems.length > 0) return { problems, flags: [], look: null };
  return { problems, flags: [...typedFlags(frontText, barcodes, typed), ...textFlags(frontText, barcodes), ...((await savedByEditor(front)) ? ["editor" as const] : [])], look: await pictureLook(front), batchEnds: [...new Set(batchEnds(frontText))], rollNumbers: [...new Set(barcodes.map(cardId).filter(Boolean))] };
}

export class CardReaderBusy extends Error { constructor() { super("Too many ID cards are being read"); this.name = "CardReaderBusy"; } }
let waiting = 0;
let queue: Promise<unknown> = Promise.resolve();

/** `problems` refuse the sign-up; `flags` and `look` (pictureLook) are kept for the sponsor. */
/** `batchEnds`: the last year of each batch printed on the front ("2023 - 2027"), so a student whose typed year differs can be asked to check it. */
/** `rollNumbers`: the roll numbers in the barcode (as `cardId`). The account's student ID is taken from here, never from what was typed. */
export interface CardCheck { problems: CardProblem[]; flags: CardFlag[]; look: Buffer | null; batchEnds?: number[]; rollNumbers?: string[] }

/** Reads both sides and says whether it is the college's card, and what a sponsor should look at. One card at a time, so a rush of sign-ups cannot take all the memory. */
export async function checkIdCard(front: Buffer, back: Buffer, typed: TypedDetails): Promise<CardCheck> {
  const notPhoto: CardCheck = { problems: ["not_photo"], flags: [], look: null };
  if ([front, back].some((f) => !["image/jpeg", "image/png"].includes(detectMime(f) ?? ""))) return notPhoto;
  for (const f of [front, back]) {
    const readable = await sharp(f, { limitInputPixels: MAX_PIXELS }).stats().then(() => true, () => false);
    if (!readable) return notPhoto;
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
