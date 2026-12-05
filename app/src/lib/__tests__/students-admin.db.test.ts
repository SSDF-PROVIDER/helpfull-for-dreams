import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { listPendingApprovals, approvePending } from "../staff-admin";
import { findPersonByLookup, getField } from "../personal-data";
import { resolveSession } from "../sessions";
import { destroyPersonData } from "../personal-data";
import { studentLogin } from "../student-auth";
import { ADMIN_STATUSES, StudentAdminError, adminSummary, approveNameChange, editStudent, findStudent, proposeNameChange } from "../students-admin";
import { hasDb, testKeys, testPool, uid } from "./helpers";
import { PASSWORD, ip, makeStaff, makeStudent, mins } from "./students-helper";

const k = testKeys;
const Y = 2101 + Math.floor(Math.random() * 20);

describe.skipIf(!hasDb)("admin student screens (#30)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const edit = (adminId: string, personId: string, changes: Record<string, unknown>, reason = "checked with the college") =>
    editStudent(db, { adminId, personId, changes, reason }, {}, new Date(), k);
  const status = async (id: string) => (await db.query("SELECT status FROM students WHERE person_id = $1", [id])).rows[0].status as string;

  it("finds a student by exact ID (case and spaces do not matter), and nobody else", async () => {
    const s = await makeStudent(db, { year: Y });
    expect(await findStudent(db, s.id.toLowerCase(), k)).toMatchObject({ personId: s.personId, studentId: s.id, name: "Priya Sharma", passingYear: Y, status: "active", onRollList: true, erased: false });
    expect(await findStudent(db, ` ${s.id.slice(0, 3)} ${s.id.slice(3)} `, k)).toMatchObject({ personId: s.personId });
    expect(await findStudent(db, "NO-SUCH-STUDENT", k)).toBeNull();
    expect(await findStudent(db, "   ", k)).toBeNull();
  });

  it("every edit needs a reason, and is audited with who, what and why (values encrypted)", async () => {
    const [s, admin] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    await expect(edit(admin, s.personId, { passingYear: Y + 1 }, "  ")).rejects.toMatchObject({ code: "reason_required" });
    const newId = uid();
    expect(await edit(admin, s.personId, { studentId: newId, passingYear: Y + 1 }, "corrected after checking records")).toEqual({ changed: ["studentId", "passingYear"] });
    const ev = (await db.query("SELECT actor_person_id, actor_role, reason, field_names, changes_enc::text AS enc FROM audit_events WHERE action = 'student.edited' AND entity_id = $1", [s.personId])).rows[0];
    expect(ev).toMatchObject({ actor_person_id: admin, actor_role: "admin", reason: "corrected after checking records", field_names: ["passing_year", "student_id"] });
    expect(ev.enc).not.toContain(newId);
    expect(ev.enc).not.toContain(s.id);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("changing the student ID updates the lookup, and refuses an ID that someone else has", async () => {
    const [a, b, admin] = [await makeStudent(db, { year: Y }), await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    const fresh = uid();
    await edit(admin, a.personId, { studentId: fresh });
    expect(await findPersonByLookup(db, "student_id", fresh, k)).toBe(a.personId);
    expect(await findPersonByLookup(db, "student_id", a.id, k)).toBeNull();
    await expect(edit(admin, b.personId, { studentId: fresh })).rejects.toMatchObject({ code: "id_taken" });
    expect(await getField(db, b.personId, "student_id", k)).toBe(b.id);
  });

  it("changing the passing year keeps the roll list in step and gives the status the dates call for", async () => {
    const [s, admin] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    await edit(admin, s.personId, { passingYear: 2000 }); // long past: expired
    expect(await status(s.personId)).toBe("expired");
    expect((await db.query("SELECT passing_year FROM roll_list_entries WHERE person_id = $1", [s.personId])).rows[0].passing_year).toBe(2000);
    await edit(admin, s.personId, { passingYear: Y }); // a year-back: active again
    expect(await status(s.personId)).toBe("active");
    await expect(edit(admin, s.personId, { passingYear: 1999 })).rejects.toMatchObject({ code: "invalid" });
    await expect(edit(admin, s.personId, { passingYear: 20.5 })).rejects.toMatchObject({ code: "invalid" });
  });

  it("suspending stops sign-in and signs the student out; dropped out can still sign in to close bills; restoring works", async () => {
    const [s, admin] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    const login = () => studentLogin(db, { studentId: s.id, password: PASSWORD }, { ip: ip() }, mins(new Date(), 1), k);
    expect((await login()).ok).toBe(true);

    await edit(admin, s.personId, { status: "suspended" }, "complaint under review");
    expect(await resolveSession(db, s.token, new Date())).toBeNull(); // signed out now
    expect((await login()).ok).toBe(false);

    await edit(admin, s.personId, { status: "dropped_out" }, "left the college");
    expect(await status(s.personId)).toBe("dropped_out");
    expect((await login()).ok).toBe(true); // can still sign in to close open bills

    await edit(admin, s.personId, { status: "active" }, "returned");
    expect(await status(s.personId)).toBe("active");
    expect((await login()).ok).toBe(true);
  });

  it("only active, suspended and dropped out can be set by hand; graduated and expired follow the dates", async () => {
    const [s, admin] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    expect(ADMIN_STATUSES).toEqual(["active", "suspended", "dropped_out"]);
    for (const bad of ["graduated", "expired", "deleted", ""]) await expect(edit(admin, s.personId, { status: bad })).rejects.toMatchObject({ code: "status_not_allowed" });
    await expect(edit(admin, s.personId, { status: "active" })).rejects.toMatchObject({ code: "nothing_to_change" });
  });

  it("an admin can never change contact or bank details, with any reason", async () => {
    const [s, admin] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    for (const field of ["mobile", "email", "bank", "bank_account", "ifsc", "upi", "phone", "contact", "Mobile"]) {
      await expect(edit(admin, s.personId, { [field]: "x" }, "please")).rejects.toMatchObject({ code: "contact_not_editable" });
    }
    await expect(edit(admin, s.personId, { favouriteColour: "blue" })).rejects.toMatchObject({ code: "invalid" });
    expect(await getField(db, s.personId, "mobile", k)).toBe(s.mobile);
    expect(await getField(db, s.personId, "email", k)).toBe(s.email);
  });

  it("an unknown or erased student is refused clearly", async () => {
    const [s, admin] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    await expect(edit(admin, "00000000-0000-0000-0000-000000000000", { passingYear: Y })).rejects.toMatchObject({ code: "unknown_student" });
    await destroyPersonData(db, s.personId);
    await expect(edit(admin, s.personId, { passingYear: Y + 1 })).rejects.toBeInstanceOf(StudentAdminError);
    expect(await findStudent(db, s.id, k)).toBeNull(); // the ID is gone with the data
  });

  it("a name change needs a second admin or a sponsor; the person who asked cannot approve", async () => {
    const [s, a1, a2, sponsor] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin"), await makeStaff(db, "admin"), await makeStaff(db, "sponsor")];
    const id = await proposeNameChange(db, { adminId: a1, personId: s.personId, newName: "Priya S. Sharma", reason: "marriage certificate" }, new Date(), k);
    expect(await getField(db, s.personId, "name", k)).toBe("Priya Sharma"); // nothing changes yet
    await expect(approveNameChange(db, { id, approvedBy: a1 }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await expect(approvePending(db, { id, approvedBy: await makeStaff(db, "approver") }, {}, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_approve" });
    const seen = (await listPendingApprovals(db, a2, new Date(), k)).find((x) => x.id === id)!;
    expect(seen.detail).toBe(`student ${s.id}: "Priya Sharma" to "Priya S. Sharma"`);
    expect(seen.reason).toBe("marriage certificate");
    await approvePending(db, { id, approvedBy: a2 }, {}, new Date(), k);
    expect(await getField(db, s.personId, "name", k)).toBe("Priya S. Sharma");
    expect(await getField(db, s.personId, "pending_name", k)).toBeNull();
    const ev = (await db.query("SELECT field_names, changes_enc::text AS enc FROM audit_events WHERE action = 'student.name_changed' AND entity_id = $1", [s.personId])).rows[0];
    expect(ev.field_names).toEqual(["name"]);
    expect(ev.enc).not.toContain("Sharma");

    // a sponsor can approve one too
    const id2 = await proposeNameChange(db, { adminId: a1, personId: s.personId, newName: "Priya Sharma", reason: "back to the original" }, new Date(), k);
    await approvePending(db, { id: id2, approvedBy: sponsor }, {}, new Date(), k);
    expect(await getField(db, s.personId, "name", k)).toBe("Priya Sharma");
  });

  it("only an admin can ask for a name change, and it needs a reason and a different name", async () => {
    const [s, admin] = [await makeStudent(db, { year: Y }), await makeStaff(db, "admin")];
    await expect(proposeNameChange(db, { adminId: await makeStaff(db, "sponsor"), personId: s.personId, newName: "X Y", reason: "r" }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    await expect(proposeNameChange(db, { adminId: admin, personId: s.personId, newName: "X Y", reason: " " }, new Date(), k)).rejects.toMatchObject({ code: "reason_required" });
    await expect(proposeNameChange(db, { adminId: admin, personId: s.personId, newName: "Priya Sharma", reason: "r" }, new Date(), k)).rejects.toMatchObject({ code: "nothing_to_change" });
    await expect(proposeNameChange(db, { adminId: admin, personId: s.personId, newName: "  ", reason: "r" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
  });

  it("the dashboard summary counts students and waiting work", async () => {
    const sum = await adminSummary(db);
    expect(sum.students.active).toBeGreaterThan(0);
    expect(typeof sum.fallbackWaiting).toBe("number");
    expect(typeof sum.recoveryWaiting).toBe("number");
  });
});
