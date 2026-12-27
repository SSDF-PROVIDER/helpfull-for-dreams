import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { createPerson, getField } from "../personal-data";
import { hashToken, resolveSession } from "../sessions";
import { SETTINGS, currentRuleSet, proposeGlobalChange, proposeRuleChange, validateChanges } from "../settings";
import { approveDeactivation, approvePending, approveStaff, deactivateAlone, inviteStaffAlone, listAudit, listPendingApprovals, listStaff, proposeDeactivation, proposeStaff, verifyAuditChain } from "../staff-admin";
import { acceptInvite, confirmTotp, login } from "../staff-auth";
import { totpAtStep, STEP_MS } from "../totp";
import { rolesOf } from "../users";
import { assignRole } from "../users";
import { PASSWORD, hasDb, k, testPool } from "./helpers";
import { Capture, ip, makeStaff, makeStudent, mins } from "./students-helper";

let n = 0;
const email = () => `staff${Date.now()}${n++}@example.org`;
const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;

describe.skipIf(!hasDb)("owner functions (#29)", () => {
  const db = testPool();
  afterAll(() => db.end());

  async function createdSponsor(role: "sponsor" | "admin" = "sponsor") {
    const [a, b] = [await makeStaff(db, "owner"), await makeStaff(db, "owner")];
    const mail = email();
    const id = await proposeStaff(db, { proposedBy: a, name: "New Person", email: mail, role }, new Date(), k);
    const d = new Capture();
    const r = await approveStaff(db, { id, approvedBy: b }, { delivery: d }, new Date(), k);
    return { a, b, mail, r, d };
  }

  it("creating a sponsor needs two different owners", async () => {
    const a = await makeStaff(db, "owner");
    const b = await makeStaff(db, "owner");
    const sponsor = await makeStaff(db, "sponsor");
    const id = await proposeStaff(db, { proposedBy: a, name: "New Sponsor", email: email(), role: "sponsor" }, new Date(), k);
    await expect(approveStaff(db, { id, approvedBy: a }, { delivery: new Capture() }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await expect(approveStaff(db, { id, approvedBy: sponsor }, { delivery: new Capture() }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_approve" });
    // an owner who is also a sponsor is still one person
    const both = await makeStaff(db, "owner", "sponsor");
    const id2 = await proposeStaff(db, { proposedBy: both, name: "Other", email: email(), role: "sponsor" }, new Date(), k);
    await expect(approveStaff(db, { id: id2, approvedBy: both }, { delivery: new Capture() }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    const done = await approveStaff(db, { id, approvedBy: b }, { delivery: new Capture() }, new Date(), k);
    expect(done.link).toMatch(/\/staff\/accept\?token=[\w-]{30,}$/);
  });

  it("one owner invites and removes a reviewer alone; every other role still needs a second owner (2026-12-27)", async () => {
    const [owner, other] = [await makeStaff(db, "owner"), await makeStaff(db, "owner")];
    const sponsor = await makeStaff(db, "sponsor");
    const mail = email();
    const d = new Capture();
    const r = await inviteStaffAlone(db, { invitedBy: owner, name: "New Reviewer", email: mail, role: "reviewer" }, { delivery: d }, new Date(), k);
    expect(r).toMatchObject({ emailed: true, link: expect.stringMatching(/\/staff\/accept\?token=/) });
    expect(d.to("email", mail)[0]!.body).toContain(r.link);
    expect(await listPendingApprovals(db, other, new Date(), k)).not.toContainEqual(expect.objectContaining({ detail: expect.stringContaining(mail) })); // nothing waits for the other owner
    // Only an owner, only a reviewer, and never through the two-person path.
    await expect(inviteStaffAlone(db, { invitedBy: sponsor, name: "X", email: email(), role: "reviewer" }, { delivery: d }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    await expect(inviteStaffAlone(db, { invitedBy: owner, name: "X", email: email(), role: "sponsor" }, { delivery: d }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await expect(proposeStaff(db, { proposedBy: owner, name: "X", email: email(), role: "reviewer" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });

    const { secret } = await acceptInvite(db, { token: tokenOf(r.link), password: PASSWORD }, {}, new Date(), k);
    const at = new Date();
    expect((await confirmTotp(db, { token: tokenOf(r.link), code: totpAtStep(secret, Math.floor(at.getTime() / STEP_MS)) }, {}, at, k)).roles).toEqual(["reviewer"]);
    const who = (await db.query<{ person_id: string }>("SELECT person_id FROM staff_invites WHERE token_hash = $1", [hashToken(tokenOf(r.link))])).rows[0]!.person_id;
    expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'staff.invited_alone' AND entity_id = $1", [who])).rows).toHaveLength(1);

    await expect(deactivateAlone(db, { deactivatedBy: sponsor, personId: who, role: "reviewer" }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    await expect(deactivateAlone(db, { deactivatedBy: owner, personId: sponsor, role: "sponsor" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await deactivateAlone(db, { deactivatedBy: owner, personId: who, role: "reviewer" }, new Date(), k);
    expect(await rolesOf(db, who)).toEqual([]);
    await expect(deactivateAlone(db, { deactivatedBy: owner, personId: who, role: "reviewer" }, new Date(), k)).rejects.toMatchObject({ code: "already_inactive" });
  });

  it("nothing is granted until the invited person sets up their account; then they hold exactly that role", async () => {
    const { r, mail, d } = await createdSponsor("sponsor");
    expect(d.to("email", mail)).toHaveLength(1); // emailed
    expect(d.to("email", mail)[0]!.body).toContain(r.link);
    expect(r.emailed).toBe(true);
    const token = tokenOf(r.link);
    const at = new Date();
    const { secret } = await acceptInvite(db, { token, password: PASSWORD }, {}, at, k);
    const who = (await db.query<{ person_id: string }>("SELECT person_id FROM staff_invites WHERE accepted_at IS NULL ORDER BY created_at DESC LIMIT 1")).rows[0]!.person_id;
    expect(await rolesOf(db, who)).toEqual([]);
    const done = await confirmTotp(db, { token, code: totpAtStep(secret, Math.floor(at.getTime() / STEP_MS)) }, {}, at, k);
    expect(done.roles).toEqual(["sponsor"]);
    const t1 = mins(at, 5);
    const signedIn = await login(db, { email: mail, password: PASSWORD, totp: totpAtStep(secret, Math.floor(t1.getTime() / STEP_MS)) }, { ip: ip() }, t1, k);
    expect(signedIn).toMatchObject({ ok: true, roles: ["sponsor"] });
  });

  it("admins are created the same way, and only sponsors and admins can be created", async () => {
    expect((await createdSponsor("admin")).r.link).toContain("/staff/accept");
    const a = await makeStaff(db, "owner");
    for (const role of ["owner", "approver", "student", ""]) {
      await expect(proposeStaff(db, { proposedBy: a, name: "X", email: email(), role }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    }
    await expect(proposeStaff(db, { proposedBy: a, name: "", email: email(), role: "sponsor" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await expect(proposeStaff(db, { proposedBy: a, name: "X", email: "not-an-email", role: "sponsor" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await expect(proposeStaff(db, { proposedBy: await makeStaff(db, "sponsor"), name: "X", email: email(), role: "sponsor" }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
  });

  it("a student's email cannot be used for a staff role", async () => {
    const s = await makeStudent(db);
    await expect(proposeStaff(db, { proposedBy: await makeStaff(db, "owner"), name: "X", email: s.email, role: "sponsor" }, new Date(), k)).rejects.toMatchObject({ code: "bad_roles" });
  });

  it("lists staff with their roles, and people who are invited but have not set up yet", async () => {
    const { mail } = await createdSponsor("admin");
    const list = await listStaff(db, k);
    const invited = list.find((s) => s.email === mail)!;
    expect(invited).toMatchObject({ name: "New Person", setUp: false, roles: [{ role: "admin", status: "invited" }] });
    const owner = await makeStaff(db, "owner", "sponsor");
    expect(list.length).toBeGreaterThan(0);
    expect((await listStaff(db, k)).find((s) => s.personId === owner)!.roles.map((r) => r.role)).toEqual(["sponsor", "owner"]);
  });

  it("deactivating needs two owners, signs the person out, and the last two sponsors cannot be removed", async () => {
    await db.query("UPDATE users SET status = 'deactivated' WHERE role = 'sponsor'"); // a clean slate for the count
    const [s1, s2, s3] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const [a, b] = [await makeStaff(db, "owner"), await makeStaff(db, "owner")];
    // s3 signs in somewhere
    const sess = await db.query<{ id: string }>("INSERT INTO sessions (person_id, token_hash, created_at, last_seen_at) VALUES ($1, $2, now(), now()) RETURNING id", [s3, `t${Date.now()}`]);

    await expect(proposeDeactivation(db, { proposedBy: a, personId: a, role: "sponsor" }, new Date(), k)).rejects.toMatchObject({ code: "self" });
    await expect(proposeDeactivation(db, { proposedBy: a, personId: s3, role: "admin" }, new Date(), k)).rejects.toMatchObject({ code: "not_staff" });
    await expect(proposeDeactivation(db, { proposedBy: a, personId: s3, role: "owner" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    const id = await proposeDeactivation(db, { proposedBy: a, personId: s3, role: "sponsor" }, new Date(), k);
    await expect(approveDeactivation(db, { id, approvedBy: a }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await approveDeactivation(db, { id, approvedBy: b }, new Date(), k);
    expect(await rolesOf(db, s3)).toEqual([]);
    expect((await db.query("SELECT revoked_at FROM sessions WHERE id = $1", [sess.rows[0]!.id])).rows[0].revoked_at).not.toBeNull();

    // two sponsors are left: removing one more would leave one, so it is refused and nothing changes
    const id2 = await proposeDeactivation(db, { proposedBy: a, personId: s2, role: "sponsor" }, new Date(), k);
    await expect(approveDeactivation(db, { id: id2, approvedBy: b }, new Date(), k)).rejects.toMatchObject({ code: "last_sponsors" });
    expect(await rolesOf(db, s2)).toEqual(["sponsor"]);
    expect(s1).toBeTruthy();
  });

  it("global settings (academic year start) need two owners; rules need two sponsors, and neither can do the other's", async () => {
    const [a, b] = [await makeStaff(db, "owner"), await makeStaff(db, "owner")];
    const sponsor = await makeStaff(db, "sponsor");
    const before = await currentRuleSet(db);
    const month = before.values.academic_year_start_month === 7 ? 6 : 7;
    const id = await proposeGlobalChange(db, { proposedBy: a, changes: { academic_year_start_month: month }, reason: "college year starts in July" }, new Date(), k);
    await expect(approvePending(db, { id, approvedBy: a }, {}, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await expect(approvePending(db, { id, approvedBy: sponsor }, {}, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_approve" });
    const r = await approvePending(db, { id, approvedBy: b }, {}, new Date(), k);
    expect(r).toMatchObject({ kind: "settings.global", version: before.version + 1 });
    expect((await currentRuleSet(db)).values.academic_year_start_month).toBe(month);
    // put it back for the other tests
    const back = await proposeGlobalChange(db, { proposedBy: a, changes: { academic_year_start_month: 6 }, reason: "restore" }, new Date(), k);
    await approvePending(db, { id: back, approvedBy: b }, {}, new Date(), k);

    await expect(proposeGlobalChange(db, { proposedBy: sponsor, changes: { academic_year_start_month: 7 }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    await expect(proposeGlobalChange(db, { proposedBy: a, changes: { bill_grace_days: 10 }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await expect(proposeRuleChange(db, { proposedBy: sponsor, changes: { academic_year_start_month: 7 }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    expect(validateChanges({ academic_year_start_month: 7 }, "rules")).toMatchObject({ ok: false });
    expect((SETTINGS.academic_year_start_month as { scope?: string }).scope).toBe("global");
  });

  it("shows each person the requests waiting for them, in plain words, never their own", async () => {
    const [a, b] = [await makeStaff(db, "owner"), await makeStaff(db, "owner")];
    const mail = email();
    const id = await proposeStaff(db, { proposedBy: a, name: "Described Person", email: mail, role: "sponsor" }, new Date(), k);
    const forB = await listPendingApprovals(db, b, new Date(), k);
    expect(forB.find((x) => x.id === id)).toMatchObject({ kind: "staff.create_sponsor", description: "Create a sponsor", detail: `sponsor: Described Person (${mail})` });
    expect((await listPendingApprovals(db, a, new Date(), k)).some((x) => x.id === id)).toBe(false);
    expect((await listPendingApprovals(db, await makeStaff(db, "approver"), new Date(), k)).some((x) => x.id === id)).toBe(false);
  });

  it("the audit log: owners see everything, admins and approvers only their own actions, and no value is shown", async () => {
    const owner = await makeStaff(db, "owner"), admin = await makeStaff(db, "admin");
    const subject = await createPerson(db, k);
    const [e1, e2] = [randomUUID(), randomUUID()]; // fresh ids, so rows left by earlier runs never match
    await db.query("BEGIN");
    const { appendAudit } = await import("../audit");
    await appendAudit(db, { actorPersonId: owner, actorRole: "owner", action: "test.owner_action", entityType: "t", entityId: e1, reason: "by owner" }, k);
    await appendAudit(db, { actorPersonId: admin, actorRole: "admin", action: "test.admin_action", entityType: "t", entityId: e2, subjectPersonId: subject, changes: { name: { before: "Secret Old", after: "Secret New" } }, reason: "by admin" }, k);
    await db.query("COMMIT");

    const asOwner = await listAudit(db, { personId: owner, roles: ["owner"] }, { action: "test.", limit: 200 }, k);
    expect(asOwner.scope).toBe("all");
    expect(asOwner.rows.map((r) => r.action)).toEqual(expect.arrayContaining(["test.owner_action", "test.admin_action"]));
    expect(JSON.stringify(asOwner.rows)).not.toContain("Secret");
    expect(asOwner.rows.find((r) => r.action === "test.admin_action")).toMatchObject({ fieldNames: ["name"], entityId: e2, actorRole: "admin" });

    const asAdmin = await listAudit(db, { personId: admin, roles: ["admin"] }, { limit: 200 }, k);
    expect(asAdmin.scope).toBe("own");
    expect(asAdmin.rows.every((r) => r.actor === admin)).toBe(true);
    expect(asAdmin.rows.map((r) => r.action)).toContain("test.admin_action");
    expect((await listAudit(db, { personId: owner, roles: ["owner"] }, { entityId: e1 }, k)).rows).toHaveLength(1);
  });

  it("the audit log pages and checks that the chain is intact", async () => {
    const owner = await makeStaff(db, "owner");
    const first = await listAudit(db, { personId: owner, roles: ["owner"] }, { limit: 5 }, k);
    expect(first.rows).toHaveLength(5);
    expect(first.next).toBe(first.rows[4]!.seq);
    const second = await listAudit(db, { personId: owner, roles: ["owner"] }, { limit: 5, before: first.next! }, k);
    expect(second.rows[0]!.seq).toBeLessThan(first.rows[4]!.seq);
    expect(await verifyAuditChain(db)).toMatchObject({ ok: true });
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("creating staff is audited", async () => {
    const { r } = await createdSponsor("sponsor");
    expect(r.expiresAt.getTime()).toBeGreaterThan(Date.now());
    const actions = (await db.query<{ action: string }>("SELECT DISTINCT action FROM audit_events WHERE action IN ('twoperson.requested','twoperson.approved','staff.invite')")).rows.map((x) => x.action);
    expect(actions.sort()).toEqual(["staff.invite", "twoperson.approved", "twoperson.requested"]);
    expect(await getField(db, await createPerson(db, k), "name", k)).toBeNull();
    void assignRole; void resolveSession;
  });
});
