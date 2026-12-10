import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { issueOtp } from "../otp";
import { createPerson } from "../personal-data";
import { RETRY, dispatchQueued, latestConsent, listInbox, markRead, notify, notifyRole, recordConsent, unreadCount, NotificationError } from "../notifications";
import { withTransaction } from "../tx";
import { hasDb, k, testPool, z } from "./helpers";
import { Capture, makeStaff, makeStudent, mins } from "./students-helper";

const PAY = { amount: "4,000", claim: "SSDF-2026-000123", utr: "4321098765" };

describe.skipIf(!hasDb)("notifications (#28)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Every test student queues messages that nothing sends here, so a database used for many runs ends up with tens of thousands,
  // and a dispatch (oldest first, a batch at a time) would never reach this file's own. They were never going to be sent: set them aside.
  beforeAll(async () => { await db.query("UPDATE notification_deliveries SET status = 'skipped', error = 'left by an earlier test run' WHERE status = 'queued'"); });
  const dispatch = (now: Date, d: Capture) => dispatchQueued(db, now, { delivery: d }, k, 5000);
  // Other files leave thousands of messages queued (alerts to every sponsor they made). They are sent once, before this file's
  // own dates (2041 on), so each dispatch below sees only this file's messages.
  beforeAll(async () => {
    const before = z("2041-01-01T05:00:00Z");
    for (let i = 0; i < 100; i++) {
      const r = await dispatchQueued(db, before, { delivery: new Capture() }, k, 5000);
      if (r.sent + r.failed + r.skipped + r.deferred + r.retried < 5000) break;
    }
  });
  const deliveries = async (id: string) => (await db.query<{ channel: string; channel_order: number; status: string; attempts: number; scheduled_for: Date }>("SELECT channel, channel_order, status, attempts, scheduled_for FROM notification_deliveries WHERE notification_id = $1 ORDER BY channel_order", [id])).rows;

  it("creates the in-app message at once and queues email then SMS, in that order", async () => {
    const s = await makeStudent(db);
    const t = z("2041-01-10T05:00:00Z");
    const id = (await notify(db, { personId: s.personId, template: "payment.sent", vars: PAY }, t))!;
    expect((await listInbox(db, s.personId))[0]).toMatchObject({ title: "Payment sent", body: "Rs 4,000 was sent for claim SSDF-2026-000123. Bank reference 4321098765.", read: false });
    expect((await deliveries(id)).map((d) => [d.channel, d.channel_order])).toEqual([["email", 2], ["sms", 3]]);

    const d = new Capture();
    await dispatch(t, d);
    expect(d.to("email", s.email)).toHaveLength(1);
    expect(d.to("sms", s.mobile)).toHaveLength(0); // email goes first
    await dispatch(mins(t, 1), d);
    expect(d.to("sms", s.mobile)).toHaveLength(1);
    expect(d.to("sms", s.mobile)[0]!.body).toBe("SSDF: Rs 4,000 sent for claim SSDF-2026-000123. Bank ref 4321098765. Reply on the app if not received in 3 days.");
    expect(d.to("email", s.email)[0]!.subject).toBe("Payment sent for claim SSDF-2026-000123");
    expect((await deliveries(id)).map((x) => x.status)).toEqual(["sent", "sent"]);
  });

  it("SMS is used only for the allowed categories: an info message goes in-app and by email only", async () => {
    const s = await makeStudent(db);
    const id = (await notify(db, { personId: s.personId, template: "account.activated" }, z("2041-01-11T05:00:00Z")))!;
    expect((await deliveries(id)).map((d) => d.channel)).toEqual(["email"]);
  });

  it("no money notification is sent before its transaction commits, and none if it rolls back", async () => {
    const s = await makeStudent(db);
    const t = z("2041-02-01T05:00:00Z");
    const d = new Capture();

    // rolled back: nothing exists
    await expect(withTransaction(db, async (c) => { await notify(c, { personId: s.personId, template: "payment.sent", vars: PAY }, t); throw new Error("payment failed"); })).rejects.toThrow("payment failed");
    await dispatch(mins(t, 5), d);
    expect(d.to("email", s.email)).toHaveLength(0);
    expect((await listInbox(db, s.personId)).filter((i) => i.template === "payment.sent")).toHaveLength(0);

    // not yet committed: the dispatcher cannot see it
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await notify(c, { personId: s.personId, template: "payment.sent", vars: PAY }, t);
      await dispatch(mins(t, 5), d);
      expect(d.to("email", s.email)).toHaveLength(0);
      await c.query("COMMIT");
    } finally { c.release(); }
    await dispatch(mins(t, 6), d);
    expect(d.to("email", s.email)).toHaveLength(1); // only after the commit
  });

  it("reminders wait out quiet hours (9 PM to 8 AM India time); money and codes do not", async () => {
    const s = await makeStudent(db);
    const night = z("2041-03-04T16:30:00Z"); // 22:00 India
    const rem = (await notify(db, { personId: s.personId, template: "bill.reminder", vars: { claim: "SSDF-2026-000007" } }, night))!;
    const pay = (await notify(db, { personId: s.personId, template: "payment.sent", vars: PAY }, night))!;
    const d = new Capture();
    await dispatch(night, d);
    expect(d.to("email", s.email).map((m) => m.subject)).toEqual(["Payment sent for claim SSDF-2026-000123"]); // the payment email only
    expect((await deliveries(rem))[0]).toMatchObject({ status: "queued" });
    expect((await deliveries(rem))[0]!.scheduled_for.toISOString()).toBe("2041-03-05T02:30:00.000Z"); // 08:00 India next day
    expect((await deliveries(pay))[0]!.status).toBe("sent");

    await dispatch(z("2041-03-05T02:29:00Z"), d); // 07:59
    expect(d.to("email", s.email)).toHaveLength(1);
    await dispatch(z("2041-03-05T02:30:00Z"), d); // 08:00
    expect(d.to("email", s.email).map((m) => m.subject)).toContain("Bill reminder for claim SSDF-2026-000007");
  });

  it("the boundaries are exact: 20:59 sends, 21:00 holds", async () => {
    const s = await makeStudent(db);
    const d = new Capture();
    const mk = (iso: string) => notify(db, { personId: s.personId, template: "bill.reminder", vars: { claim: iso } }, z(iso));
    const a = (await mk("2041-04-01T15:29:00Z"))!; // 20:59 India
    await dispatch(z("2041-04-01T15:29:00Z"), d);
    expect((await deliveries(a))[0]!.status).toBe("sent");
    const b = (await mk("2041-04-02T15:30:00Z"))!; // 21:00 India
    await dispatch(z("2041-04-02T15:30:00Z"), d);
    expect((await deliveries(b))[0]!.status).toBe("queued");
  });

  it("someone with no email or mobile on file is skipped, not retried forever", async () => {
    const p = await createPerson(db, k);
    const id = (await notify(db, { personId: p, template: "payment.sent", vars: PAY }, z("2041-05-01T05:00:00Z")))!;
    await dispatch(z("2041-05-01T05:01:00Z"), new Capture()); // email first
    await dispatch(z("2041-05-01T05:02:00Z"), new Capture()); // then SMS
    expect((await deliveries(id)).map((d) => d.status)).toEqual(["skipped", "skipped"]);
  });

  it("a failing provider is retried with a growing delay, then marked failed after 5 attempts", async () => {
    const s = await makeStudent(db);
    const d = new Capture();
    d.failEmail = true;
    let t = z("2041-06-01T05:00:00Z");
    const id = (await notify(db, { personId: s.personId, template: "account.activated" }, t))!;
    const waits: number[] = [];
    for (let attempt = 1; attempt <= RETRY.maxAttempts; attempt++) {
      await dispatch(t, d);
      const row = (await deliveries(id))[0]!;
      expect(row.attempts).toBe(attempt);
      if (attempt < RETRY.maxAttempts) { waits.push((row.scheduled_for.getTime() - t.getTime()) / 60_000); t = row.scheduled_for; }
    }
    expect(waits).toEqual([5, 10, 20, 40]);
    expect((await deliveries(id))[0]).toMatchObject({ status: "failed", attempts: 5 });
    expect(await listInbox(db, s.personId)).toHaveLength(1); // the in-app message is still there
  });

  it("a delivery that recovers is sent", async () => {
    const s = await makeStudent(db);
    const d = new Capture();
    d.failEmail = true;
    const t = z("2041-07-01T05:00:00Z");
    const id = (await notify(db, { personId: s.personId, template: "account.activated" }, t))!;
    await dispatch(t, d);
    d.failEmail = false;
    await dispatch(mins(t, 5), d);
    expect((await deliveries(id))[0]).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("two dispatchers at once send each message once", async () => {
    const s = await makeStudent(db);
    const t = z("2041-08-01T05:00:00Z");
    for (let i = 0; i < 5; i++) await notify(db, { personId: s.personId, template: "account.activated" }, t);
    const d = new Capture();
    await Promise.all([dispatch(t, d), dispatch(t, d), dispatch(t, d), dispatch(t, d)]);
    expect(d.to("email", s.email)).toHaveLength(5);
  });

  it("refuses unknown templates and missing values, and a dedupe key stops repeats", async () => {
    const s = await makeStudent(db);
    await expect(notify(db, { personId: s.personId, template: "nope" as never })).rejects.toBeInstanceOf(NotificationError);
    await expect(notify(db, { personId: s.personId, template: "payment.sent", vars: { amount: "1" } })).rejects.toThrow(/needs: claim, utr/);
    const first = await notify(db, { personId: s.personId, template: "account.activated", dedupeKey: "welcome" });
    const again = await notify(db, { personId: s.personId, template: "account.activated", dedupeKey: "welcome" });
    expect(first).not.toBeNull();
    expect(again).toBeNull();
    expect((await listInbox(db, s.personId)).filter((i) => i.template === "account.activated")).toHaveLength(1);
  });

  it("production sends no SMS at all, only email and in-app (decisions register 8c)", async () => {
    const s = await makeStudent(db);
    vi.stubEnv("SMS_PROVIDER", "real");
    try {
      // A payment notice has SMS text, but no SMS is queued: only the email.
      const id = await notify(db, { personId: s.personId, template: "payment.sent", vars: { amount: "100", claim: "SSDF-2026-000001", utr: "123456789012" } });
      expect((await db.query("SELECT channel FROM notification_deliveries WHERE notification_id = $1", [id])).rows).toEqual([{ channel: "email" }]);
      // A one-time code goes by email only, even when the person has a mobile.
      const d = new Capture();
      const r = await withTransaction(db, (c) => issueOtp(c, { delivery: d }, k, s.personId, "reset", s.mobile, s.email, new Date()));
      expect(r.sent).toEqual(["email"]);
      expect(d.messages.map((m) => m.channel)).toEqual(["email"]);
    } finally { vi.unstubAllEnvs(); }
  });

  it("notifies everyone who holds a role", async () => {
    const sponsors = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor"), await makeStaff(db, "owner", "sponsor")];
    const n = await notifyRole(db, "sponsor", { template: "pool.low", vars: { available: "1,000", threshold: "50,000", waiting: "2" } });
    expect(n).toBeGreaterThanOrEqual(3);
    for (const p of sponsors) expect((await listInbox(db, p)).map((i) => i.template)).toEqual(["pool.low"]);
  });

  it("the in-app inbox: unread count, mark read, and only the recipient can mark it", async () => {
    const s = await makeStudent(db);
    const other = await makeStudent(db);
    const a = (await notify(db, { personId: s.personId, template: "account.activated" }))!;
    await notify(db, { personId: s.personId, template: "bill.reminder", vars: { claim: "SSDF-2026-000009" } });
    expect(await unreadCount(db, s.personId)).toBe(2);
    expect(await markRead(db, other.personId, a)).toBe(false); // not theirs
    expect(await markRead(db, s.personId, a)).toBe(true);
    expect(await unreadCount(db, s.personId)).toBe(1);
    expect((await listInbox(db, s.personId, { unreadOnly: true })).map((i) => i.title)).toEqual(["Bill reminder"]);
  });

  it("the delivery log holds no address, number or student detail", async () => {
    const s = await makeStudent(db);
    const t = z("2041-09-01T05:00:00Z");
    const id = (await notify(db, { personId: s.personId, template: "payment.sent", vars: PAY }, t))!;
    await dispatch(t, new Capture());
    await dispatch(mins(t, 1), new Capture());
    const log = await db.query("SELECT row_to_json(d)::text AS t FROM notification_deliveries d WHERE notification_id = $1", [id]);
    const note = await db.query("SELECT row_to_json(n)::text AS t FROM notifications n WHERE id = $1", [id]);
    const all = JSON.stringify([...log.rows, ...note.rows]);
    for (const secret of [s.mobile, s.email, s.id]) expect(all).not.toContain(secret);
  });

  it("records what a person agreed to, with the version of the wording", async () => {
    const s = await makeStudent(db);
    expect(await latestConsent(db, s.personId, "claim_declaration")).toBeNull();
    await recordConsent(db, { personId: s.personId, kind: "claim_declaration", version: "v1", ip: "10.0.0.1" }, z("2041-10-01T05:00:00Z"));
    await recordConsent(db, { personId: s.personId, kind: "claim_declaration", version: "v2" }, z("2041-11-01T05:00:00Z"));
    expect(await latestConsent(db, s.personId, "claim_declaration")).toMatchObject({ version: "v2" });
    expect(await latestConsent(db, s.personId, "privacy_notice")).toBeNull();
  });
});
