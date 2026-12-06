import { afterAll, describe, expect, it } from "vitest";
import { closeTicket, MESSAGE_LIMITS, openTicket, postToThread, replyToTicket, threadFor, ticketThread, ticketsOfStudent, waitingTickets } from "../messaging";
import type { MessageRole, Speaker } from "../messaging";
import { moveClaim, submitClaim } from "../claims";
import { listInbox } from "../notifications";
import { destroyPersonData } from "../personal-data";
import { approveRuleChange, currentRuleSet, proposeRuleChange } from "../settings";
import { deadlineAfterDays } from "../time";
import { makeApprover } from "./approvers-helper";
import { draftClaim } from "./claims-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";
import { expectTruncateRefused } from "./truncate-helper";

describe.skipIf(!hasDb)("messages and help tickets (#53)", () => {
  const db = testPool();
  afterAll(() => db.end());

  const as = (personId: string, role: MessageRole): Speaker => ({ personId, role });
  /**
   * A submitted claim of a new student, with the given approver assigned. With no approver it stays "submitted": the assignment job looks
   * at every claim waiting for an approver in the shared test database, and a hundred more of them make the job tests slow.
   */
  async function claimWith(approver: string | null = null, o: { submit?: boolean } = {}) {
    const c = await draftClaim(db, { amountRupees: 500 });
    if (o.submit !== false) {
      await submitClaim(db, { claimId: c.id, studentPersonId: c.student }, new Date(), k);
      if (approver) {
        await moveClaim(db, { claimId: c.id, to: "awaiting_approver", actor: { kind: "system" } }, new Date(), k);
        await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = now() WHERE id = $1", [c.id, approver]);
      }
    }
    return c;
  }
  const inbox = async (person: string, title: string) => (await listInbox(db, person)).filter((m) => m.title === title);
  const bodies = async (person: string) => (await listInbox(db, person)).map((m) => m.body).join(" | ");
  const post = (claimId: string, from: Speaker, body: unknown, at = new Date()) => postToThread(db, { claimId, from, body }, at, k);
  const thread = (claimId: string, viewer: Speaker) => threadFor(db, { claimId, viewer }, {}, k);
  const open = (c: { id: string; student: string }, body: unknown = "Where is my money?", kind: "help" | "not_received" = "help", at = new Date()) => openTicket(db, { studentPersonId: c.student, claimId: c.id, kind, body }, at, k);
  const reply = (ticketId: string, from: Speaker, body: unknown = "an answer", at = new Date()) => replyToTicket(db, { ticketId, from, body }, at, k);
  const status = async (id: string) => (await db.query<{ status: string; first_answered_at: Date | null }>("SELECT status, first_answered_at FROM tickets WHERE id = $1", [id])).rows[0]!;
  const sponsors = async () => [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")] as const;

  describe("the claim's own thread", () => {
    it("the student and the claim's approver can talk; each sees both sides, marked as theirs or not", async () => {
      const ap = await makeApprover(db), c = await claimWith(ap);
      await post(c.id, as(c.student, "student"), "Is the bill clear enough?");
      await post(c.id, as(ap, "approver"), "Yes, thank you.");
      const seen = await thread(c.id, as(ap, "approver"));
      expect(seen.map((m) => [m.fromRole, m.body, m.mine])).toEqual([["student", "Is the bill clear enough?", false], ["approver", "Yes, thank you.", true]]);
      expect((await thread(c.id, as(c.student, "student"))).map((m) => m.mine)).toEqual([true, false]);
    });
    it("only the people it belongs to: another student, another approver, someone claiming a role they do not hold, and a draft claim are all 'unknown'", async () => {
      const [ap, other] = [await makeApprover(db), await makeApprover(db)], c = await claimWith(ap), stranger = (await draftClaim(db)).student;
      const refused = { code: "not_found", status: 404 };
      await expect(thread(c.id, as(stranger, "student"))).rejects.toMatchObject(refused);
      await expect(thread(c.id, as(other, "approver"))).rejects.toMatchObject(refused);
      const sponsor = await makeStaff(db, "sponsor");
      await expect(thread(c.id, as(sponsor, "approver"))).rejects.toMatchObject(refused); // a sponsor is not an approver
      await expect(post(c.id, as(c.student, "sponsor"), "x")).rejects.toMatchObject(refused); // a student cannot speak as a sponsor
      const draft = await claimWith(null, { submit: false });
      await expect(post(draft.id, as(draft.student, "student"), "x")).rejects.toMatchObject(refused);
      await expect(thread("not-an-id", as(c.student, "student"))).rejects.toMatchObject(refused);
    });
    it("an approver who is no longer the claim's approver, or no longer active, loses it", async () => {
      const [first, second] = [await makeApprover(db), await makeApprover(db)], c = await claimWith(first);
      await post(c.id, as(first, "approver"), "hello");
      await db.query("UPDATE claims SET assigned_approver_id = $2 WHERE id = $1", [c.id, second]);
      await expect(thread(c.id, as(first, "approver"))).rejects.toMatchObject({ code: "not_found" });
      expect(await thread(c.id, as(second, "approver"))).toHaveLength(1); // the new approver sees what was said
      await db.query("UPDATE approvers SET status = 'deactivated' WHERE person_id = $1", [second]);
      await expect(thread(c.id, as(second, "approver"))).rejects.toMatchObject({ code: "not_found" });
    });
    it("a sponsor may join any claim's conversation", async () => {
      const sponsor = await makeStaff(db, "sponsor"), c = await claimWith(null);
      await post(c.id, as(sponsor, "sponsor"), "A sponsor here.");
      expect((await thread(c.id, as(c.student, "student")))[0]).toMatchObject({ fromRole: "sponsor", body: "A sponsor here." });
    });
    it("words are trimmed, must not be empty, and are limited (the limit itself is allowed)", async () => {
      const c = await claimWith(null), me = as(c.student, "student");
      for (const bad of ["", "   \n ", null, undefined, 42]) await expect(post(c.id, me, bad), String(bad)).rejects.toMatchObject({ code: "no_text" });
      await expect(post(c.id, me, "x".repeat(MESSAGE_LIMITS.bodyMax + 1))).rejects.toMatchObject({ code: "message_too_long" });
      await post(c.id, me, "x".repeat(MESSAGE_LIMITS.bodyMax));
      await post(c.id, me, "  padded  ");
      expect((await thread(c.id, me)).map((m) => m.body?.length)).toEqual([MESSAGE_LIMITS.bodyMax, 6]);
    });
    it("is encrypted under the student's key: the stored text is not the words, and erasing the student's data erases the conversation", async () => {
      const ap = await makeApprover(db), c = await claimWith(ap);
      await post(c.id, as(c.student, "student"), "my secret words 12345");
      await post(c.id, as(ap, "approver"), "and a reply");
      const stored = (await db.query<{ body_enc: string }>("SELECT body_enc FROM messages WHERE claim_id = $1", [c.id])).rows.map((r) => r.body_enc).join();
      expect(stored).not.toContain("secret");
      expect(stored).not.toContain("reply");
      await destroyPersonData(db, c.student);
      const after = await thread(c.id, as(ap, "approver"));
      expect(after.map((m) => m.body)).toEqual([null, null]); // both sides gone, nothing thrown
      expect(after).toHaveLength(2);
    });
    it("once the student's details are erased nothing more can be added: a clean refusal (409), not a crash, for the thread and for a ticket", async () => {
      const ap = await makeApprover(db), sponsor = await makeStaff(db, "sponsor"), c = await claimWith(ap), { ticketId } = await open(c);
      await destroyPersonData(db, c.student);
      await expect(post(c.id, as(ap, "approver"), "too late")).rejects.toMatchObject({ code: "erased", status: 409 });
      await expect(post(c.id, as(sponsor, "sponsor"), "too late")).rejects.toMatchObject({ code: "erased" });
      await expect(reply(ticketId, as(sponsor, "sponsor"), "too late")).rejects.toMatchObject({ code: "erased" });
      expect((await status(ticketId)).status).toBe("open"); // nothing half-done: the failed reply did not mark it answered
      const other = await claimWith(null);
      await destroyPersonData(db, other.student);
      await expect(open(other)).rejects.toMatchObject({ code: "erased" });
      expect(await ticketsOfStudent(db, other.student)).toEqual([]); // and no ticket was left behind
    });
    it("a message in a ticket must be on that ticket's claim (the database refuses a mismatch, which could never be corrected afterwards)", async () => {
      const [a, b] = [await claimWith(null), await claimWith(null)], { ticketId } = await open(a);
      await expect(db.query("INSERT INTO messages (claim_id, ticket_id, from_person_id, from_role, body_enc, sent_at) VALUES ($1,$2,$3,'student','x',now())", [b.id, ticketId, a.student])).rejects.toThrow(/foreign key|violates/);
      await db.query("INSERT INTO messages (claim_id, ticket_id, from_person_id, from_role, body_enc, sent_at) VALUES ($1,NULL,$2,'student','x',now())", [b.id, b.student]); // the claim's own thread has no ticket: allowed
    });
    it("is a record that is never edited, deleted or emptied", async () => {
      const c = await claimWith(null);
      await post(c.id, as(c.student, "student"), "kept");
      await expect(db.query("UPDATE messages SET body_enc = 'x' WHERE claim_id = $1", [c.id])).rejects.toThrow(/never edited or deleted/);
      await expect(db.query("DELETE FROM messages WHERE claim_id = $1", [c.id])).rejects.toThrow(/never edited or deleted/);
      await expectTruncateRefused(db, "messages");
    });

    describe("telling the other side", () => {
      it("the student's message tells the claim's approver, the approver's tells the student, and neither notification carries the words", async () => {
        const ap = await makeApprover(db), c = await claimWith(ap);
        await post(c.id, as(c.student, "student"), "words about my illness");
        await post(c.id, as(ap, "approver"), "words about your documents");
        expect(await inbox(ap, "New message")).toHaveLength(1);
        expect(await inbox(c.student, "New message")).toHaveLength(1);
        for (const who of [ap, c.student]) { expect(await bodies(who)).toContain(c.ref); expect(await bodies(who)).not.toMatch(/illness|documents/); }
      });
      it("a sponsor's message tells the student AND the claim's approver; nobody is told of their own message", async () => {
        const ap = await makeApprover(db), sponsor = await makeStaff(db, "sponsor"), c = await claimWith(ap);
        await post(c.id, as(sponsor, "sponsor"), "from the fund");
        expect(await inbox(c.student, "New message")).toHaveLength(1);
        expect(await inbox(ap, "New message")).toHaveLength(1);
        expect(await inbox(sponsor, "New message")).toHaveLength(0);
        await post(c.id, as(ap, "approver"), "from me");
        expect(await inbox(ap, "New message")).toHaveLength(1); // not told of their own
        expect(await inbox(c.student, "New message")).toHaveLength(2);
      });
      it("an approver who is no longer active is not told", async () => {
        const ap = await makeApprover(db), c = await claimWith(ap);
        await db.query("UPDATE approvers SET status = 'paused', pause_reason = 'test' WHERE person_id = $1", [ap]);
        await post(c.id, as(c.student, "student"), "hello");
        expect(await inbox(ap, "New message")).toHaveLength(0);
      });
      it("with no approver yet, the message is kept and nobody is told", async () => {
        const c = await claimWith(null);
        await post(c.id, as(c.student, "student"), "anyone there?");
        expect(await thread(c.id, as(c.student, "student"))).toHaveLength(1);
        expect(await inbox(c.student, "New message")).toHaveLength(0);
      });
    });

    describe("who looked is recorded", () => {
      const views = async (actor: string, student: string) => (await db.query("SELECT 1 FROM audit_events WHERE actor_person_id = $1 AND action = 'view' AND subject_person_id = $2", [actor, student])).rows.length;
      it("an approver or sponsor reading a student's conversation is a logged view; the student reading their own is not", async () => {
        const ap = await makeApprover(db), sponsor = await makeStaff(db, "sponsor"), c = await claimWith(ap);
        await thread(c.id, as(c.student, "student"));
        expect(await views(c.student, c.student)).toBe(0);
        await thread(c.id, as(ap, "approver"));
        await thread(c.id, as(ap, "approver"));
        await thread(c.id, as(sponsor, "sponsor"));
        expect(await views(ap, c.student)).toBe(2);
        expect(await views(sponsor, c.student)).toBe(1);
      });
    });
  });

  describe("help tickets", () => {
    it("a student opens one on their own claim: the first message is kept, the sponsors are told, and the answer is due after the response target in the rules", async () => {
      const sponsor = await makeStaff(db, "sponsor"), c = await claimWith(null), at = new Date();
      const { ticketId } = await open(c, "I cannot see my claim move.", "help", at);
      const t = (await ticketThread(db, { ticketId, viewer: as(c.student, "student") }, {}, k));
      expect(t.ticket).toMatchObject({ claimId: c.id, claimRef: c.ref, studentPersonId: c.student, kind: "help", status: "open", firstAnsweredAt: null, closedAt: null });
      expect(t.ticket.dueAt).toEqual(deadlineAfterDays(at, (await currentRuleSet(db)).values.ticket_response_days));
      expect(t.messages.map((m) => [m.fromRole, m.body])).toEqual([["student", "I cannot see my claim move."]]);
      const told = await inbox(sponsor, "A student asked for help");
      expect(told.some((m) => m.body.includes(c.ref))).toBe(true);
      expect(await bodies(sponsor)).not.toContain("move"); // never the words
    });
    it("only for their own claim that has been sent: someone else's, a draft and an unknown claim all say 'unknown'", async () => {
      const c = await claimWith(null), stranger = await draftClaim(db), draft = await claimWith(null, { submit: false });
      await expect(openTicket(db, { studentPersonId: stranger.student, claimId: c.id, kind: "help", body: "x" }, new Date(), k)).rejects.toMatchObject({ code: "not_found", status: 404 });
      await expect(open(draft)).rejects.toMatchObject({ code: "not_found" });
      await expect(openTicket(db, { studentPersonId: c.student, claimId: "nope", kind: "help", body: "x" }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });
      await expect(open(c, "   ")).rejects.toMatchObject({ code: "no_text" });
    });
    it("one open ticket of each kind per claim: asking again points to the open one; a 'not received' report is its own kind", async () => {
      const c = await claimWith(null);
      const first = await open(c);
      await expect(open(c, "again")).rejects.toMatchObject({ code: "already_open", status: 409, extra: { ticketId: first.ticketId } });
      const other = await open(c, "money missing", "not_received");
      expect(other.ticketId).not.toBe(first.ticketId);
      await expect(open(c, "again", "not_received")).rejects.toMatchObject({ code: "already_open" });
      expect((await ticketsOfStudent(db, c.student)).map((t) => t.kind).sort()).toEqual(["help", "not_received"]);
    });
    it("two requests at the same moment open one ticket", async () => {
      const c = await claimWith(null);
      const results = await Promise.allSettled([open(c, "a"), open(c, "b"), open(c, "c")]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((await ticketsOfStudent(db, c.student))).toHaveLength(1);
    });
    it("a sponsor's reply marks it answered, notifies the student, and the first answer time is kept; a student's reply opens it again and tells the sponsors", async () => {
      const [s1, s2] = await sponsors(), c = await claimWith(null), me = as(c.student, "student");
      const { ticketId } = await open(c);
      const answered = new Date(Date.now() + 1000), later = new Date(Date.now() + 5000);
      await reply(ticketId, as(s1, "sponsor"), "We are checking.", answered);
      expect(await status(ticketId)).toMatchObject({ status: "answered", first_answered_at: answered });
      expect(await inbox(c.student, "Your help request has an answer")).toHaveLength(1);
      await reply(ticketId, me, "Thank you, one more thing.");
      expect((await status(ticketId)).status).toBe("open");
      expect((await inbox(s2, "A student replied")).some((m) => m.body.includes(c.ref))).toBe(true);
      await reply(ticketId, as(s2, "sponsor"), "Done.", later);
      expect(await status(ticketId)).toMatchObject({ status: "answered", first_answered_at: answered }); // the first answer is what counts
      expect((await ticketThread(db, { ticketId, viewer: as(s1, "sponsor") }, {}, k)).messages.map((m) => m.fromRole)).toEqual(["student", "sponsor", "student", "sponsor"]);
      expect(await bodies(c.student)).not.toMatch(/checking|Done/);
    });
    it("is between the student and the sponsors only: an approver, another student, and someone claiming a role they do not hold see nothing", async () => {
      const ap = await makeApprover(db), c = await claimWith(ap), { ticketId } = await open(c), stranger = (await draftClaim(db)).student;
      const refused = { code: "not_found", status: 404 };
      await expect(ticketThread(db, { ticketId, viewer: as(ap, "approver") }, {}, k)).rejects.toMatchObject(refused);
      await expect(reply(ticketId, as(ap, "approver"))).rejects.toMatchObject(refused);
      await expect(ticketThread(db, { ticketId, viewer: as(stranger, "student") }, {}, k)).rejects.toMatchObject(refused);
      await expect(reply(ticketId, as(stranger, "student"))).rejects.toMatchObject(refused);
      await expect(ticketThread(db, { ticketId, viewer: as(c.student, "sponsor") }, {}, k)).rejects.toMatchObject(refused);
      await expect(ticketThread(db, { ticketId: "nope", viewer: as(c.student, "student") }, {}, k)).rejects.toMatchObject(refused);
    });
    it("a sponsor reading it is a logged view; the student reading their own is not", async () => {
      const sponsor = await makeStaff(db, "sponsor"), c = await claimWith(null), { ticketId } = await open(c);
      await ticketThread(db, { ticketId, viewer: as(c.student, "student") }, {}, k);
      await ticketThread(db, { ticketId, viewer: as(sponsor, "sponsor") }, {}, k);
      const n = async (actor: string) => (await db.query("SELECT 1 FROM audit_events WHERE actor_person_id = $1 AND action = 'view' AND subject_person_id = $2", [actor, c.student])).rows.length;
      expect(await n(c.student)).toBe(0);
      expect(await n(sponsor)).toBe(1);
    });
    it("a sponsor closes it for good: the student is told, nobody can add to it, it cannot be closed twice, and a new one can be opened", async () => {
      const sponsor = await makeStaff(db, "sponsor"), c = await claimWith(null), { ticketId } = await open(c);
      await expect(closeTicket(db, { ticketId, sponsorPersonId: c.student })).rejects.toMatchObject({ code: "not_found" }); // not a sponsor
      await closeTicket(db, { ticketId, sponsorPersonId: sponsor }, new Date());
      expect((await status(ticketId)).status).toBe("closed");
      expect(await inbox(c.student, "Your help request is closed")).toHaveLength(1);
      await expect(reply(ticketId, as(sponsor, "sponsor"))).rejects.toMatchObject({ code: "ticket_closed", status: 409 });
      await expect(reply(ticketId, as(c.student, "student"))).rejects.toMatchObject({ code: "ticket_closed" });
      await expect(closeTicket(db, { ticketId, sponsorPersonId: sponsor })).rejects.toMatchObject({ code: "ticket_closed" });
      expect((await ticketThread(db, { ticketId, viewer: as(c.student, "student") }, {}, k)).messages).toHaveLength(1); // still readable
      expect((await open(c, "still stuck")).ticketId).not.toBe(ticketId);
    });
    it("the response target comes from the rules: changed, a new ticket follows it and an earlier one keeps its own date", async () => {
      const [a, b] = await sponsors(), before = (await currentRuleSet(db)).values.ticket_response_days, c1 = await claimWith(null), c2 = await claimWith(null), at = new Date();
      const change = async (n: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { ticket_response_days: n }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
      const dueOf = async (id: string) => (await ticketThread(db, { ticketId: id, viewer: as(a, "sponsor") }, {}, k)).ticket.dueAt;
      try {
        const early = (await open(c1, "x", "help", at)).ticketId;
        const next = before === 7 ? 8 : 7;
        await change(next);
        const late = (await open(c2, "x", "help", at)).ticketId;
        expect(await dueOf(early)).toEqual(deadlineAfterDays(at, before));
        expect(await dueOf(late)).toEqual(deadlineAfterDays(at, next));
      } finally { await change(before); }
    });

    describe("the lists", () => {
      it("a student sees only their own requests, newest first", async () => {
        const c = await claimWith(null), c2 = await draftClaim(db, { student: c.student }); // same student, second claim
        await submitClaim(db, { claimId: c2.id, studentPersonId: c.student }, new Date(), k);
        await open(c, "first", "help", new Date(Date.now() - 60_000));
        await open(c2, "second", "help", new Date());
        const mine = await ticketsOfStudent(db, c.student);
        expect(mine.map((t) => t.claimRef)).toEqual([c2.ref, c.ref]);
        expect(await ticketsOfStudent(db, (await draftClaim(db)).student)).toEqual([]);
      });
      it("a ticket answered in time is not overdue again when the student writes back, and comes after the ones never answered", async () => {
        const sponsor = await makeStaff(db, "sponsor"), now = new Date(), day = 86_400_000, days = (await currentRuleSet(db)).values.ticket_response_days;
        const [never, back] = [await claimWith(null), await claimWith(null)];
        const tNever = (await open(never, "x", "help", new Date(now.getTime() - (days + 3) * day))).ticketId;
        const tBack = (await open(back, "x", "help", new Date(now.getTime() - (days + 5) * day))).ticketId; // opened longer ago than the other
        await reply(tBack, as(sponsor, "sponsor"), "answered in time", new Date(now.getTime() - (days + 4) * day)); // answered the next day
        await reply(tBack, as(back.student, "student"), "one more thing", now); // the student writes back, long after the due date
        const list = (await waitingTickets(db, now)).filter((t) => [tNever, tBack].includes(t.id));
        expect(list.map((t) => [t.id, t.status, t.overdue])).toEqual([[tNever, "open", true], [tBack, "open", false]]);
      });
      it("sponsors see what is not closed: unanswered first by due date, answered after, overdue flagged; closed ones never", async () => {
        const sponsor = await makeStaff(db, "sponsor"), now = new Date();
        const [soon, late, done, gone] = [await claimWith(null), await claimWith(null), await claimWith(null), await claimWith(null)];
        const days = (await currentRuleSet(db)).values.ticket_response_days;
        const tSoon = (await open(soon, "x", "help", new Date(now.getTime() - (days - 2) * 86_400_000))).ticketId;
        const tLate = (await open(late, "x", "help", new Date(now.getTime() - (days + 5) * 86_400_000))).ticketId;
        const tDone = (await open(done, "x", "help", now)).ticketId;
        const tGone = (await open(gone, "x", "help", now)).ticketId;
        await reply(tDone, as(sponsor, "sponsor"), "ok", now);
        await closeTicket(db, { ticketId: tGone, sponsorPersonId: sponsor }, now);
        const list = (await waitingTickets(db, now)).filter((t) => [tSoon, tLate, tDone, tGone].includes(t.id));
        expect(list.map((t) => t.id)).toEqual([tLate, tSoon, tDone]);
        expect(list.map((t) => t.overdue)).toEqual([true, false, false]);
      });
    });

    describe("the record", () => {
      it("a ticket's claim, student, kind and dates never change; it is never deleted; a closed one cannot change", async () => {
        const sponsor = await makeStaff(db, "sponsor"), c = await claimWith(null), other = await claimWith(null), { ticketId } = await open(c);
        for (const change of ["claim_id = '" + other.id + "'", "kind = 'not_received'", "due_at = due_at + interval '1 day'", "created_at = created_at + interval '1 day'"]) {
          await expect(db.query(`UPDATE tickets SET ${change} WHERE id = $1`, [ticketId]), change).rejects.toThrow(/cannot be changed/);
        }
        await expect(db.query("DELETE FROM tickets WHERE id = $1", [ticketId])).rejects.toThrow(/never deleted/);
        await expectTruncateRefused(db, "tickets");
        await closeTicket(db, { ticketId, sponsorPersonId: sponsor });
        await expect(db.query("UPDATE tickets SET status = 'open' WHERE id = $1", [ticketId])).rejects.toThrow(/closed ticket cannot be changed/);
      });
      it("the first answer time cannot be rewritten; a closed state needs its time and person", async () => {
        const sponsor = await makeStaff(db, "sponsor"), c = await claimWith(null), { ticketId } = await open(c);
        await reply(ticketId, as(sponsor, "sponsor"));
        await expect(db.query("UPDATE tickets SET first_answered_at = now() + interval '1 day' WHERE id = $1", [ticketId])).rejects.toThrow(/first answer cannot be changed/);
        await expect(db.query("UPDATE tickets SET status = 'closed' WHERE id = $1", [ticketId])).rejects.toThrow();
        await expect(db.query("UPDATE tickets SET status = 'maybe' WHERE id = $1", [ticketId])).rejects.toThrow();
      });
    });
  });
});
