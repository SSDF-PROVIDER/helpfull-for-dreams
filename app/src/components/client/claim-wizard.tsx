"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { Alert, Badge, Button, CheckboxField, FileField, TextAreaField, TextField } from "@/components/ui";
import { EMERGENCY_KINDS, EMERGENCY_KIND_WORDS } from "@/lib/domain";
import type { ClaimType, EmergencyKind } from "@/lib/domain";
import { formatRupees, rupees } from "@/lib/money";
import { DOCUMENT_WORDS, documentSlots, missingDocuments } from "@/lib/claim-documents";
import type { ClaimFormDocumentKind } from "@/lib/claim-documents";
import { lastDayBefore } from "@/lib/time";
import { useApi } from "./api";
import { errorText } from "./messages";
import { toast } from "./toast";

export interface WizardCategory {
  id: string; name: string; group: string; description: string; period: string; maxText: string; leftText: string; claimTypes: ClaimType[]; emergency: boolean;
  /** What this student can still ask for in it now (the whole Max for a per-incident category), so Next can stop an amount above it; submitting checks it again. */
  leftPaise: number; perIncident: boolean;
  /** A course category can also be paid back in one payment, which needs the completion certificate. */
  course: boolean;
  /** An advance or a course in this category needs a quotation (FR-04). */
  quotationRequired?: boolean;
  /** "every Monday" when the category is reviewed on a cycle, else empty. */
  reviewText?: string;
  /** Kinds of claim that are blocked for this student right now, with the reason in words. */
  blocked: Partial<Record<ClaimType, string>>;
}
export interface WizardDocument { documentId: string; kind: string; version: number; checking: boolean }
export interface WizardDraft {
  id: string; categoryId: string; claimType: ClaimType; amount: string; purpose: string; billNumber: string; vendor: string; billDate: string;
  courseEndDate: string; emergencyKind: EmergencyKind | ""; items: { description: string; price: string }[]; documents: WizardDocument[]; expiresOn: string;
  /** Requirements v1.1: what it costs in all and money from elsewhere (rupees as typed), and a course's institute dates. */
  totalCost: string; otherFunding: string; otherFundingNote: string; instalments: { dueOn: string; amount: string }[];
}
export interface WizardDeclaration { version: string; paragraphs: readonly string[] }
/** Numbers the form quotes to the student, from the rules now in force: how a course is paid, and how long an emergency has to send proof. */
export interface WizardTerms { firstPartPct: number; proofDays: number; emergencyProofDays: number; leadDays: number }

type Step = "category" | "type" | "details" | "documents" | "review";
/** Amounts in the form are rupees. */
const rupeesText = (n: number) => formatRupees(rupees(n));
/** Rupees as typed in a text box (not type="number", so a mouse wheel cannot change it: #152), or null when it is not a number at all. */
const typedRupees = (s: string): number | null => { const v = s.trim() === "" ? Number.NaN : Number(s.trim()); return Number.isFinite(v) ? v : null; };
const STEPS_BEFORE_DRAFT: Step[] = ["category", "type"];

/**
 * The claim form: category, kind of claim, details, documents, then the declaration and submit. The draft is saved as the
 * student goes (and can be left and continued), and nothing is sent to the fund until they accept the declaration.
 */
