import Link from "next/link";
import { t, tr } from "@/i18n";
import { Alert, Card, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ProofImage } from "@/components/client/admin-tools";
import { cardWarningText } from "@/components/client/messages";
import { fallbackQueue, joinedWithCard } from "@/lib/fallback";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "ID cards" };

const PROOF: Record<string, string> = { id_card: tr("College ID card"), marksheet: tr("Marksheet"), fee_receipt: tr("Fee receipt"), bonafide: tr("Bonafide certificate") };

export default async function FallbackQueue() {
  const p = await requireStaff({ roles: ["admin"] });
  const [items, joined] = await Promise.all([fallbackQueue(getPool()), joinedWithCard(getPool())]);
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("ID cards")} subtitle={t("Students join with a photo of their ID card, without waiting for you. Look at a card here if something seems wrong; you can suspend a student from their page.")} />
      <div className="stack">
        {items.length > 0 ? <h2>{t("Earlier applications waiting for you")}</h2> : null}
          {items.map((i) => (
            <Card key={i.id} as="article" title={`${i.entered.name ?? "?"} (${i.entered.studentId ?? "?"})`}>
              <div className="grid">
                <div>
                  <h3>{t("What they typed")}</h3>
                  <p>{t("Name")}: {i.entered.name}<br />{t("Student ID")}: <span className="mono">{i.entered.studentId}</span><br />{t("Passing year")}: {i.entered.passingYear}<br />{t("Sent")}: {fmtDate(i.submittedAt)} ({t("try {n}", { n: i.attemptNo })})</p>
                  {i.rollList.onList
                    ? <Alert kind="warning" title={t("This ID is on the roll list")}><p>{t("The list says: {name}, passing year {year}.", { name: i.rollList.name ?? "?", year: i.rollList.passingYear ?? "?" })}</p></Alert>
                    : <Alert kind="info" title={t("This ID is not on the roll list")} />}
                </div>
                <div><h3>{t(PROOF[i.proofType] ?? i.proofType)}</h3>
                  {i.scanStatus === "pending"
                    ? <Alert kind="info" title={t("The file is being checked for viruses")}><p>{t("It can be opened, and the sign-up approved, once the check passes. This usually takes a few minutes. You can still reject it.")}</p></Alert>
                    : <ProofImage id={i.id} />}
                </div>
              </div>
              <div className="row" style={{ marginTop: "1rem" }}>
                {i.scanStatus === "clean" ? <ActionButton endpoint={`/api/admin/fallback/${i.id}/decision`} body={{ decision: "approve" }} label={t("Approve: they can sign in")} confirm={t("Approve this sign-up?")} successText={t("Approved.")} /> : null}
                <ActionButton endpoint={`/api/admin/fallback/${i.id}/decision`} body={{ decision: "reject" }} label={t("Reject")} variant="secondary" askReason reasonLabel={t("What should the student fix?")} successText={t("Rejected. They can fix it and send again.")} />
              </div>
            </Card>
          ))}
        <h2>{t("Joined recently")}</h2>
        {joined.length === 0 ? <EmptyState title={t("No ID cards to show.")}>{t("A card is kept for at least 90 days after the student joins.")}</EmptyState> : joined.map((j) => (
          <Card key={j.id} as="article" title={`${j.name ?? "?"} (${j.studentId ?? "?"})`}>
            <p>{t("Passing year")}: {j.passingYear}<br />{t("Joined")}: {fmtDate(j.joinedAt)}</p>
            {j.warnings.length > 0 ? <Alert kind="warning" title={t("This card needs a closer look")}><ul>{j.warnings.map((w) => <li key={w}>{cardWarningText(w)}</li>)}</ul></Alert> : null}
            {j.scanStatus === "pending" ? <Alert kind="info" title={t("The file is being checked for viruses")} /> : <ProofImage id={j.id} />}
            {j.studentId ? <p style={{ marginTop: "1rem" }}><Link href={`/staff/admin/students?studentId=${encodeURIComponent(j.studentId)}`}>{t("Open the student's page")}</Link></p> : null}
          </Card>
        ))}
      </div>
    </AppShell>
  );
}
