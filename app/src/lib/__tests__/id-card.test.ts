import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { CARD_PROBLEM } from "@/components/client/messages";
import { CARD_PROBLEMS, batchEnds, cardId, checkIdCard, closeCardReader, compareCard, isBack, isFront, nameOnCard } from "../id-card";

// A made-up card, drawn by e2e/make-test-card.mjs. Never put a real student's card in the repository.
const side = (s: string) => readFileSync(path.join(import.meta.dirname, "fixtures", `23TST01-${s}.jpg`));
const typed = { studentId: "23tst01", name: "Maalavan S.K", passingYear: 2027 };
// Text as the reader really gives it: letters lost at the edges, noise between lines.
const FRONT = "hd A\nGOVERN\nOF ENGI\n[oe] Frode - 638 i\nnowledge is Pow er..\nName\n: MAALAVAN S K\nCourse : BE -ECE\nRoll No.: 23TST01\n1 2023 - 2027\nPrincipal\n2533279, 2533379";
const BACK = "D.0.B\n: 01.01.2005\nB.Group: O+ve\nAddress\nPhone: 9000000000\nING TOLL FREE NO.:";

describe("comparing an ID card with what was typed", () => {
  const read = { front: FRONT, back: BACK, barcodes: ["23TST01"] };
  it("a card that fits has no problems", () => expect(compareCard(read, typed)).toEqual([]));
  it("says which detail does not fit", () => {
    expect(compareCard(read, { ...typed, studentId: "23TST02" })).toEqual(["student_id"]);
    expect(compareCard(read, { ...typed, name: "Karthik Raja" })).toEqual(["name"]);
    expect(compareCard(read, { ...typed, passingYear: 2028 })).toEqual(["passing_year"]);
    expect(compareCard({ ...read, back: FRONT }, typed)).toEqual(["back"]);
    expect(compareCard({ ...read, front: BACK }, typed)).toEqual(["front"]);
  });
  it("the roll number comes only from the barcode: the letter O is not a zero, and printed text is not enough", () => {
    expect(compareCard(read, { ...typed, studentId: "23TSTO1" })).toEqual(["student_id"]);
    expect(compareCard({ ...read, barcodes: [] }, typed)).toEqual(["barcode"]);
  });
  it("a roll number is the same with dashes, spaces or small letters", () => expect([" 23-tst 01", "23TST01"].map(cardId)).toEqual(["23TST01", "23TST01"]));
  it("names: initials may differ, one misread letter in a long word is fine, words printed on every card are not a name", () => {
    expect(nameOnCard(FRONT, "S K MAALAVAN")).toBe(true);
    expect(nameOnCard(FRONT.replace("MAALAVAN", "MAALAVAH"), "Maalavan")).toBe(true);
    for (const n of ["Maalavan Kumar", "Arun", "Principal", "Course", "S K", ""]) expect(nameOnCard(FRONT, n), n).toBe(false);
  });
  it("batch: the last year, and only a believable course length", () => expect(batchEnds("2023 - 2027 | 2024–2027 | 2005 - 2050 | 2533279")).toEqual([2027, 2027]));
  it("another college's card, or any other writing, is not this card", () => {
    expect(isFront("ANNA UNIVERSITY\nChennai - 600 025\nName : X\nRoll No : 1\nBatch : 2023 - 2027\nPrincipal")).toBe(false);
    expect(isBack("Phone: 9000000000\nAddress\nThank you")).toBe(false);
  });
  it("every problem has words for the student", () => expect(Object.keys(CARD_PROBLEM).sort()).toEqual([...CARD_PROBLEMS].sort()));
});

describe("reading real pictures", () => {
  afterAll(closeCardReader);
  it("reads the card and accepts it", async () => expect(await checkIdCard(side("front"), side("back"), typed)).toEqual([]), 60_000);
  it("reads it lying on its side", async () => {
    const turned = (s: string, by: number) => sharp(side(s)).rotate(by).jpeg().toBuffer();
    expect(await checkIdCard(await turned("front", 90), await turned("back", 270), typed)).toEqual([]);
  }, 90_000);
  it("refuses a wrong ID, the front sent twice, and a picture that is no card", async () => {
    expect(await checkIdCard(side("front"), side("back"), { ...typed, studentId: "23TST99" })).toEqual(["student_id"]);
    expect(await checkIdCard(side("front"), side("front"), typed)).toEqual(["back"]);
    const blank = await sharp({ create: { width: 800, height: 1100, channels: 3, background: "#a83" } }).jpeg().toBuffer();
    expect(await checkIdCard(blank, side("back"), typed)).toEqual(["front"]);
  }, 120_000);
  it("refuses a PDF and a broken picture, and still works afterwards", async () => {
    expect(await checkIdCard(Buffer.from("%PDF-1.7 x"), side("back"), typed)).toEqual(["not_photo"]);
    expect(await checkIdCard(side("front").subarray(0, 900), side("back"), typed)).toEqual(["not_photo"]);
    expect(await checkIdCard(side("front"), side("back"), typed)).toEqual([]);
  }, 60_000);
});
