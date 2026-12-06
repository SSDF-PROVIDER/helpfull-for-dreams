import { afterAll, afterEach, describe, expect, it } from "vitest";
import { GET as approverThreadGet, POST as approverThreadPost } from "@/app/api/approver/claims/[id]/messages/route";
import { POST as helpRoute } from "@/app/api/student/claims/[id]/help/route";
import { GET as studentThreadGet, POST as studentThreadPost } from "@/app/api/student/claims/[id]/messages/route";
import { GET as studentTicketsRoute } from "@/app/api/student/tickets/route";
import { GET as studentTicketGet, POST as studentTicketPost } from "@/app/api/student/tickets/[id]/route";
import { GET as sponsorThreadGet, POST as sponsorThreadPost } from "@/app/api/sponsor/claims/[id]/messages/route";
import { GET as sponsorTicketsRoute } from "@/app/api/sponsor/tickets/route";
import { GET as sponsorTicketGet, POST as sponsorTicketPost } from "@/app/api/sponsor/tickets/[id]/route";
import { POST as sponsorTicketClose } from "@/app/api/sponsor/tickets/[id]/close/route";
import { setPrincipalResolver } from "../authz";
import { CURRENT_CONFIDENTIALITY, acceptConfidentiality } from "../confidentiality";
import { moveClaim, submitClaim } from "../claims";
import { destroyPersonData } from "../personal-data";
import { makeApprover } from "./approvers-helper";
import { draftClaim } from "./claims-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

type Route = (r: Request, c: unknown) => Promise<Response>;

