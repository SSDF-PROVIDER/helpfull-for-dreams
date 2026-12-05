import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { CATEGORY_LIMITS as L, ORDER_PROBLEM, approveCategoryChange, categoryHistory, currentVersion, getCategoryVersion, listCategories, proposeCategoryChange, rejectCategoryChange, versionForNewClaim } from "../categories";
import type { CategoryData } from "../categories";
import { rupees } from "../money";
import { approvePending, listPendingApprovals } from "../staff-admin";
import { TwoPersonError } from "../two-person";
import { hasDb, k, testPool } from "./helpers";
import { expectTruncateRefused } from "./truncate-helper";
import { makeStaff } from "./students-helper";

/** A category that cannot clash with one left by an earlier run (the test database keeps its rows). */
const fresh = (over: Partial<CategoryData> = {}): CategoryData => ({
  name: `Books ${randomUUID().slice(0, 8)}`, group: "Education", description: "Textbooks", supportPeriod: "per_year",
  minPaise: rupees(500), typicalPaise: rupees(1500), maxPaise: rupees(3000), claimTypes: ["reimbursement"], health: false, emergency: false, ...over,
});

describe.skipIf(!hasDb)("categories (#34)", () => {
  const db = testPool();
  afterAll(() => db.end());

  const sponsors = async () => [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")] as const;
  async function created(data = fresh()) {
    const [a, b] = await sponsors();
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", data, reason: "from the cost survey" }, new Date(), k);
    const r = await approveCategoryChange(db, { id, approvedBy: b }, new Date(), k);
    return { a, b, data, ...r };
  }
  /** Sponsor `a` asks, sponsor `b` approves. */
  const change = async (a: string, b: string, p: Omit<Parameters<typeof proposeCategoryChange>[1], "proposedBy">) =>
    approveCategoryChange(db, { id: await proposeCategoryChange(db, { ...p, proposedBy: a }, new Date(), k), approvedBy: b }, new Date(), k);

  it("a new category exists only after a DIFFERENT sponsor approves, as version 1", async () => {
    const [a, b] = await sponsors();
    const data = fresh();
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", data, reason: "survey" }, new Date(), k);
    expect((await listCategories(db, { includeRetired: true })).some((c) => c.name === data.name)).toBe(false);
    await expect(approveCategoryChange(db, { id, approvedBy: a }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    const r = await approveCategoryChange(db, { id, approvedBy: b }, new Date(), k);
    expect(r.version).toBe(1);
    const v = await currentVersion(db, r.categoryId);
    expect(v).toMatchObject({ ...data, version: 1, retired: false, reason: "survey" });
    expect(v!.id).toBe(r.versionId);
  });

  it("only sponsors can ask, and only sponsors can approve", async () => {
    const [owner, admin, approver, student] = [await makeStaff(db, "owner"), await makeStaff(db, "admin"), await makeStaff(db, "approver"), await makeStaff(db)];
    for (const who of [owner, admin, approver, student]) {
      await expect(proposeCategoryChange(db, { proposedBy: who, op: "create", data: fresh(), reason: "x" }, new Date(), k)).rejects.toBeInstanceOf(TwoPersonError);
    }
    const [a] = await sponsors();
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", data: fresh(), reason: "x" }, new Date(), k);
    for (const who of [owner, admin, approver]) await expect(approveCategoryChange(db, { id, approvedBy: who }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_approve" });
  });

  it("a reason is required, and bad values are refused with the list of problems", async () => {
    const [a] = await sponsors();
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "create", data: fresh(), reason: "  " }, new Date(), k)).rejects.toMatchObject({ code: "reason_required" });
    const e = await proposeCategoryChange(db, { proposedBy: a, op: "create", data: fresh({ minPaise: rupees(9000) }), reason: "x" }, new Date(), k).catch((x) => x);
    expect(e).toMatchObject({ code: "invalid", status: 400 });
    expect(e.problems).toContain(ORDER_PROBLEM);
  });

  it("an edit saves a NEW version; the old version is exactly as it was (claims keep their version)", async () => {
    const { a, b, categoryId, versionId, data } = await created();
    const r = await change(a, b, { op: "edit", categoryId, data: { maxPaise: rupees(5000), claimTypes: ["reimbursement", "advance"] }, reason: "prices rose" });
    expect(r.version).toBe(2);
    expect(r.versionId).not.toBe(versionId);
    const old = await getCategoryVersion(db, versionId);
    expect(old).toMatchObject({ version: 1, maxPaise: data.maxPaise, claimTypes: ["reimbursement"] });
    expect(await currentVersion(db, categoryId)).toMatchObject({ version: 2, maxPaise: rupees(5000), claimTypes: ["reimbursement", "advance"], name: data.name, reason: "prices rose" });
    expect((await categoryHistory(db, categoryId)).map((v) => v.version)).toEqual([2, 1]);
  });

  it("an edit that only adds or removes spaces around text changes nothing and is refused", async () => {
    const { a, categoryId, data } = await created(fresh({ description: "Textbooks" }));
    for (const spaces of [{ name: `${data.name} ` }, { name: `  ${data.name}` }, { group: ` ${data.group}  ` }, { description: "Textbooks   " }]) {
      await expect(proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: spaces, reason: "tidy" }, new Date(), k), JSON.stringify(spaces)).rejects.toMatchObject({ code: "no_effect" });
    }
    // a real change next to a spaced one still counts, and is saved trimmed
    const { b } = await sponsors().then(([x, y]) => ({ a: x, b: y }));
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { name: ` ${data.name} `, description: "Textbooks and notes " }, reason: "more words" }, new Date(), k);
    await approveCategoryChange(db, { id, approvedBy: b }, new Date(), k);
    expect(await currentVersion(db, categoryId)).toMatchObject({ name: data.name, description: "Textbooks and notes", version: 2 });
  });
  it("an edit that changes nothing is refused", async () => {
    const { a, categoryId, data } = await created();
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { name: data.name, claimTypes: ["reimbursement"] }, reason: "same" }, new Date(), k)).rejects.toMatchObject({ code: "no_effect" });
  });

  it("an edit is checked against the WHOLE category, not just the changed field", async () => {
    const { a, categoryId } = await created();
    const e = await proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { minPaise: rupees(9999) }, reason: "typo" }, new Date(), k).catch((x) => x);
    expect(e.code).toBe("invalid"); // Min above the Typical that is already saved
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { emergency: true, claimTypes: ["reimbursement", "staged"] }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
  });

  it("retiring stops new claims but keeps old versions; reopening allows them again", async () => {
    const { a, b, categoryId, versionId } = await created(fresh({ claimTypes: ["reimbursement", "advance"] }));
    expect((await versionForNewClaim(db, categoryId, "advance")).id).toBe(versionId);
    const r = await change(a, b, { op: "retire", categoryId, reason: "no longer funded" });
    expect(r.version).toBe(2);
    await expect(versionForNewClaim(db, categoryId)).rejects.toMatchObject({ code: "retired" });
    expect((await getCategoryVersion(db, versionId))!.retired).toBe(false); // the version an old claim holds is untouched
    expect((await listCategories(db)).some((c) => c.categoryId === categoryId)).toBe(false);
    expect((await listCategories(db, { includeRetired: true })).some((c) => c.categoryId === categoryId)).toBe(true);
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "retire", categoryId, reason: "again" }, new Date(), k)).rejects.toMatchObject({ code: "already_retired" });
    await change(a, b, { op: "restore", categoryId, reason: "funded again" });
    expect((await versionForNewClaim(db, categoryId)).version).toBe(3);
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "restore", categoryId, reason: "again" }, new Date(), k)).rejects.toMatchObject({ code: "not_retired" });
  });

  it("a new claim must use a type the category allows, in a category that exists", async () => {
    const { categoryId } = await created();
    expect((await versionForNewClaim(db, categoryId, "reimbursement")).categoryId).toBe(categoryId);
    await expect(versionForNewClaim(db, categoryId, "advance")).rejects.toMatchObject({ code: "type_not_allowed" });
    await expect(versionForNewClaim(db, categoryId, "staged")).rejects.toMatchObject({ code: "type_not_allowed" });
    await expect(versionForNewClaim(db, randomUUID())).rejects.toMatchObject({ code: "unknown_category", status: 404 });
  });

  it("a name is used once, ignoring capitals, even by a retired category", async () => {
    const { a, b, data, categoryId } = await created();
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "create", data: fresh({ name: data.name.toUpperCase() }), reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "name_taken", status: 409 });
    await change(a, b, { op: "retire", categoryId, reason: "x" });
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "create", data: fresh({ name: data.name }), reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "name_taken" });
    const other = await created();
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId: other.categoryId, data: { name: data.name }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "name_taken" });
  });

  it("two requests for the same new name cannot both succeed, even approved at the same moment", async () => {
    const [a, b] = await sponsors();
    const data = fresh();
    const ids = [await proposeCategoryChange(db, { proposedBy: a, op: "create", data, reason: "one" }, new Date(), k), await proposeCategoryChange(db, { proposedBy: a, op: "create", data, reason: "two" }, new Date(), k)];
    const results = await Promise.allSettled(ids.map((id) => approveCategoryChange(db, { id, approvedBy: b }, new Date(), k)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "name_taken" } });
    expect((await listCategories(db, { includeRetired: true })).filter((c) => c.name === data.name)).toHaveLength(1);
  });

  it("two approved edits in a row both take effect (each builds on what is in force)", async () => {
    const { a, b, categoryId } = await created();
    const [i1, i2] = [
      await proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { description: "first" }, reason: "1" }, new Date(), k),
      await proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { health: true }, reason: "2" }, new Date(), k),
    ];
    await approveCategoryChange(db, { id: i1, approvedBy: b }, new Date(), k);
    await approveCategoryChange(db, { id: i2, approvedBy: b }, new Date(), k);
    expect(await currentVersion(db, categoryId)).toMatchObject({ version: 3, description: "first", health: true });
  });

  it("the approver sees every change as old to new, not just which fields changed", async () => {
    const { a, b, categoryId, data } = await created(fresh({ description: "Textbooks" }));
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { name: `${data.name} 2`, typicalPaise: 200_050, claimTypes: ["reimbursement", "advance"], health: true, description: "" }, reason: "x" }, new Date(), k);
    const detail = (await listPendingApprovals(db, b, new Date(), k)).find((i) => i.id === id)!.detail;
    expect(detail).toContain(`name: "${data.name}" to "${data.name} 2"`);
    expect(detail).toContain("Typical: ₹1,500 to ₹2,000.50");
    expect(detail).toContain("health flag: no to yes");
    expect(detail).toContain('what it covers: "Textbooks" to (empty)');
    expect(detail).toContain("claim types: reimbursement to reimbursement, advance");
    expect(detail).not.toContain("Min:"); // only what changes is listed
  });

  it("an edit on a retired category is refused with a clear reason; it must be reopened first", async () => {
    const { a, b, categoryId } = await created();
    await change(a, b, { op: "retire", categoryId, reason: "x" });
    await expect(proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { maxPaise: rupees(9000) }, reason: "x" }, new Date(), k)).rejects.toMatchObject({ code: "reopen_first" });
    await change(a, b, { op: "restore", categoryId, reason: "x" });
    await expect(change(a, b, { op: "edit", categoryId, data: { maxPaise: rupees(9000) }, reason: "x" })).resolves.toMatchObject({ version: 4 });
  });

  it("a rejected request changes nothing", async () => {
    const [a, b] = await sponsors();
    const data = fresh();
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", data, reason: "x" }, new Date(), k);
    await rejectCategoryChange(db, { id, rejectedBy: b, reason: "no" }, new Date(), k);
    await expect(approveCategoryChange(db, { id, approvedBy: b }, new Date(), k)).rejects.toMatchObject({ code: "not_pending" });
    expect((await listCategories(db, { includeRetired: true })).some((c) => c.name === data.name)).toBe(false);
  });

  it("the waiting list describes it in plain words and the shared approval entry point carries it out", async () => {
    const [a, b] = await sponsors();
    const data = fresh({ name: `Hostel ${randomUUID().slice(0, 8)}`, minPaise: rupees(3000), typicalPaise: rupees(5000), maxPaise: rupees(6000), supportPeriod: "monthly" });
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", data, reason: "survey" }, new Date(), k);
    expect((await listPendingApprovals(db, a, new Date(), k)).some((i) => i.id === id)).toBe(false); // never offered your own request
    const item = (await listPendingApprovals(db, b, new Date(), k)).find((i) => i.id === id)!;
    expect(item.description).toBe("Add, change, retire or restore a category");
    expect(item.detail).toContain(data.name);
    expect(item.detail).toContain("₹3,000");
    expect(item.detail).toContain("₹6,000");
    expect(await approvePending(db, { id, approvedBy: b }, {}, new Date(), k)).toMatchObject({ kind: "category.change" });
    expect((await listCategories(db)).some((c) => c.name === data.name)).toBe(true);
  });

  it("every change is in the audit log with who asked, who approved and what changed", async () => {
    const { a, b, categoryId, data } = await created();
    await change(a, b, { op: "edit", categoryId, data: { maxPaise: rupees(4000) }, reason: "x" });
    const { rows } = await db.query<{ action: string; actor_person_id: string; reason: string }>("SELECT action, actor_person_id, reason FROM audit_events WHERE entity_type = 'category' AND entity_id = $1 ORDER BY seq", [categoryId]);
    expect(rows.map((r) => r.action)).toEqual(["category.created", "category.edited"]);
    expect(rows.every((r) => r.actor_person_id === b)).toBe(true);
    const edited = JSON.parse(rows[1]!.reason);
    expect(edited).toMatchObject({ name: data.name, version: 2, proposedBy: a, changes: { maxPaise: { from: data.maxPaise, to: rupees(4000) } } });
  });

  describe("the database itself refuses what the code should never send", () => {
    const insert = (over: Record<string, unknown>) => {
      const row = { name: `Direct ${randomUUID().slice(0, 8)}`, group_name: "Group", description: "", support_period: "per_year", min_paise: 100, typical_paise: 200, max_paise: 300, claim_types: ["reimbursement"], health: false, emergency: false, ...over };
      // Always rolled back: these rows exist only to see whether the database takes them, so nothing is left behind to clash on the next run.
      return async () => {
        const client = await db.connect();
        try {
          await client.query("BEGIN");
          const c = (await client.query<{ id: string }>("INSERT INTO categories DEFAULT VALUES RETURNING id")).rows[0]!.id;
          await client.query(
            "INSERT INTO category_versions (category_id, version, name, group_name, description, support_period, min_paise, typical_paise, max_paise, claim_types, health, emergency) VALUES ($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
            [c, row.name, row.group_name, row.description, row.support_period, row.min_paise, row.typical_paise, row.max_paise, row.claim_types, row.health, row.emergency],
          );
        } finally { await client.query("ROLLBACK").catch(() => undefined); client.release(); }
      };
    };
    it("accepts a good row (so the refusals below are about the one thing changed)", async () => { await insert({})(); });
    it.each([
      ["amounts out of order", { min_paise: 500 }],
      ["Min below ₹1", { min_paise: 50, typical_paise: 50, max_paise: 60 }],
      ["Max above the ceiling", { max_paise: 100_000_001 }],
      ["no reimbursement", { claim_types: ["advance"] }],
      ["an unknown claim type", { claim_types: ["reimbursement", "cash"] }],
      ["an unknown period", { support_period: "weekly" }],
      ["an emergency paid in stages", { emergency: true, claim_types: ["reimbursement", "staged"] }],
      ["a one-letter name", { name: "x" }],
    ])("refuses %s", async (_label, over) => { await expect(insert(over)()).rejects.toThrow(); });

    // The limits the code checks must be the limits the database enforces: both are tried at the edge, using the code's numbers.
    it.each([
      ["a name of the longest allowed length", { name: "n".repeat(L.nameMax) }, true],
      ["a name one too long", { name: "n".repeat(L.nameMax + 1) }, false],
      ["a name of the shortest allowed length", { name: "n".repeat(L.nameMin) }, true],
      ["a name one too short", { name: "n".repeat(L.nameMin - 1) }, false],
      ["a group of the longest allowed length", { group_name: "g".repeat(L.groupMax) }, true],
      ["a group one too long", { group_name: "g".repeat(L.groupMax + 1) }, false],
      ["a group one too short", { group_name: "g".repeat(L.groupMin - 1) }, false],
      ["a description of the longest allowed length", { description: "d".repeat(L.descriptionMax) }, true],
      ["a description one too long", { description: "d".repeat(L.descriptionMax + 1) }, false],
      ["Min at the floor", { min_paise: L.minPaiseFloor, typical_paise: L.minPaiseFloor, max_paise: L.minPaiseFloor }, true],
      ["Min one paise below the floor", { min_paise: L.minPaiseFloor - 1, typical_paise: L.minPaiseFloor, max_paise: L.minPaiseFloor }, false],
      ["Max at the ceiling", { max_paise: L.maxPaiseCeiling }, true],
      ["Max one paise above the ceiling", { max_paise: L.maxPaiseCeiling + 1 }, false],
    ])("limits match the code: %s", async (_label, over, allowed) => {
      const attempt = insert({ name: "Name", ...over })();
      if (allowed) await attempt; else await expect(attempt).rejects.toThrow();
    });

    it("the whole history cannot be wiped in one statement either (TRUNCATE), tried inside a transaction that is rolled back", async () => {
      for (const table of ["category_versions", "categories"]) await expectTruncateRefused(db, table);
      expect((await listCategories(db, { includeRetired: true })).length).toBeGreaterThan(0);
    });

    describe("a name belongs to one category, enforced by the database itself (not only by the app's own check)", () => {
      const newCategory = async () => (await db.query<{ id: string }>("INSERT INTO categories DEFAULT VALUES RETURNING id")).rows[0]!.id;
      const addVersion = (categoryId: string, version: number, name: string) => db.query(
        "INSERT INTO category_versions (category_id, version, name, group_name, support_period, min_paise, typical_paise, max_paise, claim_types) VALUES ($1,$2,$3,'Group','per_year',100,200,300,ARRAY['reimbursement'])", [categoryId, version, name]);
      const unique = () => `Unique ${randomUUID().slice(0, 8)}`;

      it("a second category cannot take a name already in use, whatever the capitals or spaces", async () => {
        const name = unique();
        await addVersion(await newCategory(), 1, name);
        for (const clash of [name, name.toUpperCase(), name.toLowerCase(), `  ${name}  `]) {
          await expect(addVersion(await newCategory(), 1, clash), clash).rejects.toThrow(/category_names_name_key_key/);
        }
      });
      it("new versions of the same category may keep their name, and a retired category keeps it reserved", async () => {
        const name = unique(), id = await newCategory();
        await addVersion(id, 1, name);
        await addVersion(id, 2, name);
        await db.query("INSERT INTO category_versions (category_id, version, name, group_name, support_period, min_paise, typical_paise, max_paise, claim_types, retired) VALUES ($1,3,$2,'Group','per_year',100,200,300,ARRAY['reimbursement'],true)", [id, name]);
        await expect(addVersion(await newCategory(), 1, name)).rejects.toThrow(/category_names_name_key_key/);
      });
      it("renaming a category to a name in use is refused, and frees its old name for others", async () => {
        const [first, second] = [unique(), unique()], [a, b] = [await newCategory(), await newCategory()];
        await addVersion(a, 1, first);
        await addVersion(b, 1, second);
        await expect(addVersion(b, 2, first.toUpperCase())).rejects.toThrow(/category_names_name_key_key/);
        await addVersion(b, 2, unique()); // renamed: its old name is free
        await addVersion(await newCategory(), 1, second);
      });
      it("the reservation list cannot be edited around: no deleting from it, no emptying it", async () => {
        const id = await newCategory();
        await addVersion(id, 1, unique());
        await expect(db.query("DELETE FROM category_names WHERE category_id = $1", [id])).rejects.toThrow(/maintained automatically/);
        const client = await db.connect();
        try {
          await client.query("BEGIN");
          await expect(client.query("TRUNCATE category_names")).rejects.toThrow(/maintained automatically/);
        } finally { await client.query("ROLLBACK").catch(() => undefined); client.release(); }
      });
      it("every category that exists has exactly one reserved name, equal to its current name", async () => {
        const { rows } = await db.query<{ n: number }>(`
          SELECT count(*)::int AS n FROM (SELECT DISTINCT ON (category_id) category_id, name FROM category_versions ORDER BY category_id, version DESC) cur
          LEFT JOIN category_names cn ON cn.category_id = cur.category_id AND cn.name_key = lower(btrim(cur.name)) WHERE cn.category_id IS NULL`);
        expect(rows[0]!.n).toBe(0);
      });
    });

    it("versions can never be changed or deleted", async () => {
      const { versionId } = await created();
      await expect(db.query("UPDATE category_versions SET max_paise = 1 WHERE id = $1", [versionId])).rejects.toThrow(/immutable/);
      await expect(db.query("DELETE FROM category_versions WHERE id = $1", [versionId])).rejects.toThrow(/immutable/);
    });
  });
});
