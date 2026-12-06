import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claimBlocks } from "../claim-checks";
import { saveDraft } from "../claim-form";
import { getClaim } from "../claims";
import { confirmPayment, recordPayment } from "../payments";
import { istDate } from "../time";
import { categoryWith, student } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";

/** The claim types (#42): a reimbursement comes with its bill and has no bill clock; an advance is paid first and has one. */
describe.skipIf(!hasDb)("reimbursement and advance claims (#42)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });

  const clockOf = async (id: string) => (await db.query<{ bill_due_at: Date | null; bill_clock_started_at: Date | null; bill_clock_paused_at: Date | null }>("SELECT bill_due_at, bill_clock_started_at, bill_clock_paused_at FROM claims WHERE id = $1", [id])).rows[0]!;
  const clockEvents = async (id: string) => (await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND kind = 'bill_clock'", [id])).rows.length;
  const billNotes = async (person: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template LIKE 'bill.%'", [person])).rows.length;

  /**
   * A claim of the given type, paid and confirmed on a day of its own far ahead (a different one on each run): the daily payment limit
   * counts every payment recorded that day, and the other test files share today's.
   */
  async function paid(claimType: "reimbursement" | "advance") {
    const at = new Date(Date.UTC(2200, 0, 1, 6) + ((Date.now() % 300_000) + day++) * 86_400_000); // a different day for every call and (by the clock) every run, up to the year ~3000
    const r = await readyClaim(db, { amountRupees: 1500, claimType });
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await recordPayment(db, { claimId: r.claim.id, paidBy: payer, utr: utr(), mode: "imps", paidOn: istDate(at), amountPaise: r.due, fromAccount: "Trust SB" }, {}, at, { scanner }, k);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, at, k);
    return { ...r, at };
  }
  let day = 0;
  const paidReimbursement = () => paid("reimbursement");
  const paidAdvance = () => paid("advance");

  describe("a reimbursement has no bill clock", () => {
    it("once paid it is settled at once: no due date, no clock, no clock note, no bill reminder", async () => {
      const { s, claim } = await paidReimbursement();
      expect((await getClaim(db, claim.id))!.status).toBe("settled");
      expect(await clockOf(claim.id)).toEqual({ bill_due_at: null, bill_clock_started_at: null, bill_clock_paused_at: null });
      expect(await clockEvents(claim.id)).toBe(0);
      expect(await billNotes(s.personId)).toBe(0);
    });
    it("however long afterwards, the student is never blocked for its bill (the clock job only looks at paid advances with a due date, and it has none)", async () => {
      const { s, claim, at } = await paidReimbursement();
      const longAfter = new Date(at.getTime() + 400 * 86_400_000);
      expect((await getClaim(db, claim.id))!.status).toBe("settled");
      expect((await clockOf(claim.id)).bill_due_at).toBeNull();
      expect(await billNotes(s.personId)).toBe(0);
      // (Far ahead the student has graduated, so other blocks may apply; what matters is that no BILL ever blocks them.)
      for (const claimType of ["reimbursement", "advance"] as const) {
        const codes = (await claimBlocks(db, s.personId, { claimType }, longAfter)).map((b) => b.code);
        expect(codes).not.toContain("bill_overdue");
        expect(codes).not.toContain("unbilled_advance");
      }
    });
    it("an advance, the same way, does have one: that is the difference", async () => {
      const { s, claim } = await paidAdvance();
      expect((await getClaim(db, claim.id))!.status).toBe("paid");
      const c = await clockOf(claim.id);
      expect(c.bill_due_at).not.toBeNull();
      expect(c.bill_clock_started_at).not.toBeNull();
      expect(await clockEvents(claim.id)).toBe(1);
      expect(await billNotes(s.personId)).toBeGreaterThan(0);
    });
  });

  describe("an advance is paid first and blocks a second until its bill is verified", () => {
    it("a second advance is refused while the first has no verified bill, and a reimbursement is not", async () => {
      const { s } = await paidAdvance();
      const cat = await categoryWith(db, { claimTypes: ["reimbursement", "advance"] });
      await expect(saveDraft(db, { studentPersonId: s.personId, categoryId: cat, claimType: "advance", amountPaise: 90_000, purpose: "Second" }, new Date(), k)).rejects.toMatchObject({ code: "not_eligible", message: expect.stringContaining("bill is not verified") });
      await expect(saveDraft(db, { studentPersonId: s.personId, categoryId: cat, claimType: "reimbursement", amountPaise: 90_000, purpose: "Books" }, new Date(), k)).resolves.toBeTruthy();
    });
  });

  describe("the type is chosen after the category, from what the category offers", () => {
    it("a category that offers only reimbursements refuses an advance (every category must allow reimbursement); one that offers both takes either", async () => {
      const s = await student(db), onlyReimb = await categoryWith(db, { claimTypes: ["reimbursement"] }), both = await categoryWith(db, { claimTypes: ["reimbursement", "advance"] });
      const make = (categoryId: string, claimType: "advance" | "reimbursement") => saveDraft(db, { studentPersonId: s, categoryId, claimType, amountPaise: 50_000, purpose: "x" }, new Date(), k);
      await expect(make(onlyReimb, "advance")).rejects.toMatchObject({ code: "type_not_allowed", message: expect.stringContaining("does not allow") });
      await expect(make(onlyReimb, "reimbursement")).resolves.toBeTruthy();
      await expect(make(both, "reimbursement")).resolves.toBeTruthy();
    });
  });
});
