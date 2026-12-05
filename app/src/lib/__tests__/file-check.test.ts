import { describe, expect, it } from "vitest";
import { FileError, UPLOAD, fileProblem, inspectFile, sha256Hex } from "../file-check";
import { jpeg, pdf, png } from "./files";

describe("what a file must be", () => {
  it("a JPEG, PNG or PDF of a sensible size is accepted, and its type comes from its bytes", () => {
    expect(inspectFile(jpeg()).mime).toBe("image/jpeg");
    expect(inspectFile(png()).mime).toBe("image/png");
    expect(inspectFile(pdf()).mime).toBe("application/pdf");
  });
  it("the size limit is exact: the limit itself is fine, one byte more is not, and empty is not", () => {
    const atLimit = Buffer.concat([jpeg(), Buffer.alloc(UPLOAD.maxBytes)]).subarray(0, UPLOAD.maxBytes);
    expect(inspectFile(atLimit).sizeBytes).toBe(UPLOAD.maxBytes);
    expect(() => inspectFile(Buffer.concat([atLimit, Buffer.from([0])]))).toThrowError(expect.objectContaining({ code: "too_large" }));
    expect(() => inspectFile(Buffer.alloc(0))).toThrowError(expect.objectContaining({ code: "empty" }));
  });
  it("other files are refused whatever they are called: programs, text, web pages, archives", () => {
    for (const body of ["MZ\x90\x00 a program", "just text, renamed .jpg", "<html><script>alert(1)</script>", "PK\x03\x04 a zip", "GIF89a"]) {
      expect(() => inspectFile(Buffer.from(body, "latin1")), body).toThrowError(expect.objectContaining({ code: "bad_type" }));
    }
  });
  it("a refusal is a plain-words error with a status the API can use", () => {
    try { inspectFile(Buffer.from("text")); } catch (e) { expect(e).toBeInstanceOf(FileError); expect((e as FileError).status).toBe(400); expect((e as FileError).message).toContain("JPEG, PNG or PDF"); }
  });
  it("fileProblem says what is wrong in the same words, or nothing", () => {
    expect(fileProblem(jpeg())).toBeNull();
    expect(fileProblem(Buffer.alloc(0))).toContain(`${UPLOAD.maxBytes / (1024 * 1024)} MB`);
  });
  it("the fingerprint is the standard SHA-256", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); // the published test value
    const f = jpeg();
    expect(inspectFile(f).sha256).toBe(sha256Hex(f));
    expect(inspectFile(jpeg()).sha256).not.toBe(inspectFile(jpeg()).sha256);
  });
});
