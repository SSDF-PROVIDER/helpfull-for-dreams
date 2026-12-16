import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { CARD_PROBLEM, CARD_WARNING } from "@/components/client/messages";
import { CARD_FLAGS, CARD_PROBLEMS, batchEnds, cardId, cardProblems, checkIdCard, closeCardReader, isBack, isFront, nameOnCard, pictureLook, textFlags, typedFlags } from "../id-card";
import { samePicture } from "../picture-look";

// A made-up card, drawn by e2e/make-test-card.mjs. Never put a real student's card in the repository.
const side = (s: string) => readFileSync(path.join(import.meta.dirname, "fixtures", `23TST01-${s}.jpg`));
const typed = { studentId: "23tst01", name: "Maalavan S.K", passingYear: 2027 };
// Text as the reader really gives it: letters lost at the edges, noise between lines.
const FRONT = "hd A\nGOVERN\nOF ENGI\n[oe] Frode - 638 i\nnowledge is Pow er..\nName\n: MAALAVAN S K\nCourse : BE -ECE\nRoll No.: 23TST01\n1 2023 - 2027\nPrincipal\n2533279, 2533379";
const BACK = "D.0.B\n: 01.01.2005\nB.Group: O+ve\nAddress\nPhone: 9000000000\nING TOLL FREE NO.:";

