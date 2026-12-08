import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { istDate } from "../time";
import { claimTrace, traceSearch } from "../trace";
import { paidAdvance } from "./bills-helper";
import { hasDb, k, testPool } from "./helpers";
import { resumeIfPaused } from "./payments-helper";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("trace views and universal search (#78)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });

  it("finds a claim by its reference, payment reference, UTR, the student's ID, mobile or email, and by date; each search is audited without what was typed", async () => {
    const a = await paidAdvance(db, { amountRupees: 100 }); // small: the suite shares one day's payment limit
    const pay = (await db.query<{ ref: string; utr: string }>("SELECT ref, utr FROM payments WHERE claim_id = $1", [a.claim.id])).rows[0]!;
    const sponsor = await makeStaff(db, "sponsor");
    const viewer = { personId: sponsor, roles: ["sponsor" as const] };
    const claimIds = async (q: string) => (await traceSearch(db, viewer, q, k)).flatMap((h) => (h.kind === "claim" ? [h.claimId] : []));

    expect(await claimIds(a.claim.ref)).toEqual([a.claim.id]);
    expect(await claimIds(a.claim.ref.toLowerCase())).toEqual([a.claim.id]);
    expect(await claimIds(pay.ref)).toEqual([a.claim.id]);
    expect(await claimIds(pay.utr.toLowerCase())).toEqual([a.claim.id]);
    for (const q of [a.s.id, a.s.mobile, `+91 ${a.s.mobile}`, a.s.email.toUpperCase()]) {
      const hits = await traceSearch(db, viewer, q, k);
      expect(hits.find((h) => h.kind === "person")).toMatchObject({ personId: a.s.personId, name: "Priya Sharma" });
      expect(hits.some((h) => h.kind === "claim" && h.claimId === a.claim.id)).toBe(true);
    }
    const day = await traceSearch(db, viewer, istDate(new Date()), k);
    expect(day[0]).toMatchObject({ kind: "day" });
    expect(await traceSearch(db, viewer, "NO-SUCH-THING", k)).toEqual([]);
    expect(await traceSearch(db, viewer, "ab", k)).toEqual([]); // too short to search

    const audited = (await db.query<{ reason: string }>("SELECT reason FROM audit_events WHERE actor_person_id = $1 AND action = 'trace.search' ORDER BY seq", [sponsor])).rows.map((r) => r.reason);
    expect(audited.length).toBeGreaterThanOrEqual(8);
    expect(audited.join(" ")).not.toContain(a.s.mobile);
    expect(audited).toContain("found: mobile, claim of this person (mobile)");
  });

  it("rebuilds a claim's whole history in order: status changes, the payment with its UTR and who paid and confirmed it, and the ledger", async () => {
    const a = await paidAdvance(db, { amountRupees: 100 });
    const pay = (await db.query<{ ref: string; utr: string }>("SELECT ref, utr FROM payments WHERE claim_id = $1", [a.claim.id])).rows[0]!;
    const sponsor = await makeStaff(db, "sponsor");
    const tr = (await claimTrace(db, { personId: sponsor, roles: ["sponsor"] }, a.claim.id, k))!;
    expect(tr.claim).toMatchObject({ ref: a.claim.ref, studentName: "Priya Sharma" });
    const kinds = new Set(tr.items.map((i) => i.kind));
    for (const kind of ["claim", "payment", "ledger"] as const) expect(kinds.has(kind)).toBe(true);
    // Oldest first.
    expect(tr.items.map((i) => i.at.getTime())).toEqual([...tr.items.map((i) => i.at.getTime())].sort((x, y) => x - y));
    const paid = tr.items.find((i) => i.kind === "payment" && i.text.startsWith(`${pay.ref} paid`))!;
    expect(paid.detail).toContain(`UTR ${pay.utr}`);
    const confirmed = tr.items.find((i) => i.text === `${pay.ref} confirmed`)!;
    expect(confirmed.by).not.toBe(paid.by); // the confirmer is never the payer
    expect(tr.items.some((i) => i.kind === "claim" && i.text.endsWith("Paid"))).toBe(true);
    // Every movement for the claim (paidAdvance stamps the confirmation with its own earlier time, so order is not checked here).
    const ledger = tr.items.filter((i) => i.kind === "ledger").map((i) => i.text).join(" ");
    for (const kind of ["reserve", "payment.record", "payment.confirm"]) expect(ledger).toContain(`Ledger: ${kind}`);
    expect(tr.items.find((i) => i.text.startsWith("Ledger: payment.record"))!.detail).toMatch(/[+−]₹100/);

    expect((await db.query("SELECT 1 FROM audit_events WHERE actor_person_id = $1 AND action = 'trace.claim_viewed' AND entity_id = $2 AND subject_person_id = $3", [sponsor, a.claim.id, a.s.personId])).rows).toHaveLength(1);
    expect(await claimTrace(db, { personId: sponsor, roles: ["sponsor"] }, "00000000-0000-0000-0000-000000000000", k)).toBeNull();
    expect(await claimTrace(db, { personId: sponsor, roles: ["sponsor"] }, "not-an-id", k)).toBeNull();
  });

  it("an owner traces the money and decisions without the student's identity; an approver or admin cannot trace", async () => {
    const a = await paidAdvance(db, { amountRupees: 100 });
    const owner = await makeStaff(db, "owner");
    const asOwner = { personId: owner, roles: ["owner" as const] };
    // The claim reference works; the student's mobile, email and ID do not (owners do not see contact details).
    expect((await traceSearch(db, asOwner, a.claim.ref, k)).map((h) => h.kind)).toEqual(["claim"]);
    for (const q of [a.s.mobile, a.s.email, a.s.id]) expect((await traceSearch(db, asOwner, q, k)).filter((h) => h.kind === "person")).toEqual([]);
    const tr = (await claimTrace(db, asOwner, a.claim.id, k))!;
    expect(tr.claim.studentName).toBeNull();
    expect(tr.items.map((i) => i.by).join(" ")).not.toContain("Priya Sharma");
    expect(tr.items.some((i) => i.by === "Student (student)")).toBe(true);
    expect((await db.query("SELECT actor_role FROM audit_events WHERE actor_person_id = $1 AND action = 'trace.claim_viewed'", [owner])).rows[0]!.actor_role).toBe("owner");

    for (const role of ["approver", "admin"] as const) {
      const v = { personId: await makeStaff(db, role), roles: [role] };
      expect(await traceSearch(db, v, a.claim.ref, k)).toEqual([]);
      expect(await claimTrace(db, v, a.claim.id, k)).toBeNull();
    }
  });
});
