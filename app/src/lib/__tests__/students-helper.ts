import type { Pool } from "pg";
import type { Delivery, Message } from "../delivery";
import { createPerson } from "../personal-data";
import { confirmImport, previewImport } from "../roll-list";
import { signupStart, signupVerify } from "../student-auth";
import { assignRole } from "../users";
import { testKeys, uid } from "./helpers";

export { PASSWORD, hours, mins } from "./helpers";
import { PASSWORD } from "./helpers";
// A different starting point in a large range on every run and in every test file, so rate-limit counters from other runs or files cannot interfere.
let ipn = Math.floor(Math.random() * 250 * 250 * 200);
export const ip = () => `10.${Math.floor(ipn / 62_500) % 250}.${Math.floor(ipn / 250) % 250}.${ipn++ % 250}`;

/** Records messages instead of sending them. */
export class Capture implements Delivery {
  messages: Message[] = [];
  failSms = false;
  failEmail = false;
  async send(m: Message) {
    if (m.channel === "sms" && this.failSms) throw new Error("sms down");
    if (m.channel === "email" && this.failEmail) throw new Error("email down");
    this.messages.push(m);
  }
  to(channel: "sms" | "email", recipient: string) { return this.messages.filter((m) => m.channel === channel && m.to === recipient); }
  code(channel: "sms" | "email", recipient?: string) {
    const list = recipient ? this.to(channel, recipient) : this.messages.filter((m) => m.channel === channel);
    return list.at(-1)?.body.slice(0, 6) ?? "";
  }
}

let mobileCounter = 0;
export const freshMobile = () => `9${String(Date.now()).slice(-6)}${String(mobileCounter++ % 1000).padStart(3, "0")}`;

/** An ACTIVE student created the normal way (roll list → sign-up → code). */
export async function makeStudent(db: Pool, opts: { year?: number } = {}) {
  const k = testKeys;
  const id = uid();
  const mobile = freshMobile();
  const email = `${id.toLowerCase()}@example.org`;
  const year = opts.year ?? 2027;
  const admin = await createPerson(db, k);
  const { batchId } = await previewImport(db, { csv: `student_id,name,passing_year,dob\n${id},Priya Sharma,${year},2003-05-04\n`, uploadedBy: admin }, {}, k);
  await confirmImport(db, { batchId, confirmedBy: admin }, {}, k);
  const d = new Capture();
  const now = new Date();
  const r = await signupStart(db, { studentId: id, name: "Priya Sharma", passingYear: year, secondSecret: "2003-05-04", mobile, email, password: PASSWORD }, { ip: ip() }, now, { delivery: d }, k);
  if (r.status !== "otp_sent") throw new Error(`sign-up failed: ${r.status}`);
  const v = await signupVerify(db, { signupToken: r.signupToken, code: d.code("sms") }, {}, now, k);
  if (!v.ok) throw new Error("verify failed");
  return { id, personId: v.personId, token: v.token, mobile, email, now, admin };
}

/** An admin account (role only; routes are not involved in these tests). */
export async function makeAdmin(db: Pool) {
  const p = await createPerson(db, testKeys);
  await assignRole(db, p, "admin");
  return p;
}

/** A staff person holding the given roles (several roles on one person are allowed). */
export async function makeStaff(db: Pool, ...roles: ("approver" | "sponsor" | "admin" | "owner" | "volunteer" | "reviewer")[]) {
  const p = await createPerson(db, testKeys);
  for (const r of roles) await assignRole(db, p, r);
  return p;
}
