import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { DEFAULTS, SETTINGS, SETTING_KEYS, SettingsError, approveRuleChange, currentRuleSet, proposeRuleChange, rejectRuleChange, ruleSetVersion, stampRuleVersion, validateChanges } from "../settings";
import { hasDb, testKeys, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe("settings catalogue", () => {
  it("holds the plan's defaults, money in whole paise", () => {
    expect(DEFAULTS).toMatchObject({
      two_approver_threshold_paise: 1_000_000, approver_daily_cap_paise: 5_000_000, refund_two_person_threshold_paise: 500_000,
      low_pool_alert_paise: 2_500_000, daily_payment_limit_paise: 10_000_000, manual_payments_per_day: 15, bill_grace_days: 14,
      unbilled_advances_per_student: 1, auto_approvals_per_month: 2, course_first_part_pct: 60, course_proof_due_days: 30,
      graduate_claim_window_years: 3, academic_year_start_month: 6, graduation_review_days_before: 30, post_check_sample_pct: 5, claim_documents_years: 8, statement_upload_frequency: "weekly",
    });
  });
  it("every default is itself a valid value", () => {
    const r = validateChanges(DEFAULTS as unknown as Record<string, unknown>);
    expect(r).toMatchObject({ ok: true });
    expect(SETTING_KEYS.length).toBeGreaterThan(30);
    for (const k of SETTING_KEYS) expect(SETTINGS[k].description.length).toBeGreaterThan(5);
  });
  it("refuses unknown settings, fractions, out-of-range numbers and bad choices", () => {
    const bad = (c: Record<string, unknown>) => (validateChanges(c) as { problems: string[] }).problems;
    expect(bad({ nonsense: 1 })).toEqual(["nonsense: unknown setting"]);
    expect(bad({ approver_daily_cap_paise: 1000.5 })[0]).toContain("whole number of paise");
    expect(bad({ approver_daily_cap_paise: "50000" })[0]).toContain("whole number");
    expect(bad({ bill_grace_days: 0 })[0]).toContain("between");
    expect(bad({ course_first_part_pct: 70 })[0]).toContain("between 40 and 60");
    expect(bad({ statement_upload_frequency: "monthly" })[0]).toContain("one of weekly, daily");
    expect(bad({})).toEqual(["no changes given"]);
  });
});

describe.skipIf(!hasDb)("versioned settings (#26)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const k = testKeys;
  const sponsors = async () => [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")] as const;
  /** A valid value for a whole-number setting that differs from the one in force, so reruns on the same database still change something. */
  const different = async (key: keyof typeof SETTINGS) => {
    const def = SETTINGS[key] as { min: number; max: number };
    const cur = (await currentRuleSet(db)).values[key] as number;
    return cur + 1 <= def.max ? cur + 1 : cur - 1;
  };

  it("starts from the plan's defaults", async () => {
    const r = await currentRuleSet(db);
    expect(r.version).toBeGreaterThanOrEqual(1);
    expect((await ruleSetVersion(db, 1))!.values).toEqual(DEFAULTS);
  });

  it("a change needs a second sponsor, then creates a new version", async () => {
    const [a, b] = await sponsors();
    const before = await currentRuleSet(db);
    const id = await proposeRuleChange(db, { proposedBy: a, changes: { bill_grace_days: await different("bill_grace_days") }, reason: "tighten the bill rule" }, new Date(), k);
    expect((await currentRuleSet(db)).version).toBe(before.version); // nothing yet
    await expect(approveRuleChange(db, { id, approvedBy: a }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    const { version } = await approveRuleChange(db, { id, approvedBy: b }, new Date(), k);
    expect(version).toBe(before.version + 1);
    const now = await currentRuleSet(db);
    expect(now.values.bill_grace_days).not.toBe(before.values.bill_grace_days);
    expect(now.values.approver_daily_cap_paise).toBe(before.values.approver_daily_cap_paise); // the rest is carried over
    const row = (await db.query("SELECT created_by, approved_by, reason FROM rule_sets WHERE version = $1", [version])).rows[0];
    expect(row).toEqual({ created_by: a, approved_by: b, reason: "tighten the bill rule" });
  });

  it("lowering a cap does not affect claims already in flight", async () => {
    const [a, b] = await sponsors();
    const claimVersion = await stampRuleVersion(db); // a claim stores this when it is submitted
    const capThen = (await ruleSetVersion(db, claimVersion))!.values.approver_daily_cap_paise;
    const lower = capThen - 100_000 >= SETTINGS.approver_daily_cap_paise.min ? capThen - 100_000 : capThen + 100_000;
    const id = await proposeRuleChange(db, { proposedBy: a, changes: { approver_daily_cap_paise: lower }, reason: "change the cap" }, new Date(), k);
    await approveRuleChange(db, { id, approvedBy: b }, new Date(), k);
    expect((await currentRuleSet(db)).values.approver_daily_cap_paise).toBe(lower); // new claims use the new cap
    expect((await ruleSetVersion(db, claimVersion))!.values.approver_daily_cap_paise).toBe(capThen); // the in-flight claim does not
    expect(await stampRuleVersion(db)).toBeGreaterThan(claimVersion);
  });

  it("versions are immutable", async () => {
    const v = (await currentRuleSet(db)).version;
    await expect(db.query("UPDATE rule_sets SET values = '{}' WHERE version = $1", [v])).rejects.toThrow(/immutable/);
    await expect(db.query("DELETE FROM rule_sets WHERE version = $1", [v])).rejects.toThrow(/immutable/);
    // TRUNCATE skips row triggers, so it is refused on its own. Tried inside a transaction that is rolled back, so nothing is lost even if it were allowed.
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await expect(client.query("TRUNCATE rule_sets")).rejects.toThrow(/immutable/);
    } finally { await client.query("ROLLBACK").catch(() => undefined); client.release(); }
  });

  it("two approved changes in a row both take effect", async () => {
    const [a, b] = await sponsors();
    const id1 = await proposeRuleChange(db, { proposedBy: a, changes: { auto_approvals_per_month: await different("auto_approvals_per_month") }, reason: "one" }, new Date(), k);
    const id2 = await proposeRuleChange(db, { proposedBy: a, changes: { appeal_window_days: await different("appeal_window_days") }, reason: "two" }, new Date(), k);
    const want = (await Promise.all([ (async () => (await db.query("SELECT payload FROM two_person_actions WHERE id = $1", [id1])).rows[0].payload.changes)(), (async () => (await db.query("SELECT payload FROM two_person_actions WHERE id = $1", [id2])).rows[0].payload.changes)() ])).reduce((x, y) => ({ ...x, ...y }), {});
    const v1 = await approveRuleChange(db, { id: id1, approvedBy: b }, new Date(), k);
    const v2 = await approveRuleChange(db, { id: id2, approvedBy: b }, new Date(), k);
    expect(v2.version).toBe(v1.version + 1);
    expect((await currentRuleSet(db)).values).toMatchObject(want);
  });

  it("concurrent approvals get consecutive versions with nothing lost", async () => {
    const [a, b] = await sponsors();
    const want = { draft_expiry_days: await different("draft_expiry_days"), info_requested_expiry_days: await different("info_requested_expiry_days"), waiting_for_funds_expiry_days: await different("waiting_for_funds_expiry_days") };
    const ids = await Promise.all(Object.entries(want).map(([key, value]) => proposeRuleChange(db, { proposedBy: a, changes: { [key]: value }, reason: key }, new Date(), k)));
    const versions = (await Promise.all(ids.map((id) => approveRuleChange(db, { id, approvedBy: b }, new Date(), k)))).map((v) => v.version).sort((x, y) => x - y);
    expect(versions[1]).toBe(versions[0]! + 1);
    expect(versions[2]).toBe(versions[0]! + 2);
    expect((await currentRuleSet(db)).values).toMatchObject(want);
  });

  it("refuses invalid, empty-reason and no-effect proposals, and only sponsors may propose", async () => {
    const [a] = await sponsors();
    const cur = await currentRuleSet(db);
    await expect(proposeRuleChange(db, { proposedBy: a, changes: { bill_grace_days: 999 }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await expect(proposeRuleChange(db, { proposedBy: a, changes: { bill_grace_days: 12 }, reason: "  " }, new Date(), k)).rejects.toMatchObject({ code: "reason_required" });
    await expect(proposeRuleChange(db, { proposedBy: a, changes: { bill_grace_days: cur.values.bill_grace_days }, reason: "same" }, new Date(), k)).rejects.toMatchObject({ code: "no_effect" });
    await expect(proposeRuleChange(db, { proposedBy: await makeStaff(db, "approver"), changes: { bill_grace_days: 12 }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    await expect(proposeRuleChange(db, { proposedBy: await makeStaff(db, "owner"), changes: { bill_grace_days: 12 }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
  });

  it("a rejected proposal changes nothing", async () => {
    const [a, b] = await sponsors();
    const before = await currentRuleSet(db);
    const id = await proposeRuleChange(db, { proposedBy: a, changes: { bill_extension_days: 9 }, reason: "no thanks" }, new Date(), k);
    await rejectRuleChange(db, { id, rejectedBy: b, reason: "not needed" }, new Date(), k);
    expect((await currentRuleSet(db)).version).toBe(before.version);
    await expect(approveRuleChange(db, { id, approvedBy: b }, new Date(), k)).rejects.toMatchObject({ code: "not_pending" });
  });

  it("a settings change is audited with what changed and the chain stays valid", async () => {
    const [a, b] = await sponsors();
    const cur = await currentRuleSet(db);
    const id = await proposeRuleChange(db, { proposedBy: a, changes: { unconfirmed_alert_days: await different("unconfirmed_alert_days") }, reason: "audit me" }, new Date(), k);
    const { version } = await approveRuleChange(db, { id, approvedBy: b }, new Date(), k);
    const ev = (await db.query("SELECT actor_person_id, reason FROM audit_events WHERE action = 'settings.changed' AND entity_id = $1", [String(version)])).rows[0];
    expect(ev.actor_person_id).toBe(b);
    expect(JSON.parse(ev.reason)).toMatchObject({ proposedBy: a, changes: { unconfirmed_alert_days: { from: cur.values.unconfirmed_alert_days } } });
    expect(await verifyChain(db)).toMatchObject({ ok: true });
    expect(SettingsError.name).toBe("SettingsError");
  });
});
