import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { processFundsQueue } from "./funds";
import { move, reverse } from "./ledger";
import { notify } from "./notifications";
import { amountInWords, renderPdf } from "./pdf";
import type { PdfLine } from "./pdf";
import { KeyDestroyedError, createPerson, findPersonByLookup, getFields, setField } from "./personal-data";
import { nextReference } from "./references";
import { istDate } from "./time";
import { withTransaction } from "./tx";

/**
 * Donations (issue #59, plan section 6). A sponsor records money the trust bank account received: donor,
 * amount, mode, bank reference and date. It is UNCONFIRMED and not in the pool until a different person
 * confirms it, or a matching bank-statement line does (the statement import, #64, calls
 * confirmDonationFromStatement). Once confirmed, a receipt (with the 80G wording when the trust is registered)
 * can be downloaded. All donations, large and small, go to the trust bank account: there is no cash mode.
 *
 * Ledger: recording moves the amount sponsor_funds → donations_unconfirmed; confirming moves it
 * donations_unconfirmed → trust_bank (the pool); cancelling an unconfirmed donation reverses the record.
 */
export const DONATION_MODES = ["neft", "rtgs", "imps", "upi", "cheque"] as const;
export type DonationMode = (typeof DONATION_MODES)[number];
export const DONATION_STATUSES = ["unconfirmed", "confirmed", "cancelled"] as const;
export type DonationStatus = (typeof DONATION_STATUSES)[number];

/** Donor values in the personal-data store (their own person id, so they can be erased on request). */
const DONOR_FIELDS = ["donor_name", "donor_pan", "donor_email", "donor_address"] as const;
const MAX_DONATION_PAISE = 100_00_00_000_00; // ₹100 crore: anything larger is a typing mistake

export class DonationError extends DomainError {
  constructor(code: "invalid" | "duplicate_reference" | "not_found" | "not_unconfirmed" | "same_person" | "not_confirmed", message: string, problems: string[] = []) {
    super(code, message, { invalid: 400, duplicate_reference: 409, not_found: 404, not_unconfirmed: 409, same_person: 403, not_confirmed: 409 }[code], problems.length ? { problems } : {});
  }
}

export interface DonorInput { name: string; pan?: string | null; email?: string | null; address?: string | null }
export interface RecordInput {
  recordedBy: string;
  donor: DonorInput;
  amountPaise: number;
  mode: DonationMode;
  bankReference: string;
  /** The date the money reached the bank, YYYY-MM-DD (India). */
  receivedOn: string;
}

/** UTRs and cheque numbers are compared without case or surrounding spaces. */
export const normaliseBankReference = (s: string) => s.trim().toUpperCase();
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export function validateDonation(p: Omit<RecordInput, "recordedBy">, now = new Date()): string[] {
  const problems: string[] = [];
  const name = p.donor.name?.trim() ?? "";
  if (name.length < 2 || name.length > 200) problems.push("donor name: 2 to 200 characters");
  if (p.donor.pan && !PAN.test(p.donor.pan.trim().toUpperCase())) problems.push("PAN: 10 characters like ABCDE1234F");
  if (p.donor.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.donor.email.trim())) problems.push("email: not a valid address");
  if (p.donor.address && p.donor.address.length > 500) problems.push("address: at most 500 characters");
  if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0 || p.amountPaise > MAX_DONATION_PAISE) problems.push("amount: a positive amount in paise, at most ₹100 crore");
  if (!DONATION_MODES.includes(p.mode)) problems.push(`mode: one of ${DONATION_MODES.join(", ")}`);
  if (!/^[A-Z0-9/-]{4,40}$/.test(normaliseBankReference(p.bankReference ?? ""))) problems.push("bank reference: 4 to 40 letters, digits, '/' or '-'");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.receivedOn) || Number.isNaN(Date.parse(`${p.receivedOn}T00:00:00Z`))) problems.push("date received: YYYY-MM-DD");
  else if (p.receivedOn > istDate(now)) problems.push("date received: cannot be in the future");
  return problems;
}

