import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, Stat, fmtDate } from "@/components/ui";
import { ApiForm } from "@/components/client/api-form";
import { ClaimLink, MoneyFrame } from "@/components/money";
import { getPool } from "@/lib/db";
import { listDonations } from "@/lib/donations";
import { fundsQueue, checkPool } from "@/lib/funds";
import { poolSummary, verifyLedger } from "@/lib/ledger";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { listReturned } from "@/lib/payment-returns";
import { currentPause, dailyLimit } from "@/lib/payment-safety";
import { listPayments, readyToPay } from "@/lib/payments";
import { listUnaccounted } from "@/lib/recovery";
import { listPendingApprovals } from "@/lib/staff-admin";
import { soleHolder } from "@/lib/two-person";
import { statementOverview } from "@/lib/statements";
import { bankChecks } from "@/lib/bank";
import { laterSupportToDecide, laterSupportTotals } from "@/lib/later-support";
import { openSupportRequests } from "@/lib/wellbeing";
import { STATUS_LABELS } from "@/lib/claim-status";
import { openIncidents } from "@/lib/incidents";
import { EXCEPTION_REASONS, exceptionalDecisions } from "@/lib/exceptions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Money" };

/** Where a sponsor (and the owner) starts: the pool, what is waiting, and the safety switches. */
export default async function MoneyOverview() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const db = getPool();
  const [pool, ledger, check, queue, pause, today, ready, payments, donations, unaccounted, returned, checks, waiting, statement] = await Promise.all([
    poolSummary(db), verifyLedger(db), checkPool(db), fundsQueue(db), currentPause(db), dailyLimit(db), readyToPay(db, p.personId),
    listPayments(db, p.personId, { status: "unconfirmed", limit: 500 }), listDonations(db, p.personId, { status: "unconfirmed", limit: 500 }), listUnaccounted(db),
    listReturned(db), bankChecks(db), listPendingApprovals(db, p.personId), statementOverview(db),
  ]);
  const alone = await soleHolder(db, p.personId, ["sponsor"]);
  // Requirements v1.1: possible later support (not set aside, so not in the pool figures) and, for owners, well-being requests.
  const [laterTotals, laterToDecide] = [await laterSupportTotals(db), await laterSupportToDecide(db)];
  const wellbeing = p.roles.includes("owner") ? await openSupportRequests(db) : null;
  const incidents = p.roles.includes("owner") ? await openIncidents(db) : null;
  // FR-14: decisions past the usual rules, with the decider's rationale, for the sponsors to see.
  const exceptions = await exceptionalDecisions(db, { limit: 10 });
  const payable = ready.filter((r) => r.hold === null).length;
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money" title={t("Money")} subtitle={t("The pool, what is waiting to be paid, and anything that needs you today.")}>
      {alone ? (
        <Alert kind="info" title={t("One-owner mode is on")}>
          <p>{t("You are the only sponsor, so you can give the second step yourself: confirm your own payments and donations, and approve your own requests under Waiting for you. Each one is recorded as done alone.")}</p>
          <p>{t("It turns off by itself when a second sponsor finishes setting up. Uploading the bank statement still confirms payments and donations for you.")}</p>
        </Alert>
      ) : null}
      {pause ? (
        <Alert kind="error" title={t("All payments are paused")}>
          <p>{t("Paused on {when}. Reason: {reason}", { when: fmtDate(pause.pausedAt), reason: pause.reason })}</p>
          <p>{alone ? t("To resume, ask here, then approve it yourself under Waiting for you.") : t("Resuming needs two sponsors: you ask here, and a different sponsor approves it under Waiting for you.")}</p>
        </Alert>
      ) : null}
      {!ledger.ok ? <Alert kind="error" title={t("The ledger does not add up")}><ul>{ledger.problems.map((x) => <li key={x}>{x}</li>)}</ul></Alert> : null}
      {check.low ? <Alert kind="warning" title={t("The pool is low")}><p>{t("{available} is free, below the {threshold} alert level. Claims wait in order until money is added.", { available: formatRupees(check.availablePaise), threshold: formatRupees(check.thresholdPaise) })}</p></Alert> : null}
      {statement.reconciliation && !statement.reconciliation.ok ? <Alert kind="warning" title={t("The bank statement does not match the ledger")}><p>{t("Difference: {amount}. See Bank statements.", { amount: formatRupees(statement.reconciliation.differencePaise) })}</p></Alert> : null}

      <div className="grid">
        <Stat value={formatRupees(pool.availablePaise)} label={t("in the pool, free to pay claims")} />
        <Stat value={formatRupees(pool.reservedPaise)} label={t("set aside for approved claims")} />
        <Stat value={payable} label={t("claims ready to pay now")} href="/staff/sponsor/money/pay" />
        <Stat value={queue.length} label={t("claims waiting for funds")} />
        <Stat value={waiting.length} label={t("requests waiting for you")} href="/staff/approvals" />
        <Stat value={payments.filter((x) => x.canConfirm).length} label={t("payments for you to confirm")} href="/staff/sponsor/money/payments" />
        <Stat value={donations.filter((x) => x.canConfirm).length} label={t("donations for you to confirm")} href="/staff/sponsor/money/donations" />
        <Stat value={checks.length} label={t("bank details to check")} href="/staff/sponsor/money/bank-checks" />
        <Stat value={returned.length} label={t("payments the bank sent back")} href="/staff/sponsor/money/payments" />
        <Stat value={unaccounted.length} label={t("claims with money not accounted for")} href="/staff/sponsor/money/recovery" />
        <Stat value={`${formatRupees(today.usedPaise)} / ${formatRupees(today.limitPaise)}`} label={t("paid today, against the daily limit")} />
        {wellbeing !== null ? <Stat value={wellbeing} label={t("students asking for someone to talk to")} href="/staff/owner/wellbeing" /> : null}
        {incidents !== null ? <Stat value={incidents} label={t("incidents reported, not yet looked at")} href="/staff/owner/incidents" /> : null}
        <Stat value={statement.latest ? t("{n} days old", { n: statement.latest.daysOld }) : t("none yet")} label={t("latest bank statement")} href="/staff/sponsor/money/statements" />
      </div>

      <div className="cols-2">
        <Card title={t("Not in the pool yet")}>
          <ul>
            <li>{t("Possible later support, not promised and not set aside")}: <strong>{formatRupees(laterTotals.proposedPaise)}</strong></li>
            <li>{t("Later support approved, not yet claimed (set aside when its claim is approved)")}: <strong>{formatRupees(laterTotals.approvedUnclaimedPaise)}</strong></li>
            <li>{t("Donations recorded, not confirmed")}: <strong>{formatRupees(pool.donationsUnconfirmedPaise)}</strong></li>
            <li>{t("Payments made, not confirmed")}: <strong>{formatRupees(pool.paymentsUnconfirmedPaise)}</strong></li>
            <li>{t("The fund's bank account should hold")}: <strong>{formatRupees(pool.expectedBankPaise)}</strong></li>
          </ul>
        </Card>
        <Card title={pause ? t("Resume payments") : t("Emergency stop")}>
          {pause ? (
            <ApiForm endpoint="/api/money/pause/resume" submitLabel={t("Ask to resume payments")} success={t("Asked. A different sponsor approves it under Waiting for you. If you are the only sponsor, approve it yourself there.")} fields={[
              { name: "reason", label: t("Why it is safe to resume"), type: "textarea", required: true, maxLength: 500 },
            ]} />
          ) : (
            <>
              <p className="muted">{t("Any one sponsor can stop every payment at once, for example if something looks wrong. Resuming needs two sponsors.")}</p>
              <ApiForm endpoint="/api/money/pause" submitLabel={t("Pause all payments")} variant="danger" confirm={t("Stop every payment now?")} success={t("All payments are paused.")} fields={[
                { name: "reason", label: t("Why"), type: "textarea", required: true, maxLength: 500 },
              ]} />
            </>
          )}
        </Card>
      </div>

      <DataTable caption={t("Waiting for funds, in the order they will be paid")} rowKey={(r) => r.claimId} rows={queue} empty={t("No claim is waiting for funds.")} columns={[
        { header: t("Order"), cell: (r) => r.position },
        { header: t("Claim"), cell: (r) => <><ClaimLink id={r.claimId} refText={r.ref} /> {r.emergency ? <Badge tone="danger">{t("Emergency")}</Badge> : null}</> },
        { header: t("Amount"), cell: (r) => formatRupees(r.amountPaise) },
        { header: t("Waiting since"), cell: (r) => fmtDate(r.waitingSince) },
      ]} />
      {laterToDecide.length > 0 ? (
        <DataTable caption={t("Possible later support to decide")} rowKey={(l) => l.id} rows={laterToDecide} columns={[
          { header: t("Claim"), cell: (l) => <a href={`/staff/trace/claims/${l.claimId}`}>{l.claimRef}</a> },
          { header: t("Up to"), cell: (l) => formatRupees(l.amountPaise) },
          { header: t("Depends on"), cell: (l) => l.condition },
          { header: t("Noted on"), cell: (l) => fmtDate(l.proposedAt) },
        ]} />
      ) : null}
      {exceptions.length > 0 ? (
        <DataTable caption={t("Recent exceptional decisions")} rowKey={(x) => `${x.claimId}${x.decidedAt.toISOString()}`} rows={exceptions} columns={[
          { header: t("Claim"), cell: (x) => <a href={`/staff/trace/claims/${x.claimId}`}>{x.ref}</a> },
          { header: t("Decision"), cell: (x) => `${t(STATUS_LABELS[x.toStatus as keyof typeof STATUS_LABELS] ?? x.toStatus)}${x.amountPaise !== null ? ` ${formatRupees(x.amountPaise)}` : ""}` },
          { header: t("Why exceptional"), cell: (x) => x.reasons.map((r) => t(EXCEPTION_REASONS[r])).join("; ") },
          { header: t("Rationale"), cell: (x) => x.rationale },
          { header: t("When"), cell: (x) => fmtDate(x.decidedAt) },
        ]} />
      ) : null}
    </MoneyFrame>
  );
}
