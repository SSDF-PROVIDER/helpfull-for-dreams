import { afterAll, describe, expect, it } from "vitest";
import { approveCategoryChange, listCategories } from "../categories";
import { STARTING_CATEGORIES, V1_1_CATEGORIES, proposeStartingCategories } from "../starting-categories";
import { categoryProblems } from "../categories";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("loading the starting categories on a new site", () => {
  const db = testPool();
  afterAll(() => db.end());
  const names = [...STARTING_CATEGORIES, ...V1_1_CATEGORIES].map((c) => c.name);

  it("the v1.1 categories are valid and named once", () => {
    for (const c of V1_1_CATEGORIES) expect(categoryProblems(c), c.name).toEqual([]);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
  });

  it("proposes each category once for a second sponsor, and running it again proposes nothing", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const first = await proposeStartingCategories(db, a, new Date(), k);
    expect([...first.proposed, ...first.skipped].sort()).toEqual([...names].sort());
    const again = await proposeStartingCategories(db, b, new Date(), k);
    expect(again).toEqual({ proposed: [], skipped: names });
    // Nothing is in force until a different sponsor approves it.
    const pending = await db.query<{ id: string; name: string }>(
      "SELECT id, payload->'data'->>'name' AS name FROM two_person_actions WHERE kind = 'category.change' AND status = 'pending' AND initiated_by = $1", [a]);
    if (pending.rows.length === 0) return; // an earlier run in this database already created them
    await expect(approveCategoryChange(db, { id: pending.rows[0]!.id, approvedBy: a }, new Date(), k)).rejects.toThrow();
    await approveCategoryChange(db, { id: pending.rows[0]!.id, approvedBy: b }, new Date(), k);
    expect((await listCategories(db)).map((c) => c.name)).toContain(pending.rows[0]!.name);
  });
  it("only a sponsor can propose them", async () => {
    await expect(proposeStartingCategories(db, await makeStaff(db, "approver"), new Date(), k)).rejects.toThrow();
  });
});
