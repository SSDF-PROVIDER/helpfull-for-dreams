// Seeds a database with realistic data (owners, an admin, students, a proof and a lost-phone request waiting) and writes
// ready-made sign-in sessions for the browser checks. For development and test databases only.
import { mkdirSync, writeFileSync } from "node:fs";
import { getPool } from "../src/lib/db";
import { createPerson, setField } from "../src/lib/personal-data";
import { assignRole } from "../src/lib/users";
import { createSession, markStepUp } from "../src/lib/sessions";
import { FakeDelivery } from "../src/lib/delivery";
import { confirmImport, previewImport } from "../src/lib/roll-list";
import { signupStart, signupVerify } from "../src/lib/student-auth";
import { fallbackStart, fallbackVerify } from "../src/lib/fallback";
import { FakeScanner } from "../src/lib/virus-scan";
import { requestRecovery } from "../src/lib/contact";
import { notify } from "../src/lib/notifications";
import { approveCategoryChange, proposeCategoryChange } from "../src/lib/categories";
import { proposeStaff, proposeDeactivation } from "../src/lib/staff-admin";
import { acceptInvite, confirmTotp, createStaffInvite } from "../src/lib/staff-auth";
import { totpAtStep } from "../src/lib/totp";
import { academicYearEnd } from "../src/lib/lifecycle";

// a tiny real picture, so the proof viewer has something to show
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const db = getPool();
const tag = Date.now().toString(36);
const staff = async (name: string, roles: ("owner" | "admin" | "sponsor" | "approver")[]) => {
  const p = await createPerson(db);
  await setField(db, p, "name", name); await setField(db, p, "email", `${name.split(" ")[0]!.toLowerCase()}.${tag}@example.org`, { lookup: true });
  for (const r of roles) await assignRole(db, p, r);
  const { token, sessionId } = await createSession(db, p);
  await markStepUp(db, sessionId);
  return { personId: p, token };
};
const ownerA = await staff("Asha Owner", ["owner"]), ownerB = await staff("Bala Owner", ["owner", "sponsor"]);
const admin = await staff("Ravi Admin", ["admin"]), sponsor = await staff("Sundar Sponsor", ["sponsor"]);
const sponsor2 = await staff("Meena Sponsor", ["sponsor"]);
const approver = await staff("Kavi Approver", ["approver"]); // has not accepted the confidentiality agreement yet
// a category already in force (approved by the second sponsor), so the sponsor screens have something to show
const catId = await proposeCategoryChange(db, { proposedBy: sponsor.personId, op: "create", reason: "cost survey", data: { name: `Books ${tag}`, group: "Education", description: "Textbooks and notes", supportPeriod: "per_year", minPaise: 50000, typicalPaise: 150000, maxPaise: 300000, claimTypes: ["reimbursement", "advance"], health: false, emergency: false } });
const category = await approveCategoryChange(db, { id: catId, approvedBy: sponsor2.personId });
// a course category (paid in two parts, or back in one payment with a completion certificate)
const courseId = await proposeCategoryChange(db, { proposedBy: sponsor.personId, op: "create", reason: "cost survey", data: { name: `Course ${tag}`, group: "Skills", description: "Certificate courses and training", supportPeriod: "per_year", minPaise: 100000, typicalPaise: 500000, maxPaise: 2000000, claimTypes: ["reimbursement", "staged"], health: false, emergency: false } });
const courseCategory = await approveCategoryChange(db, { id: courseId, approvedBy: sponsor2.personId });
// a category of its own for the repeated-bill check, with room for the amount (the other categories are used up by earlier claims)
const fraudId = await proposeCategoryChange(db, { proposedBy: sponsor.personId, op: "create", reason: "cost survey", data: { name: `Stationery ${tag}`, group: "Education", description: "Notebooks and pens", supportPeriod: "per_year", minPaise: 20000, typicalPaise: 100000, maxPaise: 1000000, claimTypes: ["reimbursement", "advance"], health: false, emergency: false } });
const fraudCategory = await approveCategoryChange(db, { id: fraudId, approvedBy: sponsor2.personId });
const emergencyId = await proposeCategoryChange(db, { proposedBy: sponsor.personId, op: "create", reason: "cost survey", data: { name: `Emergency ${tag}`, group: "Emergency", description: "Medical, accident, death in the family, disaster", supportPeriod: "per_year", minPaise: 50000, typicalPaise: 500000, maxPaise: 5000000, claimTypes: ["reimbursement", "advance"], health: false, emergency: true } });
const emergencyCategory = await approveCategoryChange(db, { id: emergencyId, approvedBy: sponsor2.personId });

// a real staff account (with authenticator) so the sign-in screen can be tried for real
const email = `login.${tag}@example.org`;
const inv = await createStaffInvite(db, { invitedBy: null, name: "Login Admin", email, roles: ["admin"] });
const { secret } = await acceptInvite(db, { token: inv.token, password: "correct horse battery staple" });
await confirmTotp(db, { token: inv.token, code: totpAtStep(secret, Math.floor(Date.now() / 30000)) });

