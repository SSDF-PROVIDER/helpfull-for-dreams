import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { buildJobs } from "../job-registry";
import { encryptBytes } from "../crypto";
import { documentsFor, listVersions, readDocumentVersion, rescanPending, uploadDocument } from "../documents";
import type { UploadInput } from "../documents";
import { UPLOAD, sha256Hex } from "../file-check";
import { createPerson, dataKey, destroyPersonData } from "../personal-data";
import { FakeScanner } from "../virus-scan";
import { infectedJpeg, jpeg, pdf, png } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("documents, versions and the virus scan (#33)", () => {
  const db = testPool();
  afterAll(() => db.end());

  const upload = (i: UploadInput, scanner = new FakeScanner()) => uploadDocument(db, i, {}, new Date(), { scanner }, k);
  /** A student who owns a bill, uploaded by themselves. */
  async function bill(file = pdf()) {
    const student = await createPerson(db, k);
    const claim = randomUUID();
    const up = await upload({ ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId: claim, file });
    return { student, claim, file, ...up };
  }
  const audits = async (documentId: string) => (await db.query<{ action: string; reason: string | null }>("SELECT action, reason FROM audit_events WHERE entity_id = $1 ORDER BY seq", [documentId])).rows;

  describe("storing", () => {
    it("a good file becomes version 1: scanned, fingerprinted, with who and when", async () => {
      const { student, file, documentId, versionId, ...up } = await bill();
      expect(up).toMatchObject({ version: 1, scanStatus: "clean", sha256: sha256Hex(file) });
      expect(await listVersions(db, documentId)).toEqual([expect.objectContaining({ id: versionId, version: 1, contentType: "application/pdf", sizeBytes: file.length, sha256: sha256Hex(file), scanStatus: "clean", uploadedBy: student, scannedAt: expect.any(Date), uploadedAt: expect.any(Date) })]);
    });
    it("the bytes are stored encrypted, not as the file", async () => {
      const { versionId, file } = await bill(pdf("secret-account-details"));
      const row = (await db.query<{ content_enc: Buffer }>("SELECT content_enc FROM document_versions WHERE id = $1", [versionId])).rows[0]!;
      expect(row.content_enc.includes(Buffer.from("secret-account-details"))).toBe(false);
      expect(row.content_enc.length).toBeGreaterThan(file.length); // plus the nonce and tag
    });
    it("JPEG, PNG and PDF are all accepted, and every document kind", async () => {
      const student = await createPerson(db, k);
      for (const [kind, file] of [["claim_proof", jpeg()], ["bill", png()], ["completion_proof", pdf()], ["bank_proof", jpeg()]] as const) {
        expect((await upload({ ownerPersonId: student, uploadedBy: student, kind, subjectType: "claim", subjectId: randomUUID(), file })).scanStatus).toBe("clean");
      }
    });
    it("a second upload makes a NEW version; the first is untouched", async () => {
      const first = await bill();
      const second = pdf("corrected bill");
      const v2 = await upload({ ownerPersonId: first.student, uploadedBy: first.student, documentId: first.documentId, file: second });
      expect(v2).toMatchObject({ documentId: first.documentId, version: 2, sha256: sha256Hex(second) });
      const versions = await listVersions(db, first.documentId);
      expect(versions.map((v) => [v.version, v.sha256])).toEqual([[2, sha256Hex(second)], [1, sha256Hex(first.file)]]);
      const open = (versionId: string) => readDocumentVersion(db, { versionId, viewer: { personId: first.student, roles: ["student"] }, allowedRoles: [], allowOwner: true }, {}, k);
      expect((await open(first.versionId)).bytes.equals(first.file)).toBe(true); // version 1 is still exactly what was sent
      expect((await open(v2.versionId)).bytes.equals(second)).toBe(true);
    });
    it("uploading the very same file again is still a new version (nothing is silently dropped)", async () => {
      const first = await bill();
      const again = await upload({ ownerPersonId: first.student, uploadedBy: first.student, documentId: first.documentId, file: first.file });
      expect(again.version).toBe(2);
      expect(again.sha256).toBe(first.sha256);
    });
    it("two uploads at the same moment get different version numbers", async () => {
      const first = await bill();
      const both = await Promise.all([1, 2, 3].map(() => upload({ ownerPersonId: first.student, uploadedBy: first.student, documentId: first.documentId, file: jpeg() })));
      expect(both.map((u) => u.version).sort()).toEqual([2, 3, 4]);
    });
    it("a person other than the owner can upload a new version only for the owner's document, and not for someone else's", async () => {
      const first = await bill();
      const stranger = await createPerson(db, k);
      await expect(upload({ ownerPersonId: stranger, uploadedBy: stranger, documentId: first.documentId, file: jpeg() })).rejects.toMatchObject({ code: "not_allowed", status: 403 });
      await expect(upload({ ownerPersonId: first.student, uploadedBy: first.student, documentId: randomUUID(), file: jpeg() })).rejects.toMatchObject({ code: "unknown_document", status: 404 });
      expect(await listVersions(db, first.documentId)).toHaveLength(1);
    });
    it("a new document must say what it is for", async () => {
      const student = await createPerson(db, k);
      await expect(upload({ ownerPersonId: student, uploadedBy: student, file: jpeg() })).rejects.toMatchObject({ code: "not_allowed" });
      await expect(upload({ ownerPersonId: student, uploadedBy: student, kind: "selfie" as never, subjectType: "claim", subjectId: "x", file: jpeg() })).rejects.toMatchObject({ code: "not_allowed" });
    });
    it("every upload is in the audit log with its fingerprint, and the chain stays intact", async () => {
      const first = await bill();
      await upload({ ownerPersonId: first.student, uploadedBy: first.student, documentId: first.documentId, file: pdf() });
      const rows = await audits(first.documentId);
      expect(rows.map((r) => r.action)).toEqual(["document.uploaded", "document.new_version"]);
      expect(rows[0]!.reason).toContain(first.sha256);
      expect(await verifyChain(db)).toMatchObject({ ok: true });
    });
  });

  describe("refusing", () => {
    it("an oversized file, a wrong type and an empty file are refused and nothing is stored", async () => {
      const student = await createPerson(db, k);
      const subjectId = randomUUID();
      const base = { ownerPersonId: student, uploadedBy: student, kind: "bill" as const, subjectType: "claim", subjectId };
      await expect(upload({ ...base, file: Buffer.concat([jpeg(), Buffer.alloc(UPLOAD.maxBytes)]) })).rejects.toMatchObject({ code: "too_large" });
      await expect(upload({ ...base, file: Buffer.from("MZ program") })).rejects.toMatchObject({ code: "bad_type" });
      await expect(upload({ ...base, file: Buffer.alloc(0) })).rejects.toMatchObject({ code: "empty" });
      expect(await documentsFor(db, "claim", subjectId)).toEqual([]);
    });
    it("an infected file is refused, nothing of it is kept, and the refusal is recorded by fingerprint", async () => {
      const student = await createPerson(db, k);
      const subjectId = randomUUID();
      const bad = infectedJpeg();
      await expect(upload({ ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId, file: bad })).rejects.toMatchObject({ code: "infected" });
      expect(await documentsFor(db, "claim", subjectId)).toEqual([]);
      expect((await db.query("SELECT 1 FROM documents WHERE owner_person_id = $1", [student])).rows).toHaveLength(0);
      const logged = await audits(sha256Hex(bad));
      expect(logged).toEqual([expect.objectContaining({ action: "document.refused_infected" })]);
    });
    it("an infected new version is refused and the earlier versions stay as they were", async () => {
      const first = await bill();
      await expect(upload({ ownerPersonId: first.student, uploadedBy: first.student, documentId: first.documentId, file: infectedJpeg() })).rejects.toMatchObject({ code: "infected" });
      expect(await listVersions(db, first.documentId)).toHaveLength(1);
    });
    it("the scan runs before a database transaction is held open, and a refused file never reaches the database", async () => {
      const scanner = new FakeScanner();
      const student = await createPerson(db, k);
      await uploadDocument(db, { ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId: randomUUID(), file: jpeg() }, {}, new Date(), { scanner }, k);
      expect(scanner.scanned).toBe(1);
      await expect(uploadDocument(db, { ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId: randomUUID(), file: Buffer.from("text") }, {}, new Date(), { scanner }, k)).rejects.toBeTruthy();
      expect(scanner.scanned).toBe(1); // a wrong-type file is refused before it is even scanned
    });
  });

  describe("quarantine when the scanner is down", () => {
    async function quarantined() {
      const down = new FakeScanner(); down.down = true;
      const student = await createPerson(db, k), approver = await makeStaff(db, "approver");
      const file = pdf("while-down");
      const up = await upload({ ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId: randomUUID(), file }, down);
      const open = (who: string, roles: ("student" | "approver")[], allowOwner = false) => readDocumentVersion(db, { versionId: up.versionId, viewer: { personId: who, roles }, allowedRoles: ["approver"], allowOwner }, {}, k);
      return { student, approver, file, up, open };
    }
    it("the file is accepted and shows as 'checking' (pending), with no scan time", async () => {
      const { up, student } = await quarantined();
      expect(up.scanStatus).toBe("pending");
      expect((await listVersions(db, up.documentId))[0]).toMatchObject({ scanStatus: "pending", scannedAt: null, uploadedBy: student });
    });
    it("nobody can open it while it is in quarantine: not the approver, and not the owner either", async () => {
      const { student, approver, open } = await quarantined();
      await expect(open(approver, ["approver"])).rejects.toMatchObject({ code: "not_scanned", status: 409 });
      await expect(open(student, ["student"], true)).rejects.toMatchObject({ code: "not_scanned" });
    });
    it("a later scan that passes makes it openable, byte for byte, and the opening is audited", async () => {
      const { up, approver, file, open } = await quarantined();
      expect(await rescanPending(db, { scanner: new FakeScanner() }, new Date(), k)).toMatchObject({ infected: 0 });
      expect((await listVersions(db, up.documentId))[0]).toMatchObject({ scanStatus: "clean", scannedAt: expect.any(Date) });
      const opened = await open(approver, ["approver"]);
      expect(opened.bytes.equals(file)).toBe(true);
      expect(opened.contentType).toBe("application/pdf");
      expect((await audits(up.documentId)).map((r) => r.action)).toEqual(["document.uploaded", "document.scan_passed", "view"]);
    });
    it("a later scan that finds a virus wipes the file, marks it infected, and it can never be opened", async () => {
      const down = new FakeScanner(); down.down = true;
      const student = await createPerson(db, k);
      const up = await upload({ ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId: randomUUID(), file: infectedJpeg() }, down);
      expect(up.scanStatus).toBe("pending");
      expect(await rescanPending(db, { scanner: new FakeScanner() }, new Date(), k)).toMatchObject({ infected: expect.any(Number) });
      const v = (await db.query<{ scan_status: string; content_enc: Buffer | null }>("SELECT scan_status, content_enc FROM document_versions WHERE id = $1", [up.versionId])).rows[0]!;
      expect(v).toEqual({ scan_status: "infected", content_enc: null });
      await expect(readDocumentVersion(db, { versionId: up.versionId, viewer: { personId: student, roles: ["student"] }, allowedRoles: [], allowOwner: true }, {}, k)).rejects.toMatchObject({ code: "infected", status: 410 });
      expect((await audits(up.documentId)).map((r) => r.action)).toContain("document.scan_infected");
    });
    it("while the scanner is still down, the rescan changes nothing and does not hammer it", async () => {
      const { up } = await quarantined();
      const down = new FakeScanner(); down.down = true;
      const r = await rescanPending(db, { scanner: down }, new Date(), k);
      expect(r).toMatchObject({ clean: 0, infected: 0 });
      expect(r.stillPending).toBeGreaterThanOrEqual(1);
      expect((await listVersions(db, up.documentId))[0]!.scanStatus).toBe("pending");
    });
    it("a person who was erased does not break the rescan", async () => {
      const { student, up } = await quarantined();
      await destroyPersonData(db, student);
      await expect(rescanPending(db, { scanner: new FakeScanner() }, new Date(), k)).resolves.toBeTruthy();
      expect((await listVersions(db, up.documentId))[0]!.scanStatus).toBe("pending"); // unreadable, so it can never be opened
    });
  });

  describe("the scheduled re-scan", () => {
    it("runs as a job every few minutes and reports what it did", async () => {
      const job = buildJobs().find((j) => j.name === "documents-rescan")!;
      expect(job).toBeTruthy();
      const down = new FakeScanner(); down.down = true;
      const student = await createPerson(db, k);
      const q = await upload({ ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId: randomUUID(), file: pdf("for the job") }, down);
      const result = await job.run({ pool: db, now: new Date() } as Parameters<typeof job.run>[0]);
      expect(result).toEqual({ clean: expect.any(Number), infected: expect.any(Number), stillPending: expect.any(Number) });
      expect((await listVersions(db, q.documentId))[0]!.scanStatus).toBe("clean"); // the default (fake) scanner is up, so quarantine ends
    });
  });

  describe("opening a document", () => {
    const open = (b: { versionId: string }, viewer: { personId: string; roles: ("student" | "approver" | "admin")[] }, allowedRoles: ("approver" | "sponsor")[] = ["approver"], allowOwner = false) =>
      readDocumentVersion(db, { versionId: b.versionId, viewer, allowedRoles, allowOwner }, { ip: "10.0.0.9" }, k);

    it("only the roles the caller allows (and the owner, if allowed) can open it; everyone else is refused", async () => {
      const b = await bill(), approver = await makeStaff(db, "approver"), admin = await makeStaff(db, "admin"), stranger = await createPerson(db, k);
      expect((await open(b, { personId: approver, roles: ["approver"] })).sha256).toBe(b.sha256);
      expect((await open(b, { personId: b.student, roles: ["student"] }, [], true)).sha256).toBe(b.sha256);
      await expect(open(b, { personId: admin, roles: ["admin"] })).rejects.toMatchObject({ code: "not_allowed", status: 403 });
      await expect(open(b, { personId: stranger, roles: ["student"] })).rejects.toMatchObject({ code: "not_allowed" });
      await expect(open(b, { personId: b.student, roles: ["student"] }, ["approver"], false)).rejects.toMatchObject({ code: "not_allowed" }); // owner not allowed unless the caller says so
      await expect(open({ versionId: randomUUID() }, { personId: approver, roles: ["approver"] })).rejects.toMatchObject({ code: "unknown_document", status: 404 });
    });
    it("every opening is written to the audit log with who looked", async () => {
      const b = await bill(), approver = await makeStaff(db, "approver");
      await open(b, { personId: approver, roles: ["approver"] });
      await open(b, { personId: approver, roles: ["approver"] });
      const views = (await db.query<{ actor_person_id: string; actor_role: string; ip: string }>("SELECT actor_person_id, actor_role, ip FROM audit_events WHERE action = 'view' AND entity_id = $1", [b.documentId])).rows;
      expect(views).toEqual([{ actor_person_id: approver, actor_role: "approver", ip: "10.0.0.9" }, { actor_person_id: approver, actor_role: "approver", ip: "10.0.0.9" }]);
    });
    it("a file that no longer matches its fingerprint is refused, not shown", async () => {
      const student = await createPerson(db, k), approver = await makeStaff(db, "approver");
      const d = (await db.query<{ id: string }>("INSERT INTO documents (owner_person_id, kind, subject_type, subject_id, created_by) VALUES ($1,'bill','claim',$2,$1) RETURNING id", [student, randomUUID()])).rows[0]!.id;
      const real = pdf("what was scanned"), swapped = pdf("something else");
      const enc = encryptBytes(await dataKey(db, student, k), student, "document", swapped);
      const v = (await db.query<{ id: string }>(
        "INSERT INTO document_versions (document_id, version, content_type, size_bytes, sha256, content_enc, scan_status, scanned_at, uploaded_by) VALUES ($1,1,'application/pdf',$2,$3,$4,'clean',now(),$5) RETURNING id",
        [d, real.length, sha256Hex(real), enc, student],
      )).rows[0]!;
      await expect(open({ versionId: v.id }, { personId: approver, roles: ["approver"] })).rejects.toMatchObject({ code: "corrupt" });
    });
    it("lists the newest version of each document that belongs to something", async () => {
      const b = await bill();
      await upload({ ownerPersonId: b.student, uploadedBy: b.student, documentId: b.documentId, file: jpeg() });
      await upload({ ownerPersonId: b.student, uploadedBy: b.student, kind: "claim_proof", subjectType: "claim", subjectId: b.claim, file: png() });
      const docs = await documentsFor(db, "claim", b.claim);
      expect(docs.map((d) => [d.kind, d.version]).sort()).toEqual([["bill", 2], ["claim_proof", 1]]);
      expect(await documentsFor(db, "claim", randomUUID())).toEqual([]);
    });
  });

  describe("the database protects the record", () => {
    it("a scanned version can never be changed or deleted", async () => {
      const b = await bill();
      await expect(db.query("UPDATE document_versions SET sha256 = repeat('a', 64) WHERE id = $1", [b.versionId])).rejects.toThrow(/immutable/);
      await expect(db.query("UPDATE document_versions SET scan_status = 'pending', scanned_at = NULL WHERE id = $1", [b.versionId])).rejects.toThrow(/immutable/);
      await expect(db.query("UPDATE document_versions SET content_enc = NULL, scan_status = 'infected' WHERE id = $1", [b.versionId])).rejects.toThrow(/immutable/);
      await expect(db.query("DELETE FROM document_versions WHERE id = $1", [b.versionId])).rejects.toThrow(/never deleted/);
    });
    it("a version in quarantine can only receive its scan result, never new content or a new fingerprint", async () => {
      const down = new FakeScanner(); down.down = true;
      const student = await createPerson(db, k);
      const q = await upload({ ownerPersonId: student, uploadedBy: student, kind: "bill", subjectType: "claim", subjectId: randomUUID(), file: pdf() }, down);
      await expect(db.query("UPDATE document_versions SET sha256 = repeat('b', 64) WHERE id = $1", [q.versionId])).rejects.toThrow(/content is immutable/);
      await expect(db.query("UPDATE document_versions SET uploaded_by = $2 WHERE id = $1", [q.versionId, await createPerson(db, k)])).rejects.toThrow(/content is immutable/);
      await expect(db.query("UPDATE document_versions SET content_enc = $2, scan_status = 'clean', scanned_at = now() WHERE id = $1", [q.versionId, Buffer.from("swapped")])).rejects.toThrow(/only be removed/);
      await db.query("UPDATE document_versions SET scan_status = 'clean', scanned_at = now() WHERE id = $1", [q.versionId]); // the scan result itself is allowed
    });
    it("the table refuses impossible rows: a bad fingerprint, a clean file with no scan time, a missing file that is not infected", async () => {
      const student = await createPerson(db, k);
      const d = (await db.query<{ id: string }>("INSERT INTO documents (owner_person_id, kind, subject_type, subject_id, created_by) VALUES ($1,'bill','claim','x',$1) RETURNING id", [student])).rows[0]!.id;
      const good = ["application/pdf", 10, "a".repeat(64), Buffer.from("x"), "clean"] as const;
      const insert = (over: Partial<Record<0 | 1 | 2 | 3 | 4, unknown>>, scanned: string, version: number) => {
        const p = [...good] as unknown[]; for (const [i, v] of Object.entries(over)) p[Number(i)] = v;
        return db.query(`INSERT INTO document_versions (document_id, version, content_type, size_bytes, sha256, content_enc, scan_status, scanned_at, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,${scanned},$8)`, [d, version, ...p, student]);
      };
      await insert({}, "now()", 1); // the control: a good row goes in
      await expect(insert({ 2: "not-a-hash" }, "now()", 2)).rejects.toThrow();
      await expect(insert({ 0: "application/zip" }, "now()", 3)).rejects.toThrow();
      await expect(insert({ 1: 0 }, "now()", 4)).rejects.toThrow();
      await expect(insert({}, "NULL", 5)).rejects.toThrow(); // clean but never scanned
      await expect(insert({ 3: null }, "now()", 6)).rejects.toThrow(); // no bytes, but not infected
      await expect(insert({}, "now()", 1)).rejects.toThrow(); // the same version number twice
    });
  });
});
