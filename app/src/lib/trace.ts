import { appendAudit } from "./audit";
import { STATUS_LABELS } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { normalizeMobile } from "./identity";
import { formatRupees } from "./money";
import { displayName, findPersonByLookup } from "./personal-data";
import { istDayRange } from "./time";
import { auditRole, canTrace, findsByContact, isUuid, seesIdentity } from "./trace-access";
import type { TraceViewer } from "./trace-access";

export { canTrace } from "./trace-access";
export type { TraceViewer } from "./trace-access";

/**
 * Trace views and universal search (issue #78, plan section 9), for sponsors and owners.
 *
 * Search takes one box: a claim reference (SSDF-…), a payment reference (PAY-…) or its UTR, a donation reference or bank
 * reference, a student ID, mobile or email (through the blind index: the value itself is never stored in the clear), or a
 * date (YYYY-MM-DD, a day in India). Each search is in the audit log with what kind of thing it found, never the words typed.
 *
 * The claim trace rebuilds a claim's whole history in time order from the records that hold it: the claim's own timeline
 * (status changes, assignments, decisions, clocks, post-checks), its documents and their versions (fingerprint, uploader),
 * its payments (UTR, mode, who paid, who confirmed or the statement line), money the student returned, and every ledger movement made for
 * it. People are named, except the student to a viewer without `student.view_identity` (see trace-access.ts). The audit log
 * keeps the rest (each view of a document, each field changed), linked from the page.
 */

/** A search shorter than this would match too much; longer is not a reference, UTR, ID or date. */
export const QUERY_MIN = 3;
export const QUERY_MAX = 120;
/** Most claims listed for one kind of match (a person or a day can have many). */
const CLAIMS_PER_MATCH = 50;

export type SearchHit =
  | { kind: "claim"; claimId: string; ref: string; status: ClaimStatus; why: string }
  | { kind: "donation"; donationId: string; ref: string; amountPaise: number; why: string }
  | { kind: "person"; personId: string; name: string; why: string }
  | { kind: "day"; day: string; why: string };

async function claimsWhere(db: Db, sql: string, args: unknown[], why: string): Promise<SearchHit[]> {
  const { rows } = await db.query<{ id: string; ref: string; status: ClaimStatus }>(`SELECT c.id, c.ref, c.status FROM claims c WHERE ${sql} ORDER BY c.created_at DESC LIMIT ${CLAIMS_PER_MATCH}`, args);
  return rows.map((r) => ({ kind: "claim", claimId: r.id, ref: r.ref, status: r.status, why }));
}

/** What the box matched; empty when nothing did. */
export async function traceSearch(db: Db, viewer: TraceViewer, query: string, keys: Keys = getKeys()): Promise<SearchHit[]> {
  const q = query.trim();
  if (!canTrace(viewer.roles) || q.length < QUERY_MIN || q.length > QUERY_MAX) return [];
  const up = q.toUpperCase();
  const hits: SearchHit[] = [];

  hits.push(...await claimsWhere(db, "c.ref = $1", [up], "claim reference"));
  hits.push(...await claimsWhere(db, "c.id IN (SELECT claim_id FROM payments WHERE ref = $1)", [up], "payment reference"));
  hits.push(...await claimsWhere(db, "c.id IN (SELECT claim_id FROM payments WHERE upper(utr) = $1)", [up], "UTR"));
  hits.push(...await claimsWhere(db, "c.id IN (SELECT claim_id FROM student_returns WHERE ref = $1 OR utr = $1)", [up], "money returned by the student"));
  const donations = (await db.query<{ id: string; ref: string; amount_paise: string; bank_reference: string }>(
    `SELECT id, ref, amount_paise, bank_reference FROM donations WHERE ref = $1 OR bank_reference = $1
        OR id IN (SELECT donation_id FROM refunds WHERE ref = $1 OR utr = $1) LIMIT 20`, [up])).rows;
  hits.push(...donations.map((d): SearchHit => ({ kind: "donation", donationId: d.id, ref: d.ref, amountPaise: Number(d.amount_paise), why: d.ref === up ? "donation reference" : d.bank_reference === up ? "bank reference" : "refund to the donor" })));

  const day = istDayRange(q);
  if (day) {
    hits.push({ kind: "day", day: q, why: "date" });
    hits.push(...await claimsWhere(db, "c.submitted_at >= $1 AND c.submitted_at < $2", [day.from, day.to], "submitted that day"));
  }

  // A person, by the searchable fields: the student ID as typed or in capitals, the email in lower case, the mobile as stored.
  const tries: [string, string][] = findsByContact(viewer.roles) ? [["student_id", up], ["student_id", q], ["email", q.toLowerCase()]] : [];
  const mobile = findsByContact(viewer.roles) ? normalizeMobile(q) : null;
  if (mobile) tries.push(["mobile", mobile]);
  const found = new Map<string, string>();
  for (const [field, value] of tries) {
    const id = await findPersonByLookup(db, field, value, keys);
    if (id && !found.has(id)) found.set(id, field === "student_id" ? "student ID" : field);
  }
  for (const [personId, why] of found) {
    hits.push({ kind: "person", personId, name: await displayName(db, personId, keys), why });
    hits.push(...await claimsWhere(db, "c.student_person_id = $1", [personId], `claim of this person (${why})`));
  }

  const seen = new Set<string>();
  const unique = hits.filter((h) => { const key = h.kind === "claim" ? `c:${h.claimId}` : h.kind === "person" ? `p:${h.personId}` : h.kind === "donation" ? `d:${h.ref}` : `day:${h.day}`; if (seen.has(key)) return false; seen.add(key); return true; });
  await appendAudit(db, { actorPersonId: viewer.personId, actorRole: auditRole(viewer.roles), action: "trace.search", entityType: "trace", entityId: "search",
    reason: unique.length ? `found: ${[...new Set(unique.map((h) => h.why))].join(", ")}` : "nothing found" }, keys);
  return unique;
}