export function ClaimWizard({ categories, declaration, terms, draft, startCategoryId, laterSupportId }: {
  categories: WizardCategory[]; declaration: WizardDeclaration; terms: WizardTerms; draft?: WizardDraft; startCategoryId?: string;
  /** Approved later support this new claim is for (its category is the start category). */
  laterSupportId?: string;
}) {
  const router = useRouter();
  const call = useApi();
  const heading = useRef<HTMLHeadingElement>(null);
  const [claimId, setClaimId] = useState(draft?.id);
  const [categoryId, setCategoryId] = useState(draft?.categoryId ?? startCategoryId ?? "");
  const [claimType, setClaimType] = useState<ClaimType | "">(draft?.claimType ?? "");
  const [amount, setAmount] = useState(draft?.amount ?? "");
  const [purpose, setPurpose] = useState(draft?.purpose ?? "");
  const [billNumber, setBillNumber] = useState(draft?.billNumber ?? "");
  const [vendor, setVendor] = useState(draft?.vendor ?? "");
  const [billDate, setBillDate] = useState(draft?.billDate ?? "");
  const [courseEndDate, setCourseEndDate] = useState(draft?.courseEndDate ?? "");
  const [emergencyKind, setEmergencyKind] = useState<EmergencyKind | "">(draft?.emergencyKind ?? "");
  const [items, setItems] = useState(draft?.items ?? []);
  const [totalCost, setTotalCost] = useState(draft?.totalCost ?? "");
  const [otherFunding, setOtherFunding] = useState(draft?.otherFunding ?? "");
  const [otherFundingNote, setOtherFundingNote] = useState(draft?.otherFundingNote ?? "");
  const [instalments, setInstalments] = useState(draft?.instalments ?? []);
  const [documents, setDocuments] = useState(draft?.documents ?? []);
  const [expiresOn, setExpiresOn] = useState(draft?.expiresOn ?? "");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; problems?: string[] } | null>(null);

  const category = categories.find((c) => c.id === categoryId);
  const isReimbursement = claimType === "reimbursement";
  const isCourse = claimType === "staged";
  // A draft keeps the category and kind it was started with: they are chosen only until the first save. The steps stay counted, so the
  // counter does not jump when the draft is saved (#152); they just cannot be gone back to, and the details say why.
  const locked = Boolean(claimId);
  // The documents this claim takes and the ones still missing: the same list the server checks (claim-documents.ts).
  const slots = category && claimType ? documentSlots(category, claimType) : [];
  const missing = category && claimType ? missingDocuments(category, claimType, documents.map((d) => d.kind)) : [];
  // A reimbursement always has its documents step; an advance or a course has one for its quotation (never an Emergency, proved afterwards).
  const steps: Step[] = [...STEPS_BEFORE_DRAFT, "details", ...(isReimbursement || (slots.length > 0 && !category?.emergency) ? (["documents"] as Step[]) : []), "review"];
  // A saved draft opens at its details; coming from a category on the home page, the category is already chosen.
  const [step, setStep] = useState<Step>(draft ? "details" : startCategoryId && categories.some((c) => c.id === startCategoryId) ? "type" : "category");
  const index = steps.indexOf(step);
  const canGoBack = index > 0 && !(locked && STEPS_BEFORE_DRAFT.includes(steps[index - 1]!));
  useEffect(() => { heading.current?.focus(); }, [step]);

  const filledItems = items.filter((i) => i.description.trim() || i.price.trim());
  // Added up in whole paise, so 0.10 + 0.20 is 0.30 and not 0.30000000000000004.
  const itemsTotal = filledItems.reduce((sum, i) => sum + Math.round((Number(i.price) || 0) * 100), 0) / 100;
  const fail = (r: { data: { error?: string; message?: string; problems?: string[] } }) => setError({ text: errorText(r.data.error, r.data.message), problems: r.data.problems });

  const amountRupees = filledItems.length > 0 ? itemsTotal : typedRupees(amount);
  // A course's institute dates (v1.1): their sum is the total cost.
  const filledDates = isCourse ? instalments.filter((x) => x.dueOn.trim() || x.amount.trim()) : [];
  const datesTotal = filledDates.reduce((sum, x) => sum + Math.round((Number(x.amount) || 0) * 100), 0) / 100;
  const totalRupees = filledDates.length > 0 ? datesTotal : typedRupees(totalCost);
  const otherRupees = typedRupees(otherFunding);
  const kindWords = isReimbursement ? t("I have already paid") : isCourse ? (filledDates.length > 0 ? t("Course, paid on the institute's dates") : t("Course, paid in two parts")) : t("Advance");

  /** Saves the draft (creating it the first time). Returns whether it worked. */
  async function save(): Promise<boolean> {
    setError(null);
    const notNumbers = [...(filledItems.length === 0 && amount.trim() !== "" && amountRupees === null ? [t("Amount")] : []),
      ...filledItems.flatMap((i, n) => (typedRupees(i.price) === null ? [t("Price {n} (₹)", { n: n + 1 })] : [])),
      ...(filledDates.length === 0 && totalCost.trim() !== "" && typedRupees(totalCost) === null ? [t("Total cost (₹)")] : []),
      ...(otherFunding.trim() !== "" && otherRupees === null ? [t("Money from elsewhere (₹)")] : []),
      ...filledDates.flatMap((x, n) => (typedRupees(x.amount) === null ? [t("Institute amount {n} (₹)", { n: n + 1 })] : []))];
    if (notNumbers.length > 0) { setError({ text: t("Write the amount in rupees, for example 1500 or 1500.50."), problems: notNumbers }); return false; }
    setBusy(true);
    const r = await call<{ id: string; expiresAt: string | null }>("/api/student/claims", { body: {
      claimId, categoryId, claimType, amount: filledItems.length > 0 ? undefined : amountRupees,
      purpose, billNumber, vendor, billDate, ...(isCourse ? { courseEndDate } : {}), ...(category?.emergency && emergencyKind ? { emergencyKind } : {}), items: filledItems.map((i) => ({ description: i.description, price: Number(i.price) })),
      totalCost: filledDates.length > 0 ? undefined : totalCost.trim() === "" ? null : totalRupees, otherFunding: otherFunding.trim() === "" ? null : otherRupees, otherFundingNote,
      ...(isCourse ? { instalments: filledDates.map((x) => ({ dueOn: x.dueOn, amount: Number(x.amount) })) } : {}),
      ...(!claimId && laterSupportId ? { laterSupportId } : {}),
    } });
    setBusy(false);
    if (!r.ok) { fail(r); return false; }
    setClaimId(r.data.id);
    if (r.data.expiresAt) setExpiresOn(lastDayBefore(new Date(r.data.expiresAt)));
    return true;
  }

  async function next() {
    setError(null);
    if (step === "category" && !categoryId) return setError({ text: t("Choose what you are claiming for.") });
    if (step === "type" && !claimType) return setError({ text: t("Choose the kind of claim.") });
    // More than the student can still claim here: stopped now, before bills are uploaded for it (#152). Saving the draft and leaving stays allowed.
    if (step === "details" && category && amountRupees !== null && rupees(amountRupees) > category.leftPaise) {
      return setError({ text: category.perIncident
        ? t("The most you can ask for in {name} is {max}. Lower the amount to continue.", { name: category.name, max: category.maxText })
        : t("You have {left} left in {name} {period}. Lower the amount to continue.", { left: formatRupees(category.leftPaise), name: category.name, period: category.period }) });
    }
    if (step === "details" && !(await save())) return;
    setStep(steps[index + 1]!);
  }

  async function saveAndLeave() { if (await save()) { toast(t("Draft saved.")); router.push("/student"); } }

  async function upload(e: React.FormEvent<HTMLFormElement>, kind: ClaimFormDocumentKind) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (!(data.get("file") instanceof File) || (data.get("file") as File).size === 0) return setError({ text: t("Choose a photo or PDF first.") });
    data.set("kind", kind);
    setBusy(true); setError(null);
    const res = await fetch(`/api/student/claims/${claimId}/documents`, { method: "POST", body: data });
    const body = (await res.json().catch(() => ({}))) as { documentId?: string; version?: number; checking?: boolean; error?: string; message?: string };
    setBusy(false);
    if (!res.ok) return setError({ text: errorText(body.error, body.message) });
    setDocuments((docs) => [...docs.filter((d) => d.documentId !== body.documentId), { documentId: body.documentId!, kind, version: body.version!, checking: Boolean(body.checking) }]);
    form.reset();
    toast(t("Added."));
  }

  async function submit() {
    setBusy(true); setError(null);
    const r = await call<{ ref: string }>(`/api/student/claims/${claimId}/submit`, { body: { declarationVersion: declaration.version, accepted } });
    setBusy(false);
    if (!r.ok) return fail(r);
    toast(t("Submitted. Your reference is {ref}.", { ref: r.data.ref }));
    router.push("/student");
    router.refresh();
  }

  const title: Record<Step, string> = { category: t("What are you claiming for?"), type: t("Which kind of claim?"), details: t("The details"), documents: t("Your documents"), review: t("Check and send") };

  return (
    <div className="stack">
      <p className="muted" aria-live="polite">{t("Step {n} of {total}", { n: index + 1, total: steps.length })}{expiresOn ? ` · ${t("Your draft is kept until {date}.", { date: expiresOn })}` : ""}</p>
      <h2 ref={heading} tabIndex={-1}>{title[step]}</h2>
      {error ? <Alert kind="error" title={error.text}>{error.problems?.length ? <ul>{error.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}</Alert> : null}

      {step === "category" ? (
        <fieldset className="stack">
          <legend className="sr-only">{t("Category")}</legend>
          {categories.map((c) => {
            const blocked = c.claimTypes.every((type) => c.blocked[type]) ? c.blocked[c.claimTypes[0]!] : undefined; // blocked whatever kind of claim is chosen
            return (
              <div className="check" key={c.id}>
                <input id={`cat-${c.id}`} type="radio" name="category" disabled={Boolean(blocked)} checked={categoryId === c.id} onChange={() => { setCategoryId(c.id); setClaimType(""); }} />
                <div><label htmlFor={`cat-${c.id}`}><strong>{c.name}</strong> <span className="muted">({c.group})</span></label>
                  {c.description ? <p className="hint">{c.description}</p> : null}
                  <p className="hint">{t("Up to {max} {period}.", { max: c.maxText, period: c.period })} {c.leftText}{c.emergency ? ` ${t("For emergencies.")}` : ""}</p>
                  {c.reviewText ? <p className="hint">{t("Claims are looked at together {when}.", { when: t(c.reviewText) })}</p> : null}
                  {blocked ? <p className="hint"><strong>{t("Not available now:")}</strong> {blocked}</p> : null}</div>
              </div>
            );
          })}
        </fieldset>
      ) : null}

      {step === "type" && category ? (
        <fieldset className="stack">
          <legend className="sr-only">{t("Kind of claim")}</legend>
          {([
            { type: "reimbursement", title: t("I have already paid"), hint: t("You send the bill with the claim. After it is checked, the money goes to your bank account.") },
            { type: "advance", title: t("I have not paid yet (advance)"), hint: t("The money is paid first. You must send the bill within 14 days.") },
            { type: "staged", title: t("Pay for a course in two parts"), hint: t("{pct}% is paid after approval and the rest after you send your completion certificate, which is due {days} days after the course ends. A sponsor decides every course claim.", { pct: terms.firstPartPct, days: terms.proofDays }) },
          ] as const).filter((o) => category.claimTypes.includes(o.type)).map((o) => (
            <div className="check" key={o.type}>
              <input id={`type-${o.type}`} type="radio" name="type" disabled={Boolean(category.blocked[o.type])} checked={claimType === o.type} onChange={() => setClaimType(o.type)} />
              <div><label htmlFor={`type-${o.type}`}><strong>{o.title}</strong></label><p className="hint">{o.hint}</p>
                {category.blocked[o.type] ? <p className="hint"><strong>{t("Not available now:")}</strong> {category.blocked[o.type]}</p> : null}</div>
            </div>
          ))}
        </fieldset>
      ) : null}

      {step === "details" ? (
        <div className="stack">
          {locked && category ? (
            <div className="card">
              <p><strong>{t("Category")}:</strong> {category.name} · <strong>{t("Kind of claim")}:</strong> {kindWords}</p>
              <p className="hint">{t("These are fixed once the draft is saved. To change them, start a new claim.")}</p>
            </div>
          ) : null}
          <TextAreaField label={t("What is this claim for?")} name="purpose" required maxLength={500} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          <TextField label={filledItems.length > 0 ? t("Amount (the total of your items)") : t("Amount (₹)")} name="amount" inputMode="decimal" autoComplete="off" required
            hint={category ? t("You can ask for up to {max} {period} in this category.", { max: category.maxText, period: category.period }) : undefined}
            value={filledItems.length > 0 ? String(itemsTotal) : amount} readOnly={filledItems.length > 0} onChange={(e) => setAmount(e.target.value)} />
          {isCourse ? <TextField label={t("Date the course ends")} name="courseEndDate" type="date" required hint={t("Your completion certificate is due {days} days after this date.", { days: terms.proofDays })} value={courseEndDate} onChange={(e) => setCourseEndDate(e.target.value)} /> : null}
          {category?.emergency ? (
            <fieldset className="stack">
              <legend><strong>{t("What kind of emergency is it?")}</strong> <span aria-hidden="true">*</span><span className="sr-only"> {t("(required)")}</span></legend>
              <p className="hint">{t("You can send your proof (a bill, a report or a letter) up to {days} days after you submit, from your claim page.", { days: terms.emergencyProofDays })}</p>
              {EMERGENCY_KINDS.map((k) => (
                <div className="check" key={k}>
                  <input id={`kind-${k}`} type="radio" name="emergencyKind" checked={emergencyKind === k} onChange={() => setEmergencyKind(k)} />
                  <div><label htmlFor={`kind-${k}`}>{t(EMERGENCY_KIND_WORDS[k])}</label></div>
                </div>
              ))}
            </fieldset>
          ) : null}
          {isReimbursement && !category?.emergency ? (
            <>
              <TextField label={t("Bill number")} name="billNumber" required maxLength={40} value={billNumber} onChange={(e) => setBillNumber(e.target.value)} />
              <TextField label={t("Who sold it (the seller)")} name="vendor" required maxLength={100} value={vendor} onChange={(e) => setVendor(e.target.value)} />
              <TextField label={t("Date on the bill")} name="billDate" type="date" required value={billDate} onChange={(e) => setBillDate(e.target.value)} />
            </>
          ) : null}
          {isCourse ? (
            <fieldset className="stack">
              <legend><strong>{t("The institute's payment dates (optional)")}</strong></legend>
              <p className="hint">{t("If the institute asks for the fee in parts, copy its dates and amounts here. The fund then pays its share of each part, from {days} days before each date; the last part after your certificate or reflection.", { days: terms.leadDays })}</p>
              {instalments.map((x, n) => (
                <div className="row" key={n}>
                  <TextField label={t("Date {n}", { n: n + 1 })} name={`due-${n}`} type="date" value={x.dueOn} onChange={(e) => setInstalments(instalments.map((y, i) => (i === n ? { ...y, dueOn: e.target.value } : y)))} />
                  <TextField label={t("Institute amount {n} (₹)", { n: n + 1 })} name={`due-amount-${n}`} inputMode="decimal" autoComplete="off" value={x.amount} onChange={(e) => setInstalments(instalments.map((y, i) => (i === n ? { ...y, amount: e.target.value } : y)))} />
                  <Button variant="secondary" onClick={() => setInstalments(instalments.filter((_, i) => i !== n))}>{t("Remove date {n}", { n: n + 1 })}</Button>
                </div>
              ))}
              {instalments.length < 12 ? <div><Button variant="secondary" onClick={() => setInstalments([...instalments, { dueOn: "", amount: "" }])}>{t("Add a date")}</Button></div> : null}
              {filledDates.length > 0 ? <p><strong>{t("Course fee in all")}: {rupeesText(datesTotal)}</strong></p> : null}
            </fieldset>
          ) : null}
          <fieldset className="stack">
            <legend><strong>{t("What it costs in all (optional)")}</strong></legend>
            <p className="hint">{t("If the full cost is more than you ask for, or other money helps (a scholarship, family, a loan), say so. You can ask for at most what is left after the other money.")}</p>
            <TextField label={t("Total cost (₹)")} name="totalCost" inputMode="decimal" autoComplete="off" readOnly={filledDates.length > 0} hint={filledDates.length > 0 ? t("The total of the institute's dates.") : undefined}
              value={filledDates.length > 0 ? String(datesTotal) : totalCost} onChange={(e) => setTotalCost(e.target.value)} />
            <TextField label={t("Money from elsewhere (₹)")} name="otherFunding" inputMode="decimal" autoComplete="off" value={otherFunding} onChange={(e) => setOtherFunding(e.target.value)} />
            <TextField label={t("Where it comes from")} name="otherFundingNote" maxLength={200} value={otherFundingNote} onChange={(e) => setOtherFundingNote(e.target.value)} />
            {totalRupees !== null && totalRupees > 0 ? <p>{t("Shortfall")}: <strong>{rupeesText(Math.max(0, totalRupees - (otherRupees ?? 0)))}</strong></p> : null}
          </fieldset>
          <fieldset className="stack">
            <legend><strong>{t("Items (optional)")}</strong></legend>
            <p className="hint">{t("List what you bought. The amount becomes the total.")}</p>
            {items.map((item, n) => (
              <div className="row" key={n}>
                <TextField label={t("Item {n}", { n: n + 1 })} name={`item-${n}`} maxLength={100} value={item.description} onChange={(e) => setItems(items.map((x, i) => (i === n ? { ...x, description: e.target.value } : x)))} />
                <TextField label={t("Price {n} (₹)", { n: n + 1 })} name={`price-${n}`} inputMode="decimal" autoComplete="off" value={item.price} onChange={(e) => setItems(items.map((x, i) => (i === n ? { ...x, price: e.target.value } : x)))} />
                <Button variant="secondary" onClick={() => setItems(items.filter((_, i) => i !== n))}>{t("Remove item {n}", { n: n + 1 })}</Button>
              </div>
            ))}
            <div><Button variant="secondary" onClick={() => setItems([...items, { description: "", price: "" }])}>{t("Add an item")}</Button></div>
            {filledItems.length > 0 ? <p><strong>{t("Total")}: {rupeesText(itemsTotal)}</strong></p> : null}
          </fieldset>
        </div>
      ) : null}

      {step === "documents" ? (
        <div className="stack">
          <p>{t("Send a clear photo or PDF. Use the camera on your phone if you like.")}</p>
          {slots.map(({ kind, required }) => {
            const mine = documents.filter((d) => d.kind === kind);
            const label = t(DOCUMENT_WORDS[kind]);
            return (
              <section key={kind} className="card" aria-labelledby={`docs-${kind}`}>
                <h3 id={`docs-${kind}`}>{t("Your {what}", { what: label.toLowerCase() })}{required ? null : ` (${t("optional")})`}</h3>
                {kind === "quotation" ? <p className="hint">{t("The seller's or institute's price before you pay, on their letterhead or as a printout.")}</p> : null}
                {mine.length > 0 ? (
                  <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
                    {mine.map((d, n) => <li key={d.documentId}>{label} {n + 1} · {t("version {v}", { v: d.version })} {d.checking ? <Badge tone="info">{t("Being checked")}</Badge> : <Badge tone="ok">{t("Added")}</Badge>}</li>)}
                  </ul>
                ) : null}
                <form method="post" onSubmit={(e) => upload(e, kind)} className="stack">
                  <FileField label={mine.length > 0 ? t("Send another {what} or page", { what: label.toLowerCase() }) : t("Photo or PDF of the {what}", { what: label.toLowerCase() })} name="file" required />
                  <div><Button type="submit" disabled={busy}>{busy ? t("Please wait...") : t("Upload")}</Button></div>
                </form>
              </section>
            );
          })}
        </div>
      ) : null}

      {step === "review" ? (
        <div className="stack">
          <dl className="stack">
            <div><dt className="muted">{t("Category")}</dt><dd>{category?.name}</dd></div>
            <div><dt className="muted">{t("Kind of claim")}</dt><dd>{kindWords}</dd></div>
            <div><dt className="muted">{t("Amount")}</dt><dd>{amountRupees !== null ? rupeesText(amountRupees) : "-"}</dd></div>
            <div><dt className="muted">{t("What it is for")}</dt><dd>{purpose || "-"}</dd></div>
            {totalRupees !== null && totalRupees > 0 ? <div><dt className="muted">{t("What it costs in all")}</dt><dd>{rupeesText(totalRupees)}{otherRupees ? ` - ${t("from elsewhere {amount}", { amount: rupeesText(otherRupees) })}${otherFundingNote ? ` (${otherFundingNote})` : ""}` : ""}</dd></div> : null}
            {filledDates.length > 0 ? <div><dt className="muted">{t("The institute's dates")}</dt><dd>{filledDates.map((x) => `${x.dueOn || "-"}: ${typedRupees(x.amount) !== null ? rupeesText(typedRupees(x.amount)!) : "-"}`).join(" · ")}</dd></div> : null}
            {category?.emergency && emergencyKind ? <div><dt className="muted">{t("Kind of emergency")}</dt><dd>{t(EMERGENCY_KIND_WORDS[emergencyKind])}</dd></div> : null}
            {isCourse ? <div><dt className="muted">{t("Course")}</dt><dd>{filledDates.length > 0
              ? t("Ends on {date}. If approved, the fund's share of each institute date is paid from {days} days before it; the last part after your completion certificate or learning reflection.", { date: courseEndDate || "-", days: terms.leadDays })
              : t("Ends on {date}. {pct}% is paid after approval, the rest after your completion certificate (due {days} days later).", { date: courseEndDate || "-", pct: terms.firstPartPct, days: terms.proofDays })}</dd></div> : null}
            {isReimbursement && !category?.emergency ? <div><dt className="muted">{t("Bill")}</dt><dd>{[billNumber, vendor, billDate].filter(Boolean).join(" · ") || "-"} · {t("{n} file(s)", { n: documents.length })}</dd></div> : null}
          </dl>
          {missing.map((kind) => <Alert key={kind} kind="warning" title={t("Your {what} is missing.", { what: t(DOCUMENT_WORDS[kind]).toLowerCase() })}><p>{t("Go back and add a photo or PDF of the {what}.", { what: t(DOCUMENT_WORDS[kind]).toLowerCase() })}</p></Alert>)}
          <section className="card" aria-labelledby="declaration-title">
            <h3 id="declaration-title">{t("Declaration")}</h3>
            {declaration.paragraphs.map((p) => <p key={p}>{p}</p>)}
            <CheckboxField label={t("I have read this declaration and I accept it.")} name="accept" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
          </section>
        </div>
      ) : null}

      <div className="row">
        {canGoBack ? <Button variant="secondary" onClick={() => { setError(null); setStep(steps[index - 1]!); }} disabled={busy}>{t("Back")}</Button> : null}
        {step === "review"
          ? <Button onClick={submit} disabled={busy || !accepted || missing.length > 0}>{busy ? t("Please wait...") : t("Submit the claim")}</Button>
          : <Button onClick={next} disabled={busy}>{busy ? t("Please wait...") : t("Next")}</Button>}
        {step === "details" || step === "documents" || step === "review" ? <Button variant="ghost" onClick={saveAndLeave} disabled={busy}>{t("Save the draft and leave")}</Button> : null}
      </div>
    </div>
  );
}
