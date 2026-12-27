import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { confirmDonation, recordDonation } from "../donations";
import { flagStudent } from "../fraud";
import { buildJobs } from "../job-registry";
import { latestSlot } from "../jobs";
import { rupees } from "../money";
import { confirmPayment, recordPayment } from "../payments";
import { requestRefund } from "../refunds";
import { approverReport, claimsReport, impactCsv, impactReport, loadReport, monthPeriod, periodOf, readImpact, sendMonthlyImpactReport, sendWeeklyApproverReport } from "../reports";
import { REJECT_REASONS, decideClaim } from "../review";
import type { RejectReason } from "../review";
import type { Decision } from "../review";
import { move } from "../ledger";
import { markReturned } from "../payment-returns";
import { DAY_MS, istDate, istMonth, istWeekday } from "../time";
import { withTransaction } from "../tx";
import { makeApprover } from "./approvers-helper";
import { ADVANCE_PATH, categoryWith, student, submittedClaim, walk } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";

const REASON = Object.keys(REJECT_REASONS)[0] as RejectReason;

describe.skipIf(!hasDb)("reports (#77)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const today = () => istDate(new Date());
  const thisMonth = () => periodOf(`${istMonth(new Date())}-01`, today());
  const impact = () => impactReport(db, thisMonth(), k);

  /** A confirmed donation from a new donor (two sponsors: one records, another confirms). */
  async function donate(rupeesGiven: number, name = `Donor ${Math.random().toString(36).slice(2, 8)}`) {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const d = await recordDonation(db, { recordedBy: a, donor: { name }, amountPaise: rupees(rupeesGiven), mode: "neft", bankReference: utr(), receivedOn: today() }, new Date(), k);
    await confirmDonation(db, { id: d.id, confirmedBy: b }, new Date(), k);
    const donor = (await db.query<{ donor_person_id: string }>("SELECT donor_person_id FROM donations WHERE id = $1", [d.id])).rows[0]!.donor_person_id;
    return { ...d, donor, sponsor: a };
  }

  describe("impact", () => {
    beforeEach(() => resumeIfPaused(db));

    it("ties to the ledger: every donation, the money out to students and the money in the bank agree", async () => {
      const r = await impact();
      expect(r.ledger).toMatchObject({ ties: true, problems: [] });
      expect(r.totals.givenPaise - r.totals.toStudentsPaise - r.totals.bankChargesPaise).toBe(r.totals.unusedPaise);
      expect(r.totals.unusedPaise).toBe(r.ledger.inBankPaise - r.ledger.pendingRefundsPaise);
      expect(r.totals.toStudentsPaise).toBe(r.ledger.studentSidePaise);
      for (const d of r.donors) expect(d.toStudentsPaise + d.bankChargesPaise + d.unusedPaise).toBe(d.givenPaise);
      expect(r.donors.reduce((s, d) => s + d.givenPaise, 0)).toBe(r.totals.givenPaise);
      expect(r.donors.reduce((s, d) => s + d.toStudentsPaise, 0)).toBe(r.totals.toStudentsPaise);
    });

    it("a donation counts once confirmed, a refund takes it back down, and it still ties", async () => {
      const before = await impact();
      const d = await donate(700);
      let r = await impact();
      expect(r.totals.givenPaise - before.totals.givenPaise).toBe(rupees(700));
      expect(r.donors.find((x) => x.donorPersonId === d.donor)).toMatchObject({ givenPaise: rupees(700), period: { givenPaise: rupees(700) } });
      await requestRefund(db, { type: "refund", donationId: d.id, amountPaise: rupees(200), reason: "asked to return part", requestedBy: d.sponsor }, new Date(), k);
      r = await impact();
      expect(r.donors.find((x) => x.donorPersonId === d.donor)!.givenPaise).toBe(rupees(500));
      expect(r.ledger).toMatchObject({ ties: true, problems: [] });
      expect(r.ledger.pendingRefundsPaise).toBeGreaterThanOrEqual(rupees(200)); // approved, not yet paid: still in the bank, no longer the fund's
    });

    it("a paid claim is money out to students, in its category, with no student named", async () => {
      const before = await impact();
      const { claim, due } = await readyClaim(db, { amountRupees: 100 });
      const sponsor = await makeStaff(db, "sponsor");
      const p = await recordPayment(db, { claimId: claim.id, paidBy: sponsor, utr: utr(), mode: "imps", paidOn: today(), amountPaise: due, fromAccount: "Trust SB ...4321" }, {}, new Date(), { scanner }, k);
      await confirmPayment(db, { paymentId: p.paymentId, confirmedBy: await makeStaff(db, "sponsor") }, new Date(), k);
      const r = await impact();
      expect(r.totals.toStudentsPaise - before.totals.toStudentsPaise).toBe(due);
      expect(r.totals.period.claims - before.totals.period.claims).toBe(1);
      expect(r.ledger).toMatchObject({ ties: true, problems: [] });
      // The bank sends it back: no longer money out to students.
      await withTransaction(db, (c) => markReturned(c, { paymentId: p.paymentId, returnedOn: today(), reason: "account closed", returnedBy: sponsor }, {}, new Date(), k));
      const back = await impact();
      expect(back.totals).toMatchObject({ toStudentsPaise: before.totals.toStudentsPaise, claims: before.totals.claims });
      expect(back.ledger).toMatchObject({ ties: true, problems: [] });
      const csv = impactCsv(r);
      expect(csv.split("\r\n")[0]).toContain("Students helped");
      expect(JSON.stringify(r)).not.toContain(claim.student); // no student is named or identified
    });

    it("bank charges are shown apart; other money out is not passed off as one, and the report says so", async () => {
      await donate(100);
      const before = await impact();
      await withTransaction(db, (c) => move(c, { kind: "bank.charge", createdBy: null, from: "trust_bank", to: "bank_charges", amountPaise: rupees(5) }));
      const charged = await impact();
      expect(charged.totals.bankChargesPaise - before.totals.bankChargesPaise).toBe(rupees(5));
      expect(charged.ledger.ties).toBe(true);
      const client = await db.connect(); // never committed: it would leave the shared database not tying
      try {
        await client.query("BEGIN");
        await move(client, { kind: "test.unexplained", createdBy: null, from: "trust_bank", to: "write_off_expense", amountPaise: rupees(7) });
        const r = await readImpact(client, thisMonth(), k);
        expect(r.ledger.ties).toBe(false);
        expect(r.ledger.problems.map((p) => p.text).join(" ")).toMatch(/bank charges/);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });

    it("a past month reads as it stood at its end: later money is not in it", async () => {
      const past = monthPeriod("2020-01");
      const a = await impactReport(db, past, k);
      await donate(300);
      expect(await impactReport(db, past, k)).toEqual(a);
      expect(a.ledger.ties).toBe(true);
    });

    it("a donor's name that would run as a spreadsheet formula is written as text", async () => {
      await donate(150, "=HYPERLINK(\"http://x\")");
      expect(impactCsv(await impact())).toContain(`"'=HYPERLINK(""http://x"")"`);
    });
  });

  describe("approvers", () => {
    // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
    beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
    const decide = (claimId: string, ap: string, decision: Decision) => decideClaim(db, { claimId, personId: ap, roles: ["approver"], decision }, new Date(), k);

    it("counts approvals, rejections, the approval rate, the average approved and overrides (approving a flagged claim)", async () => {
      const ap = await makeApprover(db, { limitRupees: 5000 });
      const cat = await categoryWith(db);
      const flaggedStudent = await student(db);
      await flagStudent(db, { personId: flaggedStudent, reason: "write_off" }, new Date(), k);
      const flagged = await submittedClaim(db, flaggedStudent, cat, "advance", 600);
      const plain = await submittedClaim(db, await student(db), cat, "advance", 400);
      const turnedDown = await submittedClaim(db, await student(db), cat, "advance", 300);
      const asked = await submittedClaim(db, await student(db), cat, "advance", 300);
      // Approving a flagged student's claim is an exceptional decision: it needs its reason (FR-14).
      await decideClaim(db, { claimId: flagged.id, personId: ap, roles: ["approver"], decision: { kind: "approve" }, exception: { rationale: "Spoke to the student; the bill is real." } }, new Date(), k);
      await decide(plain.id, ap, { kind: "approve" });
      await decide(turnedDown.id, ap, { kind: "reject", reason: REASON, note: "not covered" });
      await decide(asked.id, ap, { kind: "ask_info", question: "Which semester?" });

      const [row] = await approverReport(db, periodOf(today(), today()), { onlyPersonId: ap }, k);
      expect(row).toMatchObject({ personId: ap, status: "active", approvals: 2, rejections: 1, infoRequests: 1, approvalRatePercent: 67, averageApprovedPaise: rupees(500), overrides: 1 });
      // Nothing on another day.
      expect((await approverReport(db, periodOf("2020-01-01", "2020-01-02"), { onlyPersonId: ap }, k))[0]).toMatchObject({ approvals: 0, approvalRatePercent: null, averageApprovedPaise: null });
    });

    it("an approver sees only their own row; an admin sees no report; an approver cannot open the impact report", async () => {
      const ap = await makeApprover(db);
      const own = await loadReport(db, { personId: ap, roles: ["approver"] }, "approvers", {}, new Date(), k);
      expect(own).toMatchObject({ report: "approvers", own: true });
      expect(own.report === "approvers" && own.data.map((r) => r.personId)).toEqual([ap]);
      await expect(loadReport(db, { personId: ap, roles: ["approver"] }, "impact", {}, new Date(), k)).rejects.toMatchObject({ code: "forbidden", status: 403 });
      const admin = await makeStaff(db, "admin");
      await expect(loadReport(db, { personId: admin, roles: ["admin"] }, "approvers", {}, new Date(), k)).rejects.toMatchObject({ code: "forbidden" });
      const sponsor = await makeStaff(db, "sponsor");
      const all = await loadReport(db, { personId: sponsor, roles: ["sponsor"] }, "approvers", {}, new Date(), k);
      expect(all.report === "approvers" && all.data.length).toBeGreaterThan(1);
      await expect(loadReport(db, { personId: sponsor, roles: ["sponsor"] }, "claims", { by: "department" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    });
  });

  describe("claims by category and year", () => {
    it("counts what was submitted in the period and what became of it", async () => {
      await db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'");
      const ap = await makeApprover(db, { limitRupees: 5000 });
      const cat = await categoryWith(db);
      const s = await student(db);
      const a = await submittedClaim(db, s, cat, "advance", 400);
      const b = await submittedClaim(db, await student(db), cat, "advance", 300);
      await decideClaim(db, { claimId: b.id, personId: ap, roles: ["approver"], decision: { kind: "reject", reason: REASON, note: "not covered" } }, new Date(), k);
      const rows = await claimsReport(db, periodOf(today(), today()), "category");
      const row = rows.find((r) => r.key === cat)!;
      expect(row).toMatchObject({ submitted: 2, students: 2, requestedPaise: rupees(700), rejected: 1, paid: 0, open: 1 });
      expect(row.label).toMatch(/\S/);
      expect(a.id).not.toBe(b.id);
      const years = await claimsReport(db, periodOf(today(), today()), "academic_year");
      expect(years.every((r) => /^\d{4}-\d{2}$/.test(r.label))).toBe(true);
      expect((await claimsReport(db, periodOf(today(), today()), "passing_year")).reduce((t, r) => t + r.submitted, 0)).toBe(years.reduce((t, r) => t + r.submitted, 0));
    });
  });

  it("a claim whose money all came back is over, not still open", async () => {
    const cat = await categoryWith(db), s = await student(db);
    const c = await submittedClaim(db, s, cat, "advance", 400);
    await walk(db, c.id, s, ...ADVANCE_PATH.returned!);
    expect((await claimsReport(db, periodOf(today(), today()), "category")).find((r) => r.key === cat)).toMatchObject({ submitted: 1, closedUnpaid: 1, open: 0 });
  });

  describe("sent to the sponsors", () => {
    it("a late weekly run still covers the week before it was due", async () => {
      const sponsor = await makeStaff(db, "sponsor");
      const job = buildJobs().find((j) => j.name === "approver-report-weekly")!;
      const late = new Date();
      const slot = latestSlot(job.schedule, new Date(late.getTime() - 30 * DAY_MS));
      expect(istWeekday(slot)).toBe(1);
      await job.run({ pool: db, now: late, slot });
      const vars = (await db.query<{ vars: { from: string; to: string } }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = 'report.weekly_approvers'", [sponsor])).rows[0]!.vars;
      expect(vars).toMatchObject({ from: istDate(new Date(slot.getTime() - 7 * DAY_MS)), to: istDate(new Date(slot.getTime() - DAY_MS)) });
    });

    it("the weekly approver report and the monthly impact report reach every sponsor once", async () => {
      const sponsor = await makeStaff(db, "sponsor");
      const count = async (template: string) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE person_id = $1 AND template = $2", [sponsor, template])).rows[0]!.n;
      expect((await sendWeeklyApproverReport(db, new Date(), new Date(), k)).sent).toBeGreaterThanOrEqual(1);
      await sendWeeklyApproverReport(db, new Date(), new Date(), k);
      expect(await count("report.weekly_approvers")).toBe(1);
      const m = await sendMonthlyImpactReport(db, new Date(), new Date(), k);
      expect(m).toMatchObject({ ties: true });
      await sendMonthlyImpactReport(db, new Date(), new Date(), k);
      expect(await count("report.monthly_impact")).toBe(1);
    });
  });
});
