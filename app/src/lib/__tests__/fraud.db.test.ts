import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { allowanceFor } from "../allowance";
import { attachDocument, saveDraft, submitDraft } from "../claim-form";
import { claimTimeline, getClaim, moveClaim } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { sha256Hex } from "../file-check";
import { billKey, claimFlags, flagStudent, isStudentFlagged, lockFraudKeys } from "../fraud";
import { rescanPending } from "../documents";
import { rupees } from "../money";
import { ADVISORY_LOCKS } from "../locks";
import { istDate } from "../time";
import { FakeScanner } from "../virus-scan";
import { ADVANCE_PATH, categoryWith, student, walk } from "./claim-flow-helper";
import { infectedJpeg, jpeg, png } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { expectTruncateRefused } from "./truncate-helper";

describe.skipIf(!hasDb)("fraud checks (#38)", () => {
  const db = testPool();
  afterAll(() => db.end());

  const unique = () => randomUUID().slice(0, 8);
  /** A reimbursement ready to submit: with the given bill details and file. Submit it with .submit(). */
  async function prepare(o: { categoryId: string; studentId?: string; number?: string; vendor?: string; amount?: number; file?: Buffer; emergency?: boolean }) {
    const studentId = o.studentId ?? (await student(db));
    const view = await saveDraft(db, { studentPersonId: studentId, categoryId: o.categoryId, claimType: "reimbursement", amountPaise: rupees(o.amount ?? 1500), purpose: "Books",
      billNumber: o.number ?? `INV-${unique()}`, vendor: o.vendor ?? `Store ${unique()}`, billDate: istDate(new Date()), ...(o.emergency ? { emergencyKind: "medical" as const } : {}) }, new Date(), k);
    await attachDocument(db, { studentPersonId: studentId, claimId: view.claim.id, file: o.file ?? png() }, {}, new Date(), { scanner: new FakeScanner() }, k);
    return { id: view.claim.id, ref: view.claim.ref, studentId, submit: () => submitDraft(db, { claimId: view.claim.id, studentPersonId: studentId, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k) };
  }
  const submitted = async (o: Parameters<typeof prepare>[0]) => { const c = await prepare(o); const claim = await c.submit(); return { ...c, status: claim.status }; };
  const status = async (id: string) => (await getClaim(db, id))!.status;

  describe("the same file on another claim", () => {
    it("a second claim with the same file is flagged, and says which claim it matched; the first stays clean", async () => {
      const cat = await categoryWith(db), file = jpeg("shared");
      const first = await submitted({ categoryId: cat, file });
      const second = await submitted({ categoryId: cat, file });
      expect(first.status).not.toBe("flagged");
      expect(second.status).toBe("flagged");
      expect(await claimFlags(db, second.id)).toEqual([expect.objectContaining({ kind: "same_file", matchedClaimId: first.id, matchedRef: first.ref, detail: expect.stringContaining(first.ref) })]);
      expect(await claimFlags(db, first.id)).toEqual([]);
    });
    it("it does not matter whose claim it was: another student's file is a match too", async () => {
      const cat = await categoryWith(db), file = png("someone elses");
      await submitted({ categoryId: cat, file });
      expect((await submitted({ categoryId: cat, file })).status).toBe("flagged");
    });
    it("a different file with different bill details is clean, and the claim stays submitted with no flags", async () => {
      const cat = await categoryWith(db);
      await submitted({ categoryId: cat });
      const clean = await submitted({ categoryId: cat });
      expect(clean.status).not.toBe("flagged");
      expect(await claimFlags(db, clean.id)).toEqual([]);
    });
    it("a document whose newest version was found infected later still counts by its older clean version, on both sides", async () => {
      const cat = await categoryWith(db), shared = jpeg("older clean version");
      await submitted({ categoryId: cat, file: shared });
      const c = await prepare({ categoryId: cat, file: shared });
      const docId = (await db.query<{ id: string }>("SELECT id FROM documents WHERE subject_id = $1", [c.id])).rows[0]!.id;
      const down = new FakeScanner(); down.down = true;
      await attachDocument(db, { studentPersonId: c.studentId, claimId: c.id, file: infectedJpeg(), documentId: docId }, {}, new Date(), { scanner: down }, k); // waits in quarantine
      await rescanPending(db, { scanner: new FakeScanner() }, new Date(), k); // found infected later: wiped
      expect((await db.query<{ scan_status: string }>("SELECT scan_status FROM document_versions WHERE document_id = $1 AND version = 2", [docId])).rows[0]!.scan_status).toBe("infected");
      expect((await c.submit()).status).toBe("flagged"); // the file it can still rely on is the duplicate
    });
    it("the same file twice on ONE claim is not a duplicate (two pages that happen to be identical)", async () => {
      const cat = await categoryWith(db), file = jpeg("twice");
      const c = await prepare({ categoryId: cat, file });
      await attachDocument(db, { studentPersonId: c.studentId, claimId: c.id, file }, {}, new Date(), { scanner: new FakeScanner() }, k);
      expect((await c.submit()).status).not.toBe("flagged");
    });
    it("only the file a claim finally relied on counts: a replaced version is not a match, the current one is", async () => {
      const cat = await categoryWith(db), old = jpeg("replaced"), current = jpeg("kept");
      const c1 = await prepare({ categoryId: cat, file: old });
      const docId = (await db.query<{ id: string }>("SELECT id FROM documents WHERE subject_id = $1", [c1.id])).rows[0]!.id;
      await attachDocument(db, { studentPersonId: c1.studentId, claimId: c1.id, file: current, documentId: docId }, {}, new Date(), { scanner: new FakeScanner() }, k);
      await c1.submit();
      expect((await submitted({ categoryId: cat, file: old })).status).not.toBe("flagged"); // the first file was replaced, never relied on
      expect((await submitted({ categoryId: cat, file: current })).status).toBe("flagged");
    });
  });

  describe("the same bill details on another claim", () => {
    const base = { number: "INV-2026/001", vendor: "College Book Store", amount: 1500 };
    it("flags the same number, seller and amount even with a different file", async () => {
      const cat = await categoryWith(db), tag = unique();
      const first = await submitted({ categoryId: cat, number: `${base.number}-${tag}`, vendor: `${base.vendor} ${tag}`, amount: base.amount });
      const second = await submitted({ categoryId: cat, number: `${base.number}-${tag}`, vendor: `${base.vendor} ${tag}`, amount: base.amount });
      expect(second.status).toBe("flagged");
      expect(await claimFlags(db, second.id)).toEqual([expect.objectContaining({ kind: "same_bill", matchedRef: first.ref })]);
    });
    it("ignores capitals, spaces and punctuation in the number and the seller", async () => {
      for (const [number, vendor] of [["inv 2026 001 z", "college book store z"], ["INV-2026-001-Z", "College-Book Store!! z"], ["inv.2026.001.z", "COLLEGE BOOK STORE Z"]]) {
        const cat = await categoryWith(db), tag = unique();
        await submitted({ categoryId: cat, number: `INV-2026/001 ${tag}`.replace(/ /g, ""), vendor: `College Book Store ${tag}` });
        const again = await submitted({ categoryId: cat, number: `${number}${tag}`, vendor: `${vendor}${tag}`.replace(/ z/i, " ") });
        expect(again.status, `${number} / ${vendor}`).not.toBe("flagged"); // sanity: the tag stays part of the text, so these are different bills
      }
      const cat = await categoryWith(db), tag = unique();
      await submitted({ categoryId: cat, number: `INV-001-${tag}`, vendor: `College Store ${tag}` });
      for (const [number, vendor] of [[`inv 001 ${tag}`, `college-store ${tag}`], [`Inv/001/${tag}`, `COLLEGE STORE ${tag}.`], [` INV.001.${tag} `, `College   Store  ${tag}`]]) {
        expect((await submitted({ categoryId: cat, number, vendor })).status, `${number} / ${vendor}`).toBe("flagged");
      }
    });
    it("a different amount (even one paise), seller or number is a different bill", async () => {
      const cat = await categoryWith(db), tag = unique();
      await submitted({ categoryId: cat, number: `INV-${tag}`, vendor: `Store ${tag}`, amount: 1500 });
      expect((await submitted({ categoryId: cat, number: `INV-${tag}`, vendor: `Store ${tag}`, amount: 1500.01 })).status).not.toBe("flagged");
      expect((await submitted({ categoryId: cat, number: `INV-${tag}`, vendor: `Other ${tag}`, amount: 1500 })).status).not.toBe("flagged");
      expect((await submitted({ categoryId: cat, number: `INV-${tag}X`, vendor: `Store ${tag}`, amount: 1500 })).status).not.toBe("flagged");
    });
    it("the key is stored when the claim is submitted, only for a claim that has all three, and never changes after", async () => {
      const cat = await categoryWith(db), tag = unique();
      const c = await prepare({ categoryId: cat, number: `INV ${tag}`, vendor: `Store ${tag}`, amount: 1500 });
      const key = async () => (await db.query<{ bill_key: string | null }>("SELECT bill_key FROM claim_details WHERE claim_id = $1", [c.id])).rows[0]!.bill_key;
      expect(await key()).toBeNull(); // not before it is submitted
      await c.submit();
      expect(await key()).toBe(`inv${tag}|store${tag}|150000`);
      await expect(db.query("UPDATE claim_details SET bill_key = 'x' WHERE claim_id = $1", [c.id])).rejects.toThrow(/record and cannot change/);
    });
  });

  describe("only active claims count", () => {
    const flow = async (firstStatus: string | null) => {
      const cat = await categoryWith(db), tag = unique(), same = { number: `INV-${tag}`, vendor: `Store ${tag}`, amount: 1900 };
      const first = await submitted({ categoryId: cat, ...same });
      if (firstStatus) await walk(db, first.id, first.studentId, ...(ADVANCE_PATH[firstStatus as keyof typeof ADVANCE_PATH] ?? []));
      return (await submitted({ categoryId: cat, ...same })).status;
    };
    it("a rejected or cancelled claim does not count: its bill can be used again", async () => {
      expect(await flow("rejected")).not.toBe("flagged");
      expect(await flow("cancelled")).not.toBe("flagged");
    });
    it("a claim that is waiting, approved, paid or finished counts", async () => {
      for (const s of [null, "awaiting_approver", "approved", "ready_to_pay", "paid", "settled", "returned"]) expect(await flow(s), String(s)).toBe("flagged");
    });
    it("a draft does not count, and a draft that expired does not either (neither was ever submitted)", async () => {
      const cat = await categoryWith(db), tag = unique(), same = { categoryId: cat, number: `INV-${tag}`, vendor: `Store ${tag}`, amount: 1800 };
      const draft = await prepare(same);
      expect((await submitted(same)).status).not.toBe("flagged");
      await moveClaim(db, { claimId: draft.id, to: "expired", actor: { kind: "system" } }, new Date(), k);
      expect((await submitted(same)).status).toBe("flagged"); // the claim submitted above is active; the expired draft is not what matched
    });
  });

  describe("a claim that was rejected and is then appealed", () => {
    const rejectedThenSameBill = async (same: { number: string; vendor: string; amount: number }) => {
      const cat = await categoryWith(db);
      const a = await submitted({ categoryId: cat, ...same });
      await walk(db, a.id, a.studentId, ...ADVANCE_PATH.rejected!);
      const b = await submitted({ categoryId: cat, ...same });
      expect(b.status).not.toBe("flagged"); // the rejected claim does not count, so the new one is clean
      return { a, b, cat };
    };
    it("coming back into review, it is recorded as matching the newer claim, so the approver sees both are live", async () => {
      const tag = unique(), { a, b } = await rejectedThenSameBill({ number: `INV-${tag}`, vendor: `Store ${tag}`, amount: 1640 });
      expect(await claimFlags(db, a.id)).toEqual([]);
      await walk(db, a.id, a.studentId, "appealed");
      expect(await claimFlags(db, a.id)).toEqual([expect.objectContaining({ kind: "same_bill", matchedClaimId: b.id, matchedRef: b.ref })]);
    });
    it("the same file is recorded too, and appealing again does not repeat what is already recorded", async () => {
      const cat = await categoryWith(db), file = jpeg("appeal file");
      const a = await submitted({ categoryId: cat, file });
      await walk(db, a.id, a.studentId, ...ADVANCE_PATH.rejected!);
      const b = await submitted({ categoryId: cat, file });
      await walk(db, a.id, a.studentId, "appealed");
      await walk(db, a.id, a.studentId, "rejected", "appealed"); // rejected again, appealed again
      expect(await claimFlags(db, a.id)).toEqual([expect.objectContaining({ kind: "same_file", matchedClaimId: b.id })]);
    });
    it("an appeal that matches nothing records nothing", async () => {
      const cat = await categoryWith(db), a = await submitted({ categoryId: cat });
      await walk(db, a.id, a.studentId, ...ADVANCE_PATH.rejected!, "appealed");
      expect(await claimFlags(db, a.id)).toEqual([]);
      expect(await status(a.id)).toBe("appealed"); // and the claim itself is not moved
    });
  });

  describe("a flagged student", () => {
    it("after a write-off or a failed post-check, every claim the student submits is flagged for manual approval, with no other claim named", async () => {
      for (const reason of ["write_off", "failed_post_check"] as const) {
        const s = await student(db), cat = await categoryWith(db);
        expect(await isStudentFlagged(db, s)).toBe(false);
        await flagStudent(db, { personId: s, reason }, new Date(), k);
        expect(await isStudentFlagged(db, s)).toBe(true);
        const claim = await submitted({ categoryId: cat, studentId: s });
        expect(claim.status, reason).toBe("flagged");
        expect(await claimFlags(db, claim.id)).toEqual([expect.objectContaining({ kind: "student_flagged", matchedClaimId: null, matchedRef: null, detail: expect.stringContaining(reason === "write_off" ? "write-off" : "post-check") })]);
      }
    });
    it("other students are not affected, and claims submitted before the flag stay as they were", async () => {
      const s = await student(db), cat = await categoryWith(db);
      const before = await submitted({ categoryId: cat, studentId: s });
      await flagStudent(db, { personId: s, reason: "write_off" }, new Date(), k);
      expect(await status(before.id)).not.toBe("flagged");
      expect((await submitted({ categoryId: cat })).status).not.toBe("flagged");
    });
    it("flagging is recorded in the audit log", async () => {
      const s = await student(db);
      await flagStudent(db, { personId: s, reason: "failed_post_check" }, new Date(), k);
      expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'student.flagged' AND entity_id = $1", [s])).rows).toHaveLength(1);
    });
  });

  describe("what a flag records, and who learns what", () => {
    it("every hit is recorded: the same file and the same bill on one claim give two flags and one move to FLAGGED", async () => {
      const cat = await categoryWith(db), tag = unique(), file = jpeg("both");
      const first = await submitted({ categoryId: cat, file, number: `INV-${tag}`, vendor: `Store ${tag}` });
      const second = await submitted({ categoryId: cat, file, number: `INV-${tag}`, vendor: `Store ${tag}` });
      expect((await claimFlags(db, second.id)).map((f) => f.kind).sort()).toEqual(["same_bill", "same_file"]);
      expect((await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND to_status = 'flagged'", [second.id])).rows).toHaveLength(1);
      expect((await claimFlags(db, second.id)).every((f) => f.matchedRef === first.ref)).toBe(true);
    });
    it("a claim matching two different claims names both", async () => {
      const cat = await categoryWith(db), fileA = jpeg("a"), fileB = jpeg("b");
      const a = await submitted({ categoryId: cat, file: fileA }), b = await submitted({ categoryId: cat, file: fileB });
      const c = await prepare({ categoryId: cat, file: fileA });
      await attachDocument(db, { studentPersonId: c.studentId, claimId: c.id, file: fileB }, {}, new Date(), { scanner: new FakeScanner() }, k);
      await c.submit();
      expect((await claimFlags(db, c.id)).map((f) => f.matchedRef).sort()).toEqual([a.ref, b.ref].sort());
    });
    it("the student sees only that the claim is being checked: nothing about the claim it matched", async () => {
      const cat = await categoryWith(db), file = jpeg("secret match");
      const first = await submitted({ categoryId: cat, file });
      const second = await submitted({ categoryId: cat, file });
      const items = await claimTimeline(db, second.id, { kind: "student", personId: second.studentId });
      const flagged = items.find((i) => i.to === "flagged")!;
      expect(flagged.label).toBe("Being checked");
      expect(flagged.reason).toBe("automatic checks");
      expect(JSON.stringify(items)).not.toContain(first.ref);
      expect(JSON.stringify(items)).not.toContain(first.id);
    });
    it("the flag records are write-once and cannot be emptied", async () => {
      const cat = await categoryWith(db), file = jpeg("wo");
      await submitted({ categoryId: cat, file });
      const second = await submitted({ categoryId: cat, file });
      await expect(db.query("UPDATE claim_flags SET detail = 'nothing' WHERE claim_id = $1", [second.id])).rejects.toThrow(/write-once/);
      await expect(db.query("DELETE FROM claim_flags WHERE claim_id = $1", [second.id])).rejects.toThrow(/write-once/);
      const s = await student(db);
      await flagStudent(db, { personId: s, reason: "write_off" }, new Date(), k);
      await expect(db.query("DELETE FROM student_flags WHERE person_id = $1", [s])).rejects.toThrow(/write-once/);
      await expect(db.query("UPDATE student_flags SET reason = 'failed_post_check' WHERE person_id = $1", [s])).rejects.toThrow(/write-once/);
      await expectTruncateRefused(db, "claim_flags");
      await expectTruncateRefused(db, "student_flags");
    });
    it("the table refuses a flag that makes no sense: a claim matching itself, or a student flag naming a claim", async () => {
      const cat = await categoryWith(db), c = await submitted({ categoryId: cat });
      await expect(db.query("INSERT INTO claim_flags (claim_id, kind, matched_claim_id, detail, created_at) VALUES ($1,'same_file',$1,'x',now())", [c.id])).rejects.toThrow();
      await expect(db.query("INSERT INTO claim_flags (claim_id, kind, matched_claim_id, detail, created_at) VALUES ($1,'student_flagged',$1,'x',now())", [c.id])).rejects.toThrow();
      await expect(db.query("INSERT INTO claim_flags (claim_id, kind, matched_claim_id, detail, created_at) VALUES ($1,'same_file',NULL,'x',now())", [c.id])).rejects.toThrow();
      await expect(db.query("INSERT INTO claim_flags (claim_id, kind, detail, created_at) VALUES ($1,'unknown',NULL,now())", [c.id])).rejects.toThrow();
    });
  });

  describe("emergencies and the money", () => {
    it("an emergency claim goes through the same checks (it is not exempt from fraud checks, only from bill blocks)", async () => {
      const cat = await categoryWith(db, { emergency: true, claimTypes: ["reimbursement", "advance"] }), file = jpeg("emergency");
      await submitted({ categoryId: cat, file, emergency: true });
      expect((await submitted({ categoryId: cat, file, emergency: true })).status).toBe("flagged");
    });
    it("a flagged claim still counts against the category's Max until it is decided", async () => {
      const cat = await categoryWith(db, { period: "per_year", maxRupees: 5000 }), file = jpeg("counts");
      await submitted({ categoryId: cat, file, amount: 1000 });
      const s = await student(db);
      const flagged = await submitted({ categoryId: cat, file, amount: 1200, studentId: s });
      expect(flagged.status).toBe("flagged");
      const { currentVersion } = await import("../categories");
      expect((await allowanceFor(db, s, (await currentVersion(db, cat))!, new Date())).usedPaise).toBe(rupees(1200));
    });
  });

  describe("simultaneous duplicates (two tabs, two phones, two students)", () => {
    const outcomes = async (claims: { submit: () => Promise<{ status: string }> }[]) => (await Promise.all(claims.map((c) => c.submit()))).map((c) => (c.status === "flagged" ? "flagged" : "clean")).sort();
    it("the same file submitted at the same moment by two students gives one clean claim and one flag", async () => {
      for (let round = 0; round < 3; round++) {
        const cat = await categoryWith(db), file = jpeg(`race ${round}`);
        expect(await outcomes([await prepare({ categoryId: cat, file }), await prepare({ categoryId: cat, file })]), `round ${round}`).toEqual(["clean", "flagged"]);
      }
    });
    it("the same bill submitted at the same moment gives one clean claim and one flag", async () => {
      for (let round = 0; round < 3; round++) {
        const cat = await categoryWith(db), same = { categoryId: cat, number: `INV-${unique()}`, vendor: `Store ${unique()}`, amount: 1777 };
        expect(await outcomes([await prepare(same), await prepare(same)]), `round ${round}`).toEqual(["clean", "flagged"]);
      }
    });
    it("one student sending the same bill from two tabs at once gives one clean claim and one flag", async () => {
      const cat = await categoryWith(db), s = await student(db), same = { categoryId: cat, studentId: s, number: `INV-${unique()}`, vendor: `Store ${unique()}`, amount: 1650 };
      expect(await outcomes([await prepare(same), await prepare(same)])).toEqual(["clean", "flagged"]);
    });
    it("four at once: exactly one is clean and three are flagged", async () => {
      const cat = await categoryWith(db), file = jpeg("four");
      expect(await outcomes(await Promise.all([1, 2, 3, 4].map(() => prepare({ categoryId: cat, file }))))).toEqual(["clean", "flagged", "flagged", "flagged"]);
    });
    /** Holds the lock another claim would hold while it is being submitted, in its own transaction. */
    async function holdLock(...keys: (string | null)[]) {
      const client = await db.connect();
      await client.query("BEGIN");
      await lockFraudKeys(client, keys);
      return { release: async () => { await client.query("COMMIT"); client.release(); } };
    }
    const settledWithin = async (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
    it("the locks themselves: the same key makes claims take turns, different keys do not, and the order of several does not matter", async () => {
      const a = await holdLock("file-1", "file-2");
      const probe = async (key: string) => { // can this key be locked right now by somebody else?
        const c = await db.connect();
        try {
          const free = (await c.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1, hashtext($2)) AS ok", [ADVISORY_LOCKS.fraudKeys, key])).rows[0]!.ok;
          if (free) await c.query("SELECT pg_advisory_unlock($1, hashtext($2))", [ADVISORY_LOCKS.fraudKeys, key]);
          return free;
        } finally { c.release(); }
      };
      expect(await probe("file-1")).toBe(false); // held
      expect(await probe("file-2")).toBe(false);
      expect(await probe("another-file")).toBe(true); // not held
      await a.release();
      expect(await probe("file-1")).toBe(true); // free again once the holder is done
      const b = await holdLock("z", null, "a", "z"); // repeated, missing and out-of-order keys are fine
      await b.release();
    });
    it("a claim being submitted WAITS while another claim holding the same file is mid-submit, and goes on after", async () => {
      const cat = await categoryWith(db), file = jpeg("wait for file");
      const claim = await prepare({ categoryId: cat, file });
      const holder = await holdLock(sha256Hex(file));
      const done = claim.submit();
      expect(await settledWithin(done, 500)).toBe(false);
      await holder.release();
      expect((await done).status).not.toBe("flagged");
    });
    it("and the same for the bill: it waits while another claim with the same bill is mid-submit", async () => {
      const cat = await categoryWith(db), tag = unique(), same = { number: `INV-${tag}`, vendor: `Store ${tag}`, amount: 1530 };
      const claim = await prepare({ categoryId: cat, ...same });
      const holder = await holdLock(billKey({ billNumber: same.number, vendor: same.vendor, amountPaise: rupees(same.amount) }));
      const done = claim.submit();
      expect(await settledWithin(done, 500)).toBe(false);
      await holder.release();
      expect((await done).status).not.toBe("flagged");
    });
    it("a claim with a different file and bill is not held up by someone else's lock", async () => {
      const cat = await categoryWith(db), claim = await prepare({ categoryId: cat });
      const holder = await holdLock(sha256Hex(jpeg("unrelated")), "unrelated|bill|100");
      expect(await settledWithin(claim.submit(), 3000)).toBe(true);
      await holder.release();
    });
    it("claims that share two things in different order do not wait on each other forever", async () => {
      const cat = await categoryWith(db), tag = unique(), fileA = jpeg("x1"), fileB = jpeg("x2"), bill = { number: `INV-${tag}`, vendor: `Store ${tag}`, amount: 1410 };
      const one = await prepare({ categoryId: cat, file: fileA, ...bill });
      await attachDocument(db, { studentPersonId: one.studentId, claimId: one.id, file: fileB }, {}, new Date(), { scanner: new FakeScanner() }, k);
      const two = await prepare({ categoryId: cat, file: fileB, ...bill });
      await attachDocument(db, { studentPersonId: two.studentId, claimId: two.id, file: fileA }, {}, new Date(), { scanner: new FakeScanner() }, k);
      expect(await outcomes([one, two])).toEqual(["clean", "flagged"]); // and it finishes: no deadlock
    });
    it("claims with nothing in common are not held up by each other: all go through", async () => {
      const cat = await categoryWith(db);
      expect(await outcomes(await Promise.all([1, 2, 3].map(() => prepare({ categoryId: cat }))))).toEqual(["clean", "clean", "clean"]);
    });
  });
});
