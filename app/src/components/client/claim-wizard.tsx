"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { Alert, Badge, Button, CheckboxField, FileField, TextAreaField, TextField } from "@/components/ui";
import type { ClaimType } from "@/lib/domain";
import { lastDayBefore } from "@/lib/time";
import { useApi } from "./api";
import { errorText } from "./messages";
import { toast } from "./toast";

export interface WizardCategory { id: string; name: string; group: string; description: string; period: string; maxText: string; claimTypes: ClaimType[]; emergency: boolean }
export interface WizardDocument { documentId: string; kind: string; version: number; checking: boolean }
export interface WizardDraft {
  id: string; categoryId: string; claimType: ClaimType; amount: string; purpose: string; billNumber: string; vendor: string; billDate: string;
  items: { description: string; price: string }[]; documents: WizardDocument[]; expiresOn: string;
}
export interface WizardDeclaration { version: string; paragraphs: readonly string[] }

type Step = "category" | "type" | "details" | "documents" | "review";
const rupeesText = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/**
 * The claim form: category, kind of claim, details, documents, then the declaration and submit. The draft is saved as the
 * student goes (and can be left and continued), and nothing is sent to the fund until they accept the declaration.
 */
export function ClaimWizard({ categories, declaration, draft, startCategoryId }: { categories: WizardCategory[]; declaration: WizardDeclaration; draft?: WizardDraft; startCategoryId?: string }) {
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
  const [items, setItems] = useState(draft?.items ?? []);
  const [documents, setDocuments] = useState(draft?.documents ?? []);
  const [expiresOn, setExpiresOn] = useState(draft?.expiresOn ?? "");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; problems?: string[] } | null>(null);

  const category = categories.find((c) => c.id === categoryId);
  const isReimbursement = claimType === "reimbursement";
  // An existing draft keeps its category and kind; a new one chooses them first.
  const steps: Step[] = [...(draft ? [] : (["category", "type"] as Step[])), "details", ...(isReimbursement ? (["documents"] as Step[]) : []), "review"];
  // Coming from a category on the home page, the category is already chosen.
  const [step, setStep] = useState<Step>(!draft && startCategoryId && categories.some((c) => c.id === startCategoryId) ? "type" : steps[0]!);
  const index = steps.indexOf(step);
  useEffect(() => { heading.current?.focus(); }, [step]);

  const filledItems = items.filter((i) => i.description.trim() || i.price.trim());
  const itemsTotal = filledItems.reduce((sum, i) => sum + (Number(i.price) || 0), 0);
  const fail = (r: { data: { error?: string; message?: string; problems?: string[] } }) => setError({ text: errorText(r.data.error, r.data.message), problems: r.data.problems });

  /** Saves the draft (creating it the first time). Returns whether it worked. */
  async function save(): Promise<boolean> {
    setBusy(true); setError(null);
    const r = await call<{ id: string; expiresAt: string }>("/api/student/claims", { body: {
      claimId, categoryId, claimType, amount: filledItems.length > 0 ? undefined : amount.trim() === "" ? null : Number(amount),
      purpose, billNumber, vendor, billDate, items: filledItems.map((i) => ({ description: i.description, price: Number(i.price) })),
    } });
    setBusy(false);
    if (!r.ok) { fail(r); return false; }
    setClaimId(r.data.id);
    setExpiresOn(lastDayBefore(new Date(r.data.expiresAt)));
    return true;
  }

  async function next() {
    setError(null);
    if (step === "category" && !categoryId) return setError({ text: t("Choose what you are claiming for.") });
    if (step === "type" && !claimType) return setError({ text: t("Choose the kind of claim.") });
    if (step === "details" && !(await save())) return;
    setStep(steps[index + 1]!);
  }

  async function saveAndLeave() { if (await save()) { toast(t("Draft saved.")); router.push("/student"); } }

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (!(data.get("file") instanceof File) || (data.get("file") as File).size === 0) return setError({ text: t("Choose a photo or PDF first.") });
    data.set("kind", "bill");
    setBusy(true); setError(null);
    const res = await fetch(`/api/student/claims/${claimId}/documents`, { method: "POST", body: data });
    const body = (await res.json().catch(() => ({}))) as { documentId?: string; version?: number; checking?: boolean; error?: string; message?: string };
    setBusy(false);
    if (!res.ok) return setError({ text: errorText(body.error, body.message) });
    setDocuments((docs) => [...docs.filter((d) => d.documentId !== body.documentId), { documentId: body.documentId!, kind: "bill", version: body.version!, checking: Boolean(body.checking) }]);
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

  const needsBill = isReimbursement && !category?.emergency && !documents.some((d) => d.kind === "bill");
  const title: Record<Step, string> = { category: t("What are you claiming for?"), type: t("Which kind of claim?"), details: t("The details"), documents: t("Your bill"), review: t("Check and send") };

  return (
    <div className="stack">
      <p className="muted" aria-live="polite">{t("Step {n} of {total}", { n: index + 1, total: steps.length })}{expiresOn ? ` · ${t("Your draft is kept until {date}.", { date: expiresOn })}` : ""}</p>
      <h2 ref={heading} tabIndex={-1}>{title[step]}</h2>
      {error ? <Alert kind="error" title={error.text}>{error.problems?.length ? <ul>{error.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}</Alert> : null}

      {step === "category" ? (
        <fieldset className="stack">
          <legend className="sr-only">{t("Category")}</legend>
          {categories.map((c) => (
            <div className="check" key={c.id}>
              <input id={`cat-${c.id}`} type="radio" name="category" checked={categoryId === c.id} onChange={() => { setCategoryId(c.id); setClaimType(""); }} />
              <div><label htmlFor={`cat-${c.id}`}><strong>{c.name}</strong> <span className="muted">({c.group})</span></label>
                {c.description ? <p className="hint">{c.description}</p> : null}
                <p className="hint">{t("Up to {max} {period}.", { max: c.maxText, period: c.period })}{c.emergency ? ` ${t("For emergencies.")}` : ""}</p></div>
            </div>
          ))}
        </fieldset>
      ) : null}

      {step === "type" && category ? (
        <fieldset className="stack">
          <legend className="sr-only">{t("Kind of claim")}</legend>
          <div className="check">
            <input id="type-reimbursement" type="radio" name="type" checked={claimType === "reimbursement"} onChange={() => setClaimType("reimbursement")} />
            <div><label htmlFor="type-reimbursement"><strong>{t("I have already paid")}</strong></label><p className="hint">{t("You send the bill with the claim. After it is checked, the money goes to your bank account.")}</p></div>
          </div>
          {category.claimTypes.includes("advance") ? (
            <div className="check">
              <input id="type-advance" type="radio" name="type" checked={claimType === "advance"} onChange={() => setClaimType("advance")} />
              <div><label htmlFor="type-advance"><strong>{t("I have not paid yet (advance)")}</strong></label><p className="hint">{t("The money is paid first. You must send the bill within 14 days.")}</p></div>
            </div>
          ) : null}
          {category.claimTypes.includes("staged") ? (
            <div className="check">
              <input id="type-staged" type="radio" name="type" disabled />
              <div><label htmlFor="type-staged"><strong>{t("Pay for a course in two parts")}</strong></label><p className="hint">{t("This is not open yet. You can claim the course fee back after paying it, as \"I have already paid\".")}</p></div>
            </div>
          ) : null}
        </fieldset>
      ) : null}

      {step === "details" ? (
        <div className="stack">
          <TextAreaField label={t("What is this claim for?")} name="purpose" required maxLength={500} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          <TextField label={filledItems.length > 0 ? t("Amount (the total of your items)") : t("Amount (₹)")} name="amount" type="number" step="0.01" min="0" inputMode="decimal" required
            hint={category ? t("You can ask for up to {max} {period} in this category.", { max: category.maxText, period: category.period }) : undefined}
            value={filledItems.length > 0 ? String(itemsTotal) : amount} readOnly={filledItems.length > 0} onChange={(e) => setAmount(e.target.value)} />
          {isReimbursement ? (
            <>
              <TextField label={t("Bill number")} name="billNumber" required maxLength={40} value={billNumber} onChange={(e) => setBillNumber(e.target.value)} />
              <TextField label={t("Who sold it (the seller)")} name="vendor" required maxLength={100} value={vendor} onChange={(e) => setVendor(e.target.value)} />
              <TextField label={t("Date on the bill")} name="billDate" type="date" required value={billDate} onChange={(e) => setBillDate(e.target.value)} />
            </>
          ) : null}
          <fieldset className="stack">
            <legend><strong>{t("Items (optional)")}</strong></legend>
            <p className="hint">{t("List what you bought. The amount becomes the total.")}</p>
            {items.map((item, n) => (
              <div className="row" key={n}>
                <TextField label={t("Item {n}", { n: n + 1 })} name={`item-${n}`} maxLength={100} value={item.description} onChange={(e) => setItems(items.map((x, i) => (i === n ? { ...x, description: e.target.value } : x)))} />
                <TextField label={t("Price {n} (₹)", { n: n + 1 })} name={`price-${n}`} type="number" step="0.01" min="0" inputMode="decimal" value={item.price} onChange={(e) => setItems(items.map((x, i) => (i === n ? { ...x, price: e.target.value } : x)))} />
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
          <p>{t("Send a clear photo or PDF of the bill. Use the camera on your phone if you like.")}</p>
          {documents.length > 0 ? (
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {documents.map((d, n) => <li key={d.documentId}>{t("Bill {n}", { n: n + 1 })} · {t("version {v}", { v: d.version })} {d.checking ? <Badge tone="info">{t("Being checked")}</Badge> : <Badge tone="ok">{t("Added")}</Badge>}</li>)}
            </ul>
          ) : null}
          <form onSubmit={upload} className="stack">
            <FileField label={documents.length > 0 ? t("Send another bill or page") : t("Photo or PDF of the bill")} name="file" required />
            <div><Button type="submit" disabled={busy}>{busy ? t("Please wait...") : t("Upload")}</Button></div>
          </form>
        </div>
      ) : null}

      {step === "review" ? (
        <div className="stack">
          <dl className="stack">
            <div><dt className="muted">{t("Category")}</dt><dd>{category?.name}</dd></div>
            <div><dt className="muted">{t("Kind of claim")}</dt><dd>{isReimbursement ? t("I have already paid") : t("Advance")}</dd></div>
            <div><dt className="muted">{t("Amount")}</dt><dd>{filledItems.length > 0 ? rupeesText(itemsTotal) : amount ? rupeesText(Number(amount)) : "-"}</dd></div>
            <div><dt className="muted">{t("What it is for")}</dt><dd>{purpose || "-"}</dd></div>
            {isReimbursement ? <div><dt className="muted">{t("Bill")}</dt><dd>{[billNumber, vendor, billDate].filter(Boolean).join(" · ") || "-"} · {t("{n} file(s)", { n: documents.length })}</dd></div> : null}
          </dl>
          {needsBill ? <Alert kind="warning" title={t("Your bill is missing.")}><p>{t("Go back and add a photo or PDF of the bill.")}</p></Alert> : null}
          <section className="card" aria-labelledby="declaration-title">
            <h3 id="declaration-title">{t("Declaration")}</h3>
            {declaration.paragraphs.map((p) => <p key={p}>{p}</p>)}
            <CheckboxField label={t("I have read this declaration and I accept it.")} name="accept" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
          </section>
        </div>
      ) : null}

      <div className="row">
        {index > 0 ? <Button variant="secondary" onClick={() => { setError(null); setStep(steps[index - 1]!); }} disabled={busy}>{t("Back")}</Button> : null}
        {step === "review"
          ? <Button onClick={submit} disabled={busy || !accepted || needsBill}>{busy ? t("Please wait...") : t("Submit the claim")}</Button>
          : <Button onClick={next} disabled={busy}>{busy ? t("Please wait...") : t("Next")}</Button>}
        {step === "details" || step === "documents" || step === "review" ? <Button variant="ghost" onClick={saveAndLeave} disabled={busy}>{t("Save the draft and leave")}</Button> : null}
      </div>
    </div>
  );
}
