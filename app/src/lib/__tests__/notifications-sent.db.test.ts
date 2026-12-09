import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { saveDraft } from "../claim-form";
import { submitClaim } from "../claims";
import { recordDonation } from "../donations";
import { sendSponsorDigest } from "../funds";
import { routeClaim } from "../routing";
import { withTransaction } from "../tx";
import { categoryWith, draftInput, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, utr } from "./payments-helper";
import { makeStaff, makeStudent } from "./students-helper";

// The messages added by the notification audit (#79); the rest of plan section 10 is shown in each feature's own tests.
describe.skipIf(!hasDb)("notifications of plan section 10 (#79)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const told = async (personId: string, template: string) =>
    (await db.query<{ vars: Record<string, string> }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = $2", [personId, template])).rows.map((r) => r.vars);

  it("the student is told a claim arrived: approved at once when automatic, received for a person, or needing a closer look", async () => {
    const s = await makeStudent(db);
    const cat = await categoryWith(db, { minRupees: 100 });
    const auto = await submittedClaim(db, s.personId, cat, "advance", 50); // an advance within the category's Min: automatic
    expect(await told(s.personId, "claim.approved")).toEqual([{ claim: auto.ref, amount: "Rs 50" }]);
    const s2 = await makeStudent(db); // one advance without a verified bill per student
    const person = await submittedClaim(db, s2.personId, cat, "advance", 500); // over the Min: an approver decides
    expect(await told(s2.personId, "claim.submitted")).toEqual([{ claim: person.ref }]);
    expect(await told(s.personId, "claim.submitted")).toEqual([]); // the automatic one was told "approved" only

    const other = await makeStudent(db);
    const view = await saveDraft(db, { studentPersonId: other.personId, categoryId: cat, claimType: "advance", ...draftInput("advance", 500) }, new Date(), k);
    await submitClaim(db, { claimId: view.claim.id, studentPersonId: other.personId });
    await withTransaction(db, (c) => routeClaim(c, view.claim.id, [{ kind: "same_bill", matchedClaimId: null, matchedRef: null, detail: "test" }], new Date(), k));
    expect(await told(other.personId, "claim.flagged")).toEqual([{ claim: view.claim.ref }]);
    expect(await told(other.personId, "claim.submitted")).toEqual([]); // one message, not two
  });

  it("an Emergency claim ready to pay is told to the sponsors at once; the morning digest counts ready, waiting and to-confirm", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const { claim } = await readyClaim(db, { kind: "emergency", amountRupees: 100 });
    expect(await told(sponsor, "emergency.ready_to_pay")).toEqual([{ claim: claim.ref }]);

    // A donation recorded by someone else waits for this sponsor's confirmation.
    await recordDonation(db, { recordedBy: await makeStaff(db, "sponsor"), donor: { name: "Lakshmi Narayanan", pan: null, email: "donor@example.org" }, amountPaise: 500_00, mode: "neft", bankReference: utr(), receivedOn: "2026-12-04" }, new Date(), k);
    const at = new Date(Date.UTC(2200 + Math.floor(Math.random() * 500), 0, 2, 3)); // a day no other run used: one digest a day
    const r = await sendSponsorDigest(db, at);
    expect(r.digests).toBeGreaterThan(0);
    const digest = (await told(sponsor, "sponsor.daily_digest"))[0]!;
    expect(Number(digest.ready)).toBeGreaterThanOrEqual(1);
    expect(Number((await told(sponsor, "sponsor.waiting_confirmation"))[0]!.count)).toBeGreaterThanOrEqual(1);
    // Once a day.
    await sendSponsorDigest(db, new Date(at.getTime() + 60_000));
    expect(await told(sponsor, "sponsor.daily_digest")).toHaveLength(1);
  });
});