export interface TraceItem { at: Date; kind: "claim" | "assignment" | "document" | "payment" | "return" | "ledger"; text: string; by: string | null; detail: string | null }
export interface ClaimTrace {
  claim: { id: string; ref: string; status: ClaimStatus; claimType: string; categoryName: string; categoryVersion: number; ruleVersion: number;
    amountRequestedPaise: number | null; amountApprovedPaise: number | null; studentPersonId: string;
    /** Null when the viewer may not see a student's identity (an owner). */ studentName: string | null; createdAt: Date };
  items: TraceItem[];
}

/** The whole history of one claim, oldest first. Null for an unknown claim. Opening it is in the audit log. */
export async function claimTrace(db: Db, viewer: TraceViewer, claimId: string, keys: Keys = getKeys()): Promise<ClaimTrace | null> {
  if (!canTrace(viewer.roles) || !isUuid(claimId)) return null;
  const c = (await db.query<{ id: string; ref: string; status: ClaimStatus; claim_type: string; name: string; version: number; rule_version: number; amount_requested_paise: string | null;
    amount_approved_paise: string | null; student_person_id: string; created_at: Date }>(
    `SELECT c.id, c.ref, c.status, c.claim_type, cv.name, cv.version, c.rule_version, c.amount_requested_paise, c.amount_approved_paise, c.student_person_id, c.created_at
       FROM claims c JOIN category_versions cv ON cv.id = c.category_version_id WHERE c.id = $1`, [claimId])).rows[0];
  if (!c) return null;

  // A name per person, looked up once. The role is added only where the record says it (the claim's own timeline). The student is
  // named only to a viewer who may see their identity.
  const names = new Map<string, string>();
  if (!seesIdentity(viewer.roles)) names.set(c.student_person_id, "Student");
  const who = async (personId: string | null, role?: string | null): Promise<string> => {
    if (!personId) return "System";
    if (!names.has(personId)) names.set(personId, await displayName(db, personId, keys));
    return `${names.get(personId)!}${role ? ` (${role})` : ""}`;
  };
  const items: TraceItem[] = [];

  // The claim's timeline: status changes, assignments, clocks, post-checks.
  const events = (await db.query<{ occurred_at: Date; kind: string; from_status: ClaimStatus | null; to_status: ClaimStatus | null; actor_person_id: string | null; actor_role: string; reason: string | null; pool_free_paise: string | null }>(
    "SELECT occurred_at, kind, from_status, to_status, actor_person_id, actor_role, reason, pool_free_paise FROM claim_events WHERE claim_id = $1 ORDER BY id", [claimId])).rows;
  for (const e of events) {
    const text = e.kind === "status" ? `${e.from_status ? `${STATUS_LABELS[e.from_status]} → ` : ""}${STATUS_LABELS[e.to_status!]}` : e.kind === "assignment" ? "Assigned" : e.kind.replaceAll("_", " ");
    // A decision shows the money free in the pool when it was made (requirements v1.1, FR-14).
    const free = e.pool_free_paise === null ? null : `pool free then: ${formatRupees(Number(e.pool_free_paise))}`;
    items.push({ at: e.occurred_at, kind: e.kind === "assignment" ? "assignment" : "claim", text, by: await who(e.actor_person_id, e.actor_role), detail: [e.reason, free].filter(Boolean).join(" · ") || null });
  }

  // Documents: each version, its fingerprint and who uploaded it.
  const docs = (await db.query<{ kind: string; version: number; sha256: string; uploaded_by: string; uploaded_at: Date; scan_status: string; purged: boolean }>(
    `SELECT d.kind, v.version, v.sha256, v.uploaded_by, v.uploaded_at, v.scan_status, v.purged_at IS NOT NULL AS purged
       FROM documents d JOIN document_versions v ON v.document_id = d.id
      WHERE (d.subject_type = 'claim' AND d.subject_id = $1)
         OR d.id IN (SELECT screenshot_document_id FROM payments WHERE claim_id = $2 AND screenshot_document_id IS NOT NULL)
      ORDER BY v.uploaded_at`, [claimId, claimId])).rows;
  for (const d of docs) {
    items.push({ at: d.uploaded_at, kind: "document", text: `${d.kind.replaceAll("_", " ")} v${d.version} uploaded`, by: await who(d.uploaded_by),
      detail: `SHA-256 ${d.sha256.slice(0, 16)}…; scan ${d.scan_status}${d.purged ? "; file removed after its keeping period" : ""}` });
  }

  // Payments: who paid, the UTR, and how it was confirmed.
  const pays = (await db.query<{ ref: string; tranche_no: number; amount_paise: string; mode: string; utr: string; paid_on: string; paid_by: string; recorded_at: Date; status: string;
    confirmed_via: string | null; confirmed_by: string | null; confirmed_at: Date | null; statement_line_id: string | null; account_last4: string | null; line_date: string | null }>(
    `SELECT p.ref, p.tranche_no, p.amount_paise, p.mode, p.utr, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.paid_by, p.recorded_at, p.status, p.confirmed_via, p.confirmed_by, p.confirmed_at,
            p.statement_line_id, b.account_last4, to_char(l.txn_date, 'YYYY-MM-DD') AS line_date
       FROM payments p LEFT JOIN bank_account_versions b ON b.id = p.bank_account_version_id
       LEFT JOIN bank_statement_lines l ON l.id::text = p.statement_line_id
      WHERE p.claim_id = $1 ORDER BY p.recorded_at`, [claimId])).rows;
  for (const p of pays) {
    items.push({ at: p.recorded_at, kind: "payment", text: `${p.ref} paid ${formatRupees(Number(p.amount_paise))} by ${p.mode.toUpperCase()}${p.tranche_no > 1 ? ` (part ${p.tranche_no})` : ""}`,
      by: await who(p.paid_by), detail: `UTR ${p.utr}; paid on ${p.paid_on}${p.account_last4 ? `; to the account ending ${p.account_last4}` : ""}${p.status === "returned" ? "; came back" : ""}` });
    if (p.confirmed_at) {
      items.push({ at: p.confirmed_at, kind: "payment", text: `${p.ref} confirmed`, by: p.confirmed_via === "person" ? await who(p.confirmed_by) : "Bank statement",
        detail: p.confirmed_via === "statement" ? `statement line ${p.line_date ?? ""}`.trim() : null });
    }
  }

  // Money the student paid back on this claim.
  const returns = (await db.query<{ ref: string; amount_paise: string; utr: string; status: string; recorded_at: Date; recorded_by: string }>(
    "SELECT ref, amount_paise, utr, status, recorded_at, recorded_by FROM student_returns WHERE claim_id = $1 ORDER BY recorded_at", [claimId])).rows;
  for (const r of returns) {
    items.push({ at: r.recorded_at, kind: "return", text: `${r.ref}: student returned ${formatRupees(Number(r.amount_paise))}`, by: await who(r.recorded_by), detail: `UTR ${r.utr}; ${r.status}` });
  }

  // Every ledger movement made for it (payments and returns are filed under the claim): what moved between which buckets.
  const ledger = (await db.query<{ kind: string; ref: string | null; memo: string | null; created_by: string | null; created_at: Date; entries: { account: string; amount: string }[] }>(
    `SELECT t.kind, t.ref, t.memo, t.created_by, t.created_at,
            (SELECT json_agg(json_build_object('account', e.account, 'amount', e.amount_paise) ORDER BY e.id) FROM ledger_entries e WHERE e.transaction_id = t.id) AS entries
       FROM ledger_transactions t
      WHERE t.source_type = 'claim' AND t.source_id = $1
      ORDER BY t.created_at`, [claimId])).rows;
  for (const l of ledger) {
    const moved = (l.entries ?? []).map((e) => `${e.account} ${Number(e.amount) > 0 ? "+" : "−"}${formatRupees(Math.abs(Number(e.amount)))}`).join(", ");
    items.push({ at: l.created_at, kind: "ledger", text: `Ledger: ${l.kind}${l.ref ? ` (${l.ref})` : ""}`, by: await who(l.created_by), detail: [moved, l.memo].filter(Boolean).join("; ") });
  }

  items.sort((a, b) => a.at.getTime() - b.at.getTime());
  await appendAudit(db, { actorPersonId: viewer.personId, actorRole: auditRole(viewer.roles), action: "trace.claim_viewed", entityType: "claim", entityId: claimId, subjectPersonId: c.student_person_id }, keys);
  return {
    claim: { id: c.id, ref: c.ref, status: c.status, claimType: c.claim_type, categoryName: c.name, categoryVersion: c.version, ruleVersion: c.rule_version,
      amountRequestedPaise: c.amount_requested_paise === null ? null : Number(c.amount_requested_paise), amountApprovedPaise: c.amount_approved_paise === null ? null : Number(c.amount_approved_paise),
      studentPersonId: c.student_person_id, studentName: seesIdentity(viewer.roles) ? names.get(c.student_person_id) ?? await displayName(db, c.student_person_id, keys) : null, createdAt: c.created_at },
    items,
  };
}
