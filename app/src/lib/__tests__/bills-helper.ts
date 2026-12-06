import type { Pool } from "pg";
import { uploadBill } from "../bills";
import { confirmPayment, recordPayment } from "../payments";
import { istDate } from "../time";
import { jpeg } from "./files";
import { k } from "./helpers";
import { readyClaim, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";

/** An advance paid and confirmed at `t0` (day 0 of its bill clock). */
export async function paidAdvance(db: Pool, o: { amountRupees?: number; t0?: Date } = {}) {
  const t0 = o.t0 ?? new Date();
  const r = await readyClaim(db, { amountRupees: o.amountRupees ?? 2000, claimType: "advance" });
  const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
  const { paymentId } = await recordPayment(db, { claimId: r.claim.id, paidBy: payer, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise: r.due, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k);
  await confirmPayment(db, { paymentId, confirmedBy: checker }, t0, k);
  return { ...r, t0 };
}

/** A paid advance whose bill the student has uploaded (BILL SUBMITTED). */
export async function submittedBill(db: Pool, o: { amountRupees?: number } = {}) {
  const r = await paidAdvance(db, o);
  await uploadBill(db, { studentPersonId: r.s.personId, claimId: r.claim.id, file: jpeg("bill") }, {}, new Date(), { scanner }, k);
  return r;
}
