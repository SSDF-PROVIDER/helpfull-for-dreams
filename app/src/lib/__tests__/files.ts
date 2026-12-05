import { randomUUID } from "node:crypto";
import { EICAR } from "../virus-scan";

/** Small files with the right first bytes, each different from the last (so a hash never repeats by accident). */
export const jpeg = (tag = "photo") => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`JFIF-FAKE-IMAGE-${tag}-${randomUUID()}`)]);
export const png = (tag = "photo") => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`PNG-FAKE-IMAGE-${tag}-${randomUUID()}`)]);
export const pdf = (tag = "bill") => Buffer.from(`%PDF-1.7 fake ${tag} ${randomUUID()}`);
/** A file that is a valid picture to the type check and carries the standard anti-virus test string. */
export const infectedJpeg = () => Buffer.concat([jpeg("infected"), Buffer.from(EICAR)]);
