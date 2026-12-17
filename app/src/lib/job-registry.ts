import { checkBackups } from "./backups";
import { closeFinishedBankChanges } from "./bank";
import { runBillClocks } from "./bills";
import { runClaimTimers } from "./claims";
import { runProofClocks } from "./course-proof";
import { alertIfPoolLow, processFundsQueue, sendSponsorDigest } from "./funds";
import { retryReturnedPayments } from "./payment-returns";
import { alertUnconfirmedPayments } from "./payments";
import { applyDueContactChanges, applyDueRecoveries } from "./contact";
import { getDelivery } from "./delivery";
import type { Delivery } from "./delivery";
import { rescanPending } from "./documents";
import { noteOverdueProofs } from "./emergency";
import { summarizeRescans } from "./virus-scan";
import { purgeExpiredProofs, rescanPendingProofs } from "./fallback";
import { parseEnv } from "./env";
import { dailyAt, every, monthlyOn, weeklyOn } from "./jobs";
import type { JobDef } from "./jobs";
import { sendLifecycleNotices, sweepLifecycle } from "./lifecycle";
import { dispatchQueued } from "./notifications";
import { pauseInactiveApprovers } from "./approvers";
import { ERROR_EVENTS_KEEP_DAYS, alertUnmatchedLines, runMonitoring } from "./monitoring";
import { runAssignment, sendDailySummaries } from "./assignment";
import { runPostChecks } from "./post-checks";
import { runErasures } from "./privacy";
import { runRetention } from "./retention";
import { runRecoveryClocks } from "./recovery";
import { runRecurringClaims } from "./recurring";
import { sendMonthlyImpactReport, sendWeeklyApproverReport } from "./reports";
import { DAY_MS } from "./time";
import { expireStaleActions } from "./two-person";

/**
 * Every scheduled job the app runs. Each does "everything due as of now", so a second run changes nothing.
 * Feature issues add their own jobs here (bill reminders, expiries, the June rollover, the bank statement alert).
 * Times are India time.
 */
