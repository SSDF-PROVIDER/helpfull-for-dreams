// Draws a plain, made-up ID card (front and back) for testing sign-up, so no real student's card is needed.
//   node e2e/make-test-card.mjs <roll number> "<NAME>" <first year> <last year> <folder>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import { prepareZXingModule, writeBarcode } from "zxing-wasm/writer";

const wasm = createRequire(import.meta.url).resolve("zxing-wasm/writer/zxing_writer.wasm");
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(readFileSync(wasm)).buffer } });
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const svg = (body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1500" font-family="DejaVu Sans, Liberation Sans, sans-serif"><rect width="1000" height="1500" fill="#fff"/>${body}</svg>`);
const line = (x, y, size, s, fill = "#222") => `<text x="${x}" y="${y}" font-size="${size}" font-weight="bold" fill="${fill}">${esc(s)}</text>`;

/** `printed`: a different roll number in print than in the barcode, as on an edited card. `course`: as printed, "B.E - CIVIL". */
export async function makeTestCard({ id, name, from, to, printed = id, course = `B.E - ${/[A-Z]{2,}/.exec(id)?.[0] ?? "ECE"}` }) {
  // A "face" of coloured blocks that differs per card, as real photos do.
  const seed = createHash("sha256").update(id).digest();
  const face = Array.from({ length: 24 }, (_, i) => `<rect x="${330 + (i % 4) * 85}" y="${420 + Math.floor(i / 4) * 60}" width="85" height="60" fill="rgb(${seed[i]},${seed[i]},${seed[31 - i]})"/>`).join("");
  const code = await writeBarcode(id, { format: "Code128", scale: 5 });
  const bars = await sharp(Buffer.from(await code.image.arrayBuffer())).resize({ width: 700, height: 160, fit: "fill", kernel: "nearest" }).png().toBuffer();
  const front = await sharp(svg(`<rect width="1000" height="330" fill="#2a3fc4"/>${line(60, 90, 48, "GOVERNMENT COLLEGE", "#fff")}${line(60, 160, 48, "OF ENGINEERING", "#fff")}${line(60, 240, 44, "Erode - 638 316", "#fff")}
    ${line(60, 400, 34, "...Knowledge is Power...")}${face}${line(60, 610, 34, "TEST CARD")}
    ${line(60, 850, Math.min(42, Math.floor(1300 / (name.length + 7))), `Name : ${name}`)}${line(60, 930, 42, `Course : ${course}`)}${line(60, 1010, 42, `Roll No. : ${printed}`)}${line(60, 1090, 42, `Batch : ${from} - ${to}`)}${line(700, 1150, 32, "Principal")}
    <rect y="1400" width="1000" height="100" fill="#2a3fc4"/>${line(60, 1465, 36, "Phone : 0424 - 2533279, 2533379", "#fff")}`)).composite([{ input: bars, left: 150, top: 1200 }]).jpeg({ quality: 85 }).toBuffer();
  const back = await sharp(svg(`${line(80, 150, 42, "D.O.B : 01.01.2005")}${line(80, 260, 42, "B.Group : O+ve")}${line(80, 400, 42, "Address")}${line(80, 480, 38, "1, TEST STREET")}${line(80, 550, 38, "ERODE - 638001")}${line(80, 750, 42, "Phone : 9000000000")}
    <rect y="1200" width="1000" height="300" fill="#5b36c9"/>${line(100, 1310, 42, "ANTI RAGGING TOLL FREE NO.:", "#fff")}${line(300, 1400, 42, "1800-180-5522", "#fff")}`)).jpeg({ quality: 85 }).toBuffer();
  return { front, back };
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const [id, name, from, to, out = "."] = process.argv.slice(2);
  if (!id || !name || !from || !to) { console.error('Usage: node e2e/make-test-card.mjs 23TST01 "TEST STUDENT" 2023 2027 <folder>'); process.exit(1); }
  mkdirSync(out, { recursive: true });
  const c = await makeTestCard({ id, name, from, to });
  writeFileSync(path.join(out, `${id}-front.jpg`), c.front); writeFileSync(path.join(out, `${id}-back.jpg`), c.back);
  console.log(`${id}-front.jpg and ${id}-back.jpg written to ${out}`);
}