// students: roll list, one signed up, a final-year student, a proof waiting
const Y = academicYearEnd(new Date());
const csv = `student_id,name,passing_year,dob,mobile\n24CS0${tag.slice(-3)},Priya Sharma,${Y},2004-05-04,9876500${tag.slice(-3).replace(/\D/g, "1").padStart(3, "1")}\n23EC0${tag.slice(-3)},Karthik Raja,${Y},2003-11-20,\n25ME0${tag.slice(-3)},Divya Lakshmi,${Y + 2},2005-02-14,\n`;
const { batchId } = await previewImport(db, { csv, uploadedBy: admin.personId });
await confirmImport(db, { batchId, confirmedBy: admin.personId });
const fd = new FakeDelivery(db);
// students sign up through the real flow (roll list + second secret + code)
async function signUp(studentId: string, name: string, secondSecret: string, mobile: string, ip: string) {
  const st = await signupStart(db, { studentId, name, passingYear: Y, secondSecret, mobile, email: `${name.split(" ")[0]!.toLowerCase()}.${tag}@example.org`, password: "correct horse battery staple" }, { ip }, new Date(), { delivery: fd });
  if (st.status !== "otp_sent") throw new Error("signup " + st.status);
  const code = (await db.query("select body from fake_outbox where channel='sms' and recipient=$1 order by id desc limit 1", [mobile])).rows[0].body.slice(0, 6);
  const done = await signupVerify(db, { signupToken: st.signupToken, code });
  if (!done.ok) throw new Error("verify");
  return done;
}
const sid = `24CS0${tag.slice(-3)}`, editId = `23EC0${tag.slice(-3)}`;
const ver = await signUp(sid, "Priya Sharma", "2004-05-04", `9876500${tag.slice(-3).replace(/\D/g, "1").padStart(3, "1")}`, "10.1.1.1");
// a second student for the admin screens to change (suspending someone signs them out, so it must not be the one whose pages are checked)
await signUp(editId, "Karthik Raja", "2003-11-20", `9876511${tag.slice(-3).replace(/\D/g, "3").padStart(3, "3")}`, "10.1.1.5");
await notify(db, { personId: ver.personId, template: "account.activated" });
await notify(db, { personId: ver.personId, template: "bill.reminder", vars: { claim: "SSDF-2026-000123" } });

const fbMobile = `9${(Date.now() % 1e9).toString().padStart(9, "3")}`;
const fb = await fallbackStart(db, { studentId: `24CS0999${tag.slice(-2)}`, name: "Asha Devi", passingYear: Y + 3, mobile: fbMobile, email: "asha.devi@example.org", password: "correct horse battery staple", proofType: "id_card", file: PNG }, { ip: "10.1.1.2" }, new Date(), { delivery: fd });
if (fb.status !== "otp_sent") throw new Error("fallback " + fb.status);
const fbCode = (await db.query("select body from fake_outbox where channel='sms' and recipient=$1 order by id desc limit 1", [fbMobile])).rows[0].body.slice(0, 6);
await fallbackVerify(db, { applicationToken: fb.applicationToken, code: fbCode });
// a second proof that arrived while the virus scanner was down: it waits in quarantine and shows as "being checked"
const down = new FakeScanner(); down.down = true;
const qMobile = `9${((Date.now() + 7) % 1e9).toString().padStart(9, "4")}`;
const quarantined = await fallbackStart(db, { studentId: `24CS0888${tag.slice(-2)}`, name: "Quarantine Kumar", passingYear: Y + 3, mobile: qMobile, email: "quarantine.kumar@example.org", password: "correct horse battery staple", proofType: "marksheet", file: PNG }, { ip: "10.1.1.4" }, new Date(), { delivery: fd, scanner: down });
if (quarantined.status !== "otp_sent") throw new Error("fallback " + quarantined.status);
const qCode = (await db.query("select body from fake_outbox where channel='sms' and recipient=$1 order by id desc limit 1", [qMobile])).rows[0].body.slice(0, 6);
await fallbackVerify(db, { applicationToken: quarantined.applicationToken, code: qCode });
await requestRecovery(db, { studentId: sid, name: "Priya Sharma", newMobile: `9000000${tag.slice(-3).replace(/\D/g, "2").padStart(3, "2")}` }, { ip: "10.1.1.3" });

// requests waiting: a new sponsor (for owner B), a deactivation, a name change
const kavithaEmail = `kavitha.${tag}@example.org`;
await proposeStaff(db, { proposedBy: ownerA.personId, name: "Kavitha Sponsor", email: kavithaEmail, role: "sponsor" });
await proposeDeactivation(db, { proposedBy: ownerA.personId, personId: sponsor.personId, role: "sponsor" }).catch(() => undefined);

mkdirSync(process.env.E2E_OUT ?? "./e2e-out", { recursive: true });
writeFileSync((process.env.E2E_OUT ?? "./e2e-out") + "/session.json", JSON.stringify({ ownerA: ownerA.token, ownerB: ownerB.token, admin: admin.token, sponsor: sponsor.token, sponsor2: sponsor2.token, approver: approver.token, categoryId: category.categoryId, categoryName: `Books ${tag}`, courseCategoryId: courseCategory.categoryId, courseCategoryName: `Course ${tag}`, fraudCategoryId: fraudCategory.categoryId, emergencyCategoryId: emergencyCategory.categoryId, emergencyCategoryName: `Emergency ${tag}`, fraudCategoryName: `Stationery ${tag}`, student: ver.token, login: { email, secret }, studentId: sid, editStudentId: editId, fbToken: fb.applicationToken, kavithaEmail, fbStudentId: `24CS0999${tag.slice(-2)}`, quarantineStudentId: `24CS0888${tag.slice(-2)}` }, null, 1));
console.log("seeded");
await db.end();