export function buildJobs(deps: { delivery?: Delivery } = {}): JobDef[] {
  const delivery = () => deps.delivery ?? getDelivery();
  return [
    { name: "notifications-dispatch", schedule: every(1), catchUp: "once", run: async ({ pool, now }) => ({ ...(await dispatchQueued(pool, now, { delivery: delivery() })) }) },
    { name: "contact-changes-due", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ applied: await applyDueContactChanges(pool, now, { delivery: delivery() }) }) },
    { name: "bank-changes-close", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ closed: await closeFinishedBankChanges(pool, now) }) },
    { name: "recoveries-due", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ applied: await applyDueRecoveries(pool, now, { delivery: delivery() }) }) },
    // Graduation at the June rollover, the end of the claim window, and the yearly notices.
    { name: "student-lifecycle", schedule: dailyAt("04:00"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await sweepLifecycle(pool, now)), ...(await sendLifecycleNotices(pool, now)) }) },
    // Approvers (#46): no activity for 14 days and an empty queue pauses an approver; the sponsors are told.
    { name: "approvers-inactive", schedule: dailyAt("06:00"), catchUp: "once", run: async ({ pool, now }) => ({ paused: (await pauseInactiveApprovers(pool, now)).paused.length }) },
    // Assignment (#48): round-robin to approvers, reminders near the response time, reassignment past it.
    { name: "claim-assignment", schedule: every(5), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runAssignment(pool, now)) }) },
    // Post-checks (#55): taken back from an approver no longer active, and offered again to the approvers.
    { name: "post-checks", schedule: every(60), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runPostChecks(pool, now)) }) },
    // Erasure requests (#82) carried out once claims are closed and the keeping period has passed.
    // Retention (#82): personal data past its keeping period (bank details, old files, statement descriptions) is removed.
    { name: "retention", schedule: dailyAt("02:30"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runRetention(pool, now)) }) },
    { name: "privacy-erasures", schedule: dailyAt("03:00"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runErasures(pool, now)) }) },
    { name: "approver-daily-summary", schedule: dailyAt("08:00"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await sendDailySummaries(pool, now)) }) },
    // An emergency claim whose time to send proof ran out with nothing received: noted once, and the sponsors told.
    { name: "emergency-proof-overdue", schedule: every(60), catchUp: "once", run: async ({ pool, now }) => ({ ...(await noteOverdueProofs(pool, now)) }) },
    // Claim clocks: drafts and information requests expire, unanswered part approvals are cancelled, claims waiting for funds expire.
    { name: "claim-timers", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runClaimTimers(pool, now)) }) },
    // Advance bills (#71): reminders on day 7 and 12, the clock paused while reminders fail, BILL OVERDUE after day 14.
    { name: "bill-clocks", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runBillClocks(pool, now)) }) },
    // Money never accounted for (#73): day 30 the approver is asked to message the student, day 45 the sponsors are alerted.
    { name: "recovery-clocks", schedule: every(60), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runRecoveryClocks(pool, now)) }) },
    // Course completion proof (#74): reminders 7 days before and on the last day, then PROOF OVERDUE.
    { name: "proof-clocks", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runProofClocks(pool, now)) }) },
    // Recurring monthly claims (#75): stops repeats that must stop, reminds students to confirm the month.
    { name: "recurring-claims", schedule: dailyAt("08:30"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runRecurringClaims(pool, now)) }) },
    // Waiting-for-funds queue (also served right after a donation is confirmed), and the daily low-pool alert.
    { name: "funds-queue", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ ...(await processFundsQueue(pool, now)) }) },
    { name: "unconfirmed-payments-alert", schedule: dailyAt("09:30"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await alertUnconfirmedPayments(pool, now)) }) },
    // A claim whose payment came back is ready to pay again once the student's new bank details are verified.
    { name: "returned-payments-retry", schedule: every(10), catchUp: "once", run: async ({ pool, now }) => ({ ...(await retryReturnedPayments(pool, now)) }) },
    // Monitoring (#80): error rate, failing jobs and disk for owners; unmatched statement lines for sponsors.
    { name: "monitoring", schedule: every(15), catchUp: "once", run: async ({ pool, now }) => ({ ...(await runMonitoring(pool, now)) }) },
    // Backups (#81): the owners hear of a late full backup, changes stuck on the server, or a missed restore test.
    { name: "backup-check", schedule: every(15), catchUp: "once", run: async ({ pool, now }) => ({ ...(await checkBackups(pool, now, { expected: parseEnv().APP_ENV === "production" })) }) },
    { name: "unmatched-lines-alert", schedule: dailyAt("09:40"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await alertUnmatchedLines(pool, now)) }) },
    // The sponsors' morning digest: claims ready to pay and waiting for funds, and what waits for their confirmation (plan section 10).
    { name: "sponsor-daily-digest", schedule: dailyAt("08:15"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await sendSponsorDigest(pool, now)) }) },
    // Reports (#77): the weekly approver report on Monday morning, last month's impact report on the 1st.
    { name: "approver-report-weekly", schedule: weeklyOn(1, "08:00"), catchUp: "once", run: async ({ pool, now, slot }) => ({ ...(await sendWeeklyApproverReport(pool, now, slot)) }) },
    { name: "impact-report-monthly", schedule: monthlyOn(1, "08:00"), catchUp: "once", run: async ({ pool, now, slot }) => ({ ...(await sendMonthlyImpactReport(pool, now, slot)) }) },
    { name: "low-pool-alert", schedule: dailyAt("09:00"), catchUp: "once", run: async ({ pool, now }) => ({ ...(await alertIfPoolLow(pool, now)) }) },
    // Files accepted while the virus scanner was down are scanned again; nobody can open them until that passes.
    { name: "documents-rescan", schedule: every(5), catchUp: "once", run: async ({ pool, now }) => {
      // Each scan runs even if the other fails; the job then fails so it is noticed.
      return summarizeRescans(await Promise.allSettled([rescanPending(pool, {}, now), rescanPendingProofs(pool, {}, now)]));
    } },
    { name: "proof-images-purge", schedule: dailyAt("03:00"), catchUp: "once", run: async ({ pool, now }) => ({ deleted: await purgeExpiredProofs(pool, now) }) },
    { name: "two-person-expire", schedule: dailyAt("03:10"), catchUp: "once", run: async ({ pool, now }) => ({ expired: await expireStaleActions(pool, now) }) },
    {
      name: "housekeeping", schedule: dailyAt("03:20"), catchUp: "once",
      // Old rate-limit counters, finished one-time codes, ended sessions and test messages are removed.
      run: async ({ pool, now }) => {
        const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
        const del = async (sql: string, p: unknown[]) => (await pool.query(sql, p)).rowCount ?? 0;
        return {
          rateEvents: await del("DELETE FROM rate_events WHERE at < $1", [ago(2)]),
          authAttempts: await del("DELETE FROM auth_attempts WHERE at < $1", [ago(7)]),
          otpCodes: await del("DELETE FROM otp_codes WHERE created_at < $1", [ago(30)]),
          sessions: await del("DELETE FROM sessions WHERE COALESCE(revoked_at, last_seen_at) < $1", [ago(30)]),
          signups: await del("DELETE FROM student_signups WHERE expires_at < $1", [ago(30)]),
          fakeOutbox: await del("DELETE FROM fake_outbox WHERE created_at < $1", [ago(7)]),
          jobRuns: await del("DELETE FROM job_runs WHERE started_at < $1", [ago(180)]),
          errorEvents: await del("DELETE FROM error_events WHERE occurred_at < $1", [ago(ERROR_EVENTS_KEEP_DAYS)]),
        };
      },
    },
  ];
}