/** The routes the student, the approver and the sponsors use for messages and help requests (#53): who may call what, and what comes back. */
describe.skipIf(!hasDb)("message and help routes (#53)", () => {
  const db = testPool();
  afterAll(() => db.end());
  afterEach(() => setPrincipalResolver(async () => null));
  const own = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";

  const as = (personId: string, role: string) => setPrincipalResolver(async () => ({ personId, roles: [role] as never }));
  const call = (route: unknown, id: string, body?: unknown, o: { origin?: string } = {}) =>
    (route as Route)(new Request(`${own}/x`, body === undefined ? { headers: { origin: o.origin ?? own } } : { method: "POST", headers: { origin: o.origin ?? own, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  /** A submitted claim; with an approver it is assigned to them. Without one it stays "submitted" so it does not add to the assignment job's work. */
  async function claim(approver: string | null = null) {
    const c = await draftClaim(db, { amountRupees: 500 });
    await submitClaim(db, { claimId: c.id, studentPersonId: c.student }, new Date(), k);
    if (approver) {
      await moveClaim(db, { claimId: c.id, to: "awaiting_approver", actor: { kind: "system" } }, new Date(), k);
      await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = now() WHERE id = $1", [c.id, approver]);
    }
    return c;
  }
  /** An approver who has accepted the confidentiality agreement (without it, every approver route is refused). */
  async function readyApprover() {
    const person = await makeApprover(db);
    await acceptConfidentiality(db, { personId: person, roles: ["approver"], version: CURRENT_CONFIDENTIALITY, accepted: true }, new Date(), k);
    return person;
  }

  describe("a claim's conversation", () => {
    it("the student reads and writes on their own claim; the answer lists the words and whose they are", async () => {
      const c = await claim();
      as(c.student, "student");
      const sent = await call(studentThreadPost, c.id, { body: "Hello" });
      expect(sent.status).toBe(200);
      expect(await sent.json()).toMatchObject({ id: expect.any(String) });
      const got = await call(studentThreadGet, c.id);
      expect(got.status).toBe(200);
      expect(await got.json()).toEqual({ messages: [expect.objectContaining({ fromRole: "student", body: "Hello", mine: true })] });
    });
    it("is refused to someone who is signed out (401), to the wrong kind of person (403), and for a claim that is not theirs (404, same as unknown)", async () => {
      const c = await claim(), other = await claim();
      expect((await call(studentThreadGet, c.id)).status).toBe(401);
      as(c.student, "student");
      expect((await call(studentThreadGet, other.id)).status).toBe(404);
      expect((await call(studentThreadGet, "not-a-claim")).status).toBe(404);
      as(await makeApprover(db), "approver");
      expect((await call(studentThreadGet, c.id)).status).toBe(403); // an approver does not use the student's routes
      as(c.student, "student");
      expect((await call(approverThreadGet, c.id)).status).toBe(403); // and a student does not use the approver's
      expect((await call(sponsorThreadGet, c.id)).status).toBe(403);
    });
    it("says plainly what is wrong with a message: not json or no words (400), empty (400), too long (400)", async () => {
      const c = await claim();
      as(c.student, "student");
      expect((await call(studentThreadPost, c.id, "not json")).status).toBe(400);
      expect((await call(studentThreadPost, c.id, {})).status).toBe(400);
      const empty = await call(studentThreadPost, c.id, { body: "  " });
      expect(empty.status).toBe(400);
      expect(await empty.json()).toMatchObject({ error: "no_text" });
      expect(await (await call(studentThreadPost, c.id, { body: "x".repeat(5000) })).json()).toMatchObject({ error: "message_too_long" });
    });
    it("an approver who has not accepted the confidentiality agreement is refused (403 agreement_required) until they do", async () => {
      const ap = await makeApprover(db), c = await claim(ap);
      as(ap, "approver");
      for (const route of [approverThreadGet, approverThreadPost]) {
        const res = await call(route, c.id, route === approverThreadPost ? { body: "hello" } : undefined);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ error: "agreement_required" });
      }
      await acceptConfidentiality(db, { personId: ap, roles: ["approver"], version: CURRENT_CONFIDENTIALITY, accepted: true }, new Date(), k);
      expect((await call(approverThreadPost, c.id, { body: "hello" })).status).toBe(200);
    });
    it("the claim's approver reads and answers; another approver gets 'unknown'; sponsors may join", async () => {
      const ap = await readyApprover(), other = await readyApprover(), c = await claim(ap);
      as(c.student, "student"); await call(studentThreadPost, c.id, { body: "question" });
      as(ap, "approver");
      expect((await call(approverThreadPost, c.id, { body: "answer" })).status).toBe(200);
      expect((await (await call(approverThreadGet, c.id)).json()).messages.map((m: { body: string }) => m.body)).toEqual(["question", "answer"]);
      as(other, "approver");
      expect((await call(approverThreadGet, c.id)).status).toBe(404);
      expect((await call(approverThreadPost, c.id, { body: "me too" })).status).toBe(404);
      as(await makeStaff(db, "sponsor"), "sponsor");
      expect((await call(sponsorThreadPost, c.id, { body: "a sponsor" })).status).toBe(200);
      expect((await (await call(sponsorThreadGet, c.id)).json()).messages).toHaveLength(3);
    });
    it("an enormous request is refused before it is read (413); a message at the limit is not", async () => {
      const c = await claim();
      as(c.student, "student");
      const big = await (studentThreadPost as Route)(new Request(`${own}/x`, { method: "POST", headers: { origin: own, "content-type": "application/json", "content-length": "5000000" }, body: JSON.stringify({ body: "x" }) }), { params: Promise.resolve({ id: c.id }) });
      expect(big.status).toBe(413);
      expect(await big.json()).toMatchObject({ error: "message_too_long" });
      expect((await call(studentThreadPost, c.id, { body: "é".repeat(2000) })).status).toBe(200); // 2000 characters of two bytes each is within the limit
    });
    it("once the student's details are erased, writing answers 409 'erased' and not a server error", async () => {
      const ap = await readyApprover(), c = await claim(ap);
      await destroyPersonData(db, c.student);
      as(ap, "approver");
      const res = await call(approverThreadPost, c.id, { body: "hello?" });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "erased" });
    });
    it("a page from another website cannot write for them", async () => {
      const c = await claim();
      as(c.student, "student");
      expect((await call(studentThreadPost, c.id, { body: "forged" }, { origin: "https://evil.example" })).status).toBe(403);
      expect((await (await call(studentThreadGet, c.id)).json()).messages).toEqual([]);
    });
  });

  describe("help requests", () => {
    it("the student opens one from a claim; asking again says so and points to it; they see it in their list and can add to it", async () => {
      const c = await claim();
      as(c.student, "student");
      const opened = await call(helpRoute, c.id, { body: "I need help" });
      expect(opened.status).toBe(200);
      const { ticketId } = await opened.json();
      const again = await call(helpRoute, c.id, { body: "again" });
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ error: "already_open", ticketId });
      expect((await (await (studentTicketsRoute as Route)(new Request(`${own}/x`), {})).json()).tickets.map((t: { id: string }) => t.id)).toEqual([ticketId]);
      expect((await call(studentTicketPost, ticketId, { body: "one more thing" })).status).toBe(200);
      expect((await (await call(studentTicketGet, ticketId)).json()).messages.map((m: { body: string }) => m.body)).toEqual(["I need help", "one more thing"]);
    });
    it("nobody else sees a student's request: another student, an approver and a signed-out caller get 404, 403 and 401", async () => {
      const c = await claim(), { ticketId } = await (async () => { as(c.student, "student"); return (await call(helpRoute, c.id, { body: "private" })).json(); })();
      as((await draftClaim(db)).student, "student");
      expect((await call(studentTicketGet, ticketId)).status).toBe(404);
      expect((await call(studentTicketPost, ticketId, { body: "x" })).status).toBe(404);
      as(await makeApprover(db), "approver");
      expect((await call(studentTicketGet, ticketId)).status).toBe(403);
      expect((await call(sponsorTicketGet, ticketId)).status).toBe(403);
      setPrincipalResolver(async () => null);
      expect((await call(studentTicketGet, ticketId)).status).toBe(401);
    });
    it("a sponsor sees what is waiting and answers it; the student then sees the answer as theirs and not mine", async () => {
      const c = await claim(), sponsor = await makeStaff(db, "sponsor");
      as(c.student, "student");
      const { ticketId } = await (await call(helpRoute, c.id, { body: "help me" })).json();
      as(sponsor, "sponsor");
      const waiting = await (await (sponsorTicketsRoute as Route)(new Request(`${own}/x`), {})).json();
      expect(waiting.tickets.some((t: { id: string; claimRef: string }) => t.id === ticketId && t.claimRef === c.ref)).toBe(true);
      expect((await call(sponsorTicketPost, ticketId, { body: "we are on it" })).status).toBe(200);
      expect((await (await call(sponsorTicketGet, ticketId)).json())).toMatchObject({ ticket: { status: "answered" }, messages: [expect.anything(), expect.objectContaining({ fromRole: "sponsor", body: "we are on it", mine: true })] });
      as(c.student, "student");
      expect((await (await call(studentTicketGet, ticketId)).json()).messages[1]).toMatchObject({ fromRole: "sponsor", body: "we are on it", mine: false });
    });
    it("closing: only a sponsor; once closed, replies from either side and a second close are refused with 409", async () => {
      const c = await claim(), sponsor = await makeStaff(db, "sponsor");
      as(c.student, "student");
      const { ticketId } = await (await call(helpRoute, c.id, { body: "help me" })).json();
      expect((await call(sponsorTicketClose, ticketId, {})).status).toBe(403); // a student cannot close it
      as(sponsor, "sponsor");
      expect((await call(sponsorTicketClose, ticketId, {})).status).toBe(200);
      expect((await call(sponsorTicketClose, ticketId, {})).status).toBe(409);
      const late = await call(sponsorTicketPost, ticketId, { body: "too late" });
      expect(late.status).toBe(409);
      expect(await late.json()).toMatchObject({ error: "ticket_closed" });
      as(c.student, "student");
      expect((await call(studentTicketPost, ticketId, { body: "too late" })).status).toBe(409);
      expect((await call(helpRoute, c.id, { body: "a new one" })).status).toBe(200); // a new request can be opened
    });
  });
});