const isUniqueViolation = (e: unknown, constraint: string) =>
  (e as { code?: string }).code === "23505" && (e as { constraint?: string }).constraint === constraint;

/** The donor's person id: the same donor (by PAN) is found again, otherwise a new person is created. */
async function donorPerson(db: Db, d: DonorInput, keys: Keys): Promise<string> {
  const pan = d.pan?.trim().toUpperCase() || null;
  const existing = pan ? await findPersonByLookup(db, "donor_pan", pan, keys) : null;
  const id = existing ?? await createPerson(db, keys);
  await setField(db, id, "donor_name", d.name.trim(), {}, keys);
  if (pan) await setField(db, id, "donor_pan", pan, { lookup: true }, keys);
  if (d.email?.trim()) await setField(db, id, "donor_email", d.email.trim(), {}, keys);
  if (d.address?.trim()) await setField(db, id, "donor_address", d.address.trim(), {}, keys);
  return id;
}

const rupeesText = (paise: number) => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });

export async function recordDonation(pool: Pool, p: RecordInput, now = new Date(), keys: Keys = getKeys()): Promise<{ id: string; ref: string }> {
  const problems = validateDonation(p, now);
  if (problems.length > 0) throw new DonationError("invalid", "The donation has mistakes", problems);
  const bankReference = normaliseBankReference(p.bankReference);
  return withTransaction(pool, async (db) => {
    const donor = await donorPerson(db, p.donor, keys);
    const ref = await nextReference(db, "donation", now);
    let id: string;
    try {
      id = (await db.query<{ id: string }>(
        `INSERT INTO donations (ref, donor_person_id, amount_paise, mode, bank_reference, received_on, recorded_by, recorded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [ref, donor, p.amountPaise, p.mode, bankReference, p.receivedOn, p.recordedBy, now],
      )).rows[0]!.id;
    } catch (e) {
      if (isUniqueViolation(e, "donations_bank_reference")) throw new DonationError("duplicate_reference", "A donation with this bank reference is already recorded");
      throw e;
    }
    await move(db, { kind: "donation.record", ref, sourceType: "donation", sourceId: id, createdBy: p.recordedBy, from: "sponsor_funds", to: "donations_unconfirmed", amountPaise: p.amountPaise }, now);
    await appendAudit(db, { actorPersonId: p.recordedBy, actorRole: "sponsor", action: "donation.recorded", entityType: "donation", entityId: id, reason: ref }, keys);
    // Every other sponsor is asked to confirm it.
    const others = await db.query<{ person_id: string }>(
      "SELECT DISTINCT person_id FROM users WHERE role = 'sponsor' AND status = 'active' AND person_id <> $1", [p.recordedBy],
    );
    for (const o of others.rows) {
      await notify(db, { personId: o.person_id, template: "donation.to_confirm", vars: { ref, amount: rupeesText(p.amountPaise) }, dedupeKey: `donation.to_confirm:${id}` }, now);
    }
    return { id, ref };
  });
}

interface DonationRow {
  id: string; ref: string; donor_person_id: string; amount_paise: string; mode: DonationMode; bank_reference: string;
  received_on: string; status: DonationStatus; recorded_by: string; confirmed_via: "person" | "statement" | null;
  confirmed_by: string | null; confirmed_at: Date | null;
}
const COLUMNS = "id, ref, donor_person_id, amount_paise, mode, bank_reference, to_char(received_on, 'YYYY-MM-DD') AS received_on, status, recorded_by, confirmed_via, confirmed_by, confirmed_at";

async function lockUnconfirmed(db: Db, id: string): Promise<DonationRow> {
  const r = (await db.query<DonationRow>(`SELECT ${COLUMNS} FROM donations WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!r) throw new DonationError("not_found", "Unknown donation");
  if (r.status !== "unconfirmed") throw new DonationError("not_unconfirmed", `This donation is already ${r.status}`);
  return r;
}

async function markConfirmed(db: Db, d: DonationRow, via: { by: string | null; statementLineId?: string }, now: Date, keys: Keys): Promise<void> {
  await db.query(
    "UPDATE donations SET status = 'confirmed', confirmed_via = $2, confirmed_by = $3, statement_line_id = $4, confirmed_at = $5 WHERE id = $1",
    [d.id, via.by ? "person" : "statement", via.by, via.statementLineId ?? null, now],
  );
  await move(db, { kind: "donation.confirm", ref: d.ref, sourceType: "donation", sourceId: d.id, createdBy: via.by, from: "donations_unconfirmed", to: "trust_bank", amountPaise: Number(d.amount_paise) }, now);
  await appendAudit(db, { actorPersonId: via.by, actorRole: via.by ? "sponsor" : "system", action: "donation.confirmed", entityType: "donation", entityId: d.id, reason: via.statementLineId ? `statement line ${via.statementLineId}` : d.ref }, keys);
}

/** A second person confirms the money is in the bank. The person who recorded it cannot. */
export async function confirmDonation(pool: Pool, p: { id: string; confirmedBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const d = await lockUnconfirmed(db, p.id);
    if (d.recorded_by === p.confirmedBy) throw new DonationError("same_person", "A different person must confirm a donation you recorded");
    await markConfirmed(db, d, { by: p.confirmedBy }, now, keys);
  });
  // New money in the pool: claims waiting for funds are served at once (Emergency first).
  await processFundsQueue(pool, now, keys);
}

/** For the bank statement import (#64): a matching credit line confirms the donation. Runs in the caller's transaction. */
export async function confirmDonationFromStatement(db: Db, p: { id: string; statementLineId: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await markConfirmed(db, await lockUnconfirmed(db, p.id), { by: null, statementLineId: p.statementLineId }, now, keys);
}

/** A donation recorded by mistake (wrong amount, typo in the reference) is cancelled before it is confirmed. */
export async function cancelDonation(pool: Pool, p: { id: string; cancelledBy: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new DonationError("invalid", "Give a reason (3 to 500 characters)");
  await withTransaction(pool, async (db) => {
    const d = await lockUnconfirmed(db, p.id);
    await db.query("UPDATE donations SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, cancel_reason = $4 WHERE id = $1", [d.id, p.cancelledBy, now, reason]);
    const recorded = (await db.query<{ id: string }>(
      "SELECT id FROM ledger_transactions WHERE source_type = 'donation' AND source_id = $1 AND kind = 'donation.record'", [d.id],
    )).rows[0]!;
    await reverse(db, { transactionId: recorded.id, kind: "donation.cancel", createdBy: p.cancelledBy, memo: reason }, now);
    await appendAudit(db, { actorPersonId: p.cancelledBy, actorRole: "sponsor", action: "donation.cancelled", entityType: "donation", entityId: d.id, reason }, keys);
  });
}

export interface Donation {
  id: string; ref: string; donorName: string | null; amountPaise: number; mode: DonationMode; bankReference: string;
  receivedOn: string; status: DonationStatus; recordedBy: string; confirmedVia: "person" | "statement" | null; confirmedAt: Date | null;
  /** True when the person asking may confirm it (it is unconfirmed and they did not record it). */
  canConfirm: boolean;
}

async function donorName(db: Db, personId: string, keys: Keys): Promise<string | null> {
  try {
    return (await getFields(db, personId, ["donor_name"], keys)).donor_name ?? null;
  } catch (e) {
    if (e instanceof KeyDestroyedError) return null; // the donor asked to be erased; the money record stays
    throw e;
  }
}

/** Sponsors' list, newest first. */
export async function listDonations(db: Db, viewer: string, opts: { status?: DonationStatus; limit?: number } = {}, keys: Keys = getKeys()): Promise<Donation[]> {
  const { rows } = await db.query<DonationRow>(
    `SELECT ${COLUMNS} FROM donations WHERE ($1::text IS NULL OR status = $1) ORDER BY recorded_at DESC, ref DESC LIMIT $2`,
    [opts.status ?? null, Math.min(opts.limit ?? 100, 500)],
  );
  const out: Donation[] = [];
  for (const r of rows) {
    out.push({
      id: r.id, ref: r.ref, donorName: await donorName(db, r.donor_person_id, keys), amountPaise: Number(r.amount_paise), mode: r.mode,
      bankReference: r.bank_reference, receivedOn: r.received_on, status: r.status, recordedBy: r.recorded_by,
      confirmedVia: r.confirmed_via, confirmedAt: r.confirmed_at, canConfirm: r.status === "unconfirmed" && r.recorded_by !== viewer,
    });
  }
  return out;
}

/** Unconfirmed donations that could match a credit line on the bank statement (#64). */
export async function findUnconfirmedByReference(db: Db, bankReference: string): Promise<{ id: string; amountPaise: number; receivedOn: string } | null> {
  const r = (await db.query<{ id: string; amount_paise: string; received_on: string }>(
    "SELECT id, amount_paise, to_char(received_on, 'YYYY-MM-DD') AS received_on FROM donations WHERE bank_reference = $1 AND status = 'unconfirmed'",
    [normaliseBankReference(bankReference)],
  )).rows[0];
  return r ? { id: r.id, amountPaise: Number(r.amount_paise), receivedOn: r.received_on } : null;
}

export interface Issuer { name: string; address?: string; pan?: string; registration80G?: string }

const MODE_NAMES: Record<DonationMode, string> = { neft: "NEFT", rtgs: "RTGS", imps: "IMPS", upi: "UPI", cheque: "Cheque" };

/** The receipt for a confirmed donation, as a PDF. The receipt number is the donation reference. */
export async function donationReceipt(db: Db, id: string, issuer: Issuer, keys: Keys = getKeys()): Promise<{ filename: string; pdf: Buffer }> {
  const d = (await db.query<DonationRow>(`SELECT ${COLUMNS} FROM donations WHERE id = $1`, [id])).rows[0];
  if (!d) throw new DonationError("not_found", "Unknown donation");
  if (d.status !== "confirmed") throw new DonationError("not_confirmed", "A receipt is issued only after the donation is confirmed");
  let donor: Record<string, string | null>;
  try {
    donor = await getFields(db, d.donor_person_id, [...DONOR_FIELDS], keys);
  } catch (e) {
    if (e instanceof KeyDestroyedError) throw new DonationError("not_found", "The donor's details were erased; no receipt can be made");
    throw e;
  }
  const amount = Number(d.amount_paise);
  const lines: PdfLine[] = [
    { text: issuer.name, size: 18, bold: true },
    ...(issuer.address ? [{ text: issuer.address, size: 10 }] : []),
    ...(issuer.pan ? [{ text: `PAN: ${issuer.pan}`, size: 10 }] : []),
    { text: "Donation receipt", size: 14, bold: true, gapBefore: 18 },
    { text: `Receipt number: ${d.ref}`, gapBefore: 6 },
    { text: `Date received: ${d.received_on}` },
    { text: "Received from", bold: true, gapBefore: 12 },
    { text: donor.donor_name ?? "" },
    ...(donor.donor_address ? [{ text: donor.donor_address }] : []),
    ...(donor.donor_pan ? [{ text: `PAN: ${donor.donor_pan}` }] : []),
    { text: "Amount", bold: true, gapBefore: 12 },
    { text: `Rs ${rupeesText(amount)}` },
    { text: amountInWords(amount) },
    { text: `Paid by ${MODE_NAMES[d.mode]}, bank reference ${d.bank_reference}, into the trust's bank account.`, gapBefore: 12 },
    ...(issuer.registration80G
      ? [{ text: `This donation qualifies for deduction under section 80G of the Income-tax Act, 1961. 80G registration number: ${issuer.registration80G}.`, gapBefore: 12 }]
      : []),
    { text: "This receipt was produced by the fund's records system after the donation was confirmed.", size: 9, gapBefore: 24 },
  ];
  return { filename: `${d.ref}.pdf`, pdf: renderPdf(lines, `Donation receipt ${d.ref}`) };
}
