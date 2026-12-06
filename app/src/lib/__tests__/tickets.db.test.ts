import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claimThread, postClaimMessage } from "../messages";
import { decideClaim } from "../review";
import { DAY_MS } from "../time";
import { withTransaction } from "../tx";
import { alertOverdueTickets, closeTicket, myTickets, openHelpTicket, openTicket, sponsorReply, sponsorTicket, sponsorTickets, studentReply, studentTicket } from "../tickets";
import { makeApprover } from "./approvers-helper";
import { categoryWith, student, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("messages and help tickets (#53)", () => {
  const db = testPool();
  // Each ticket tells every active sponsor, and the shared test database holds many: the emails this file queues are
  // set aside so a later file that sends the queue (the jobs test) does not have to send them all.
  afterAll(async () => {
    await db.query(`UPDATE notification_deliveries d SET status = 'skipped', error = 'left by the tickets test' FROM notifications n
                     WHERE n.id = d.notification_id AND d.status = 'queued' AND (n.template LIKE 'ticket.%' OR n.template LIKE 'claim.message%')`);
    await db.end();
  });
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;
  const claimOf = async () => submittedClaim(db, await student(db), await categoryWith(db), "advance", 500);

  describe("the message thread on a claim", () => {
    it("the assigned approver writes to the student and the student answers; each side is told; nobody else reads it", async () => {
      const ap = await makeApprover(db);
      const c = await claimOf();
      const staff = { kind: "staff" as const, personId: ap, roles: ["approver"] };
      const me = { kind: "student" as const, personId: c.studentPersonId };
      await postClaimMessage(db, { claimId: c.id, author: staff, body: "Which shop is the bill from?" });
      expect(await inbox(c.studentPersonId, "claim.message")).toBe(1);
      await postClaimMessage(db, { claimId: c.id, author: me, body: "The college store" });
      expect(await inbox(ap, "claim.message_from_student")).toBe(1);
      expect((await claimThread(db, c.id, me)).map((m) => [m.from, m.mine, m.body])).toEqual([["approver", false, "Which shop is the bill from?"], ["student", true, "The college store"]]);

      const other = await makeApprover(db);
      await expect(claimThread(db, c.id, { kind: "staff", personId: other, roles: ["approver"] })).rejects.toMatchObject({ code: "not_found" });
      await expect(postClaimMessage(db, { claimId: c.id, author: { kind: "student", personId: await student(db) }, body: "hi" })).rejects.toMatchObject({ code: "not_found" });
      await expect(postClaimMessage(db, { claimId: c.id, author: me, body: "  " })).rejects.toMatchObject({ code: "invalid" });
      await expect(db.query("UPDATE claim_messages SET body = 'changed' WHERE claim_id = $1", [c.id])).rejects.toThrow(/kept as written/);
    });

    it("once decided, the approver no longer has the thread; the student keeps it", async () => {
      const ap = await makeApprover(db);
      const c = await claimOf();
      await postClaimMessage(db, { claimId: c.id, author: { kind: "staff", personId: ap, roles: ["approver"] }, body: "Approving now" });
      await decideClaim(db, { claimId: c.id, personId: ap, roles: ["approver"], decision: { kind: "approve" } }, new Date(), k);
      await expect(claimThread(db, c.id, { kind: "staff", personId: ap, roles: ["approver"] })).rejects.toMatchObject({ code: "not_found" });
      expect(await claimThread(db, c.id, { kind: "student", personId: c.studentPersonId })).toHaveLength(1);
    });
  });

  describe("help tickets", () => {
    it("Help on a claim opens a ticket linked to it; the sponsors are told; it has 30 days for an answer", async () => {
      const s = await makeStaff(db, "sponsor");
      const c = await claimOf();
      const now = new Date();
      const tk = await openHelpTicket(db, { studentPersonId: c.studentPersonId, claimId: c.id, subject: "When will it be paid?", body: "It has been a week" }, now);
      expect(tk).toMatchObject({ claimId: c.id, claimRef: c.ref, kind: "help", status: "open" });
      expect(tk.ref).toMatch(/^TK-\d{6,}$/);
      expect(tk.respondBy.getTime()).toBe(now.getTime() + 30 * DAY_MS);
      expect(await inbox(s, "ticket.opened")).toBe(1);
      expect((await myTickets(db, c.studentPersonId)).map((x) => x.id)).toEqual([tk.id]);
      // Never on someone else's claim.
      await expect(openHelpTicket(db, { studentPersonId: await student(db), claimId: c.id, subject: "Not mine", body: "x" })).rejects.toMatchObject({ code: "not_found" });
    });

    it("a sponsor answers, the student replies (open again), a sponsor closes it; closed stays closed", async () => {
      const s = await makeStaff(db, "sponsor");
      const who = await student(db);
      const tk = await openHelpTicket(db, { studentPersonId: who, subject: "Bank details", body: "How do I change my bank?" });
      expect(await sponsorReply(db, { ticketId: tk.id, sponsorPersonId: s, body: "From Profile, with a code" })).toMatchObject({ status: "answered" });
      expect(await inbox(who, "ticket.answered")).toBe(1);
      expect(await studentReply(db, { ticketId: tk.id, studentPersonId: who, body: "It asks for a passbook photo" })).toMatchObject({ status: "open" });
      expect(await closeTicket(db, { ticketId: tk.id, sponsorPersonId: s, body: "Yes, upload it there" }, new Date(), k)).toMatchObject({ status: "closed" });
      expect(await inbox(who, "ticket.closed")).toBe(1);
      await expect(studentReply(db, { ticketId: tk.id, studentPersonId: who, body: "more" })).rejects.toMatchObject({ code: "closed" });
      await expect(sponsorReply(db, { ticketId: tk.id, sponsorPersonId: s, body: "more" })).rejects.toMatchObject({ code: "closed" });
      await expect(db.query("UPDATE tickets SET status = 'open', closed_at = NULL WHERE id = $1", [tk.id])).rejects.toThrow(/closed ticket stays closed/);
      const view = await studentTicket(db, tk.id, who);
      expect(view.messages.map((m) => m.from)).toEqual(["student", "sponsor", "student", "sponsor"]);
      await expect(studentTicket(db, tk.id, await student(db))).rejects.toMatchObject({ code: "not_found" });
      const sv = await sponsorTicket(db, tk.id, s, k);
      expect(sv.student.studentId).not.toBeNull();
    });

    it("the sponsors' list puts open tickets first; one past 30 days is raised with them once", async () => {
      const s = await makeStaff(db, "sponsor");
      const who = await student(db);
      const long = new Date(Date.now() - 31 * DAY_MS);
      const old = await openHelpTicket(db, { studentPersonId: who, subject: "Still waiting", body: "?" }, long);
      const list = await sponsorTickets(db);
      expect(list.find((x) => x.id === old.id)).toMatchObject({ overdue: true, status: "open" });
      await alertOverdueTickets(db, new Date());
      await alertOverdueTickets(db, new Date());
      expect((await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'ticket.overdue' AND vars->>'ticket' = $2", [s, old.ref])).rows).toHaveLength(1);
    });

    it("a 'not received' ticket (#63) is opened the same way, inside the caller's transaction", async () => {
      const c = await claimOf();
      const tk = await withTransaction(db, (x) => openTicket(x, { studentPersonId: c.studentPersonId, claimId: c.id, kind: "not_received", subject: "Payment not received", body: "UTR 123", author: "system" }, new Date()));
      expect(tk).toMatchObject({ kind: "not_received", claimId: c.id });
    });
  });
});