describe("is it the college's ID card?", () => {
  const read = { front: FRONT, back: BACK, barcodes: ["23TST01"] };
  it("a card with the pattern is accepted, whatever details are on it", () => {
    expect(cardProblems(read)).toEqual([]);
    expect(cardProblems({ ...read, front: FRONT.replace("MAALAVAN S K", "SOMEONE ELSE").replace("2023 - 2027", ""), barcodes: ["99XYZ99"] })).toEqual([]);
  });
  it("says which part of the pattern is missing", () => {
    expect(cardProblems({ ...read, back: FRONT })).toEqual(["back"]);
    expect(cardProblems({ ...read, front: BACK })).toEqual(["front"]);
    expect(cardProblems({ ...read, barcodes: [] })).toEqual(["barcode"]);
  });
  it("typed details that are not on the card are only noted, for the sponsor", () => {
    const flags = (over = {}) => typedFlags(FRONT, ["23TST01"], { ...typed, ...over });
    expect(flags()).toEqual([]);
    expect(flags({ studentId: "23TST02" })).toEqual(["typed_id"]);
    expect(flags({ studentId: "23TSTO1" })).toEqual(["typed_id"]); // the letter O is not a zero
    expect(flags({ name: "Karthik Raja" })).toEqual(["typed_name"]);
    expect(flags({ passingYear: 2028 })).toEqual(["typed_year"]);
    expect(typedFlags("Name : MAALAVAN", ["23TST01"], typed)).toEqual([]); // batch not read: nothing is noted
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

describe("signs of editing: noted for a person, never a refusal", () => {
  const front = (over: { roll?: string; batch?: string; course?: string } = {}) => `Name : MAALAVAN S K\nCourse : ${over.course ?? "B.E - ECE"}\nRoll No.: ${over.roll ?? "23ECE01"}\n${over.batch ?? "2023 - 2027"}`;
  it("a card that agrees with itself has none", () => expect(textFlags(front(), ["23ECE01"])).toEqual([]));
  it("the printed roll number is not the barcode's", () => {
    expect(textFlags(front({ roll: "23ECE77" }), ["23ECE01"])).toEqual(["printed_roll"]);
    expect(textFlags(front({ roll: "23ECEO1" }), ["23ECE01"])).toEqual([]); // the reader confuses O and 0
    expect(textFlags(front({ roll: "23ECE77" }) + "\nRoll No.: 23ECE01", ["23ECE01"])).toEqual([]); // misread once, read right once
  });
  it("the roll number does not fit the batch; one year apart is a second-year entry", () => {
    expect(textFlags(front({ batch: "2021 - 2025" }), ["23ECE01"])).toEqual(["roll_batch"]);
    expect(textFlags(front({ batch: "2022 - 2026" }), ["23ECE01"])).toEqual([]);
  });
  it("the roll number does not fit the course; short forms do", () => {
    expect(textFlags(front({ course: "B.E - CIVIL" }), ["23ECE01"])).toEqual(["roll_course"]);
    expect(textFlags(front({ course: "B.E - MECH", roll: "23ME01" }), ["23ME01"])).toEqual([]);
  });
  it.each([["23CE01", "B.E - CIVIL"], ["24CSE112", "B.E - COMPUTER SCIENCE"], ["25IT08", "B.TECH - INFORMATION TECHNOLOGY"], ["24AD21", "B.TECH - AI & DS"], ["24CD05", "B.E - CSE (DS)"], ["25PE02", "M.E - POWER ELECTRONICS"], ["24MCA11", "MCA"], ["731123106001", "B.E - ECE"]])(
    "every department's card fits itself: %s, %s", (roll, course) => expect(textFlags(front({ roll, course, batch: `20${/^2\d/.test(roll) ? roll.slice(0, 2) : 23} - 2029` }), [roll])).toEqual([]));
  it("a very short name is found beside Name, and only there", () => {
    expect(nameOnCard("Name : OM S\nCourse : B.E - ECE", "Om S")).toBe(true);
    expect(nameOnCard("Name : RAVI S\nOM", "Om S")).toBe(false);
    expect(nameOnCard("Name : OM S", "S")).toBe(false);
  });
  it("nothing readable, or a roll number of another shape: nothing is noted", () => {
    expect(textFlags("", ["23ECE01"])).toEqual([]);
    expect(textFlags(front({ roll: "A1B2C3D" }), ["A1B2C3D"])).toEqual([]);
  });
  it("a copy saved again, smaller or darker, is the same picture; another card of the same design is not", async () => {
    const look = await pictureLook(side("front"));
    for (const copy of [sharp(side("front")).resize({ width: 600 }).jpeg({ quality: 50 }), sharp(side("front")).modulate({ brightness: 0.85 }).jpeg()])
      expect(samePicture(look, await pictureLook(await copy.toBuffer()))).toBe(true);
    expect(samePicture(look, await pictureLook(readFileSync(path.join(import.meta.dirname, "fixtures", "23TST05-edited-front.jpg"))))).toBe(false);
    expect(samePicture(Buffer.alloc(256), Buffer.alloc(256))).toBe(false); // blank tells nothing
  });
  it("every warning has words for staff", () => expect(Object.keys(CARD_WARNING).sort()).toEqual([...CARD_FLAGS, "same_picture"].sort()));
});

describe("reading real pictures", () => {
  afterAll(closeCardReader);
  it("reads the card and accepts it", async () => expect((await checkIdCard(side("front"), side("back"), typed)).problems).toEqual([]), 60_000);
  it("reads it lying on its side", async () => {
    const turned = (s: string, by: number) => sharp(side(s)).rotate(by).jpeg().toBuffer();
    expect((await checkIdCard(await turned("front", 90), await turned("back", 270), typed)).problems).toEqual([]);
  }, 90_000);
  it("refuses a wrong ID, the front sent twice, and a picture that is no card", async () => {
    expect((await checkIdCard(side("front"), side("back"), { studentId: "23TST99", name: "Someone Else", passingYear: 2029 }))).toMatchObject({ problems: [], flags: ["typed_id", "typed_name", "typed_year"] });
    expect((await checkIdCard(side("front"), side("front"), typed)).problems).toEqual(["back"]);
    const blank = await sharp({ create: { width: 800, height: 1100, channels: 3, background: "#a83" } }).jpeg().toBuffer();
    expect((await checkIdCard(blank, side("back"), typed)).problems).toEqual(["front"]);
  }, 120_000);
  it("accepts a card with another printed roll number, and one saved by an editor, but notes it", async () => {
    const edited = readFileSync(path.join(import.meta.dirname, "fixtures", "23TST05-edited-front.jpg"));
    expect(await checkIdCard(edited, side("back"), { studentId: "23TST05", name: "Maalavan", passingYear: 2027 })).toMatchObject({ problems: [], flags: expect.arrayContaining(["printed_roll"]) });
    const saved = await sharp(side("front")).withExif({ IFD0: { Software: "Adobe Photoshop 25.0" } }).jpeg().toBuffer();
    expect((await checkIdCard(saved, side("back"), typed)).flags).toContain("editor");
  }, 90_000);
  it("refuses a PDF and a broken picture, and still works afterwards", async () => {
    expect((await checkIdCard(Buffer.from("%PDF-1.7 x"), side("back"), typed)).problems).toEqual(["not_photo"]);
    expect((await checkIdCard(side("front").subarray(0, 900), side("back"), typed)).problems).toEqual(["not_photo"]);
    expect((await checkIdCard(side("front"), side("back"), typed)).problems).toEqual([]);
  }, 60_000);
});
