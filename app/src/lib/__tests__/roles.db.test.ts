import { afterAll, describe, expect, it } from "vitest";
import { createPerson } from "../personal-data";
import { assignRole, rolesOf } from "../users";
import { hasDb, testKeys, testPool } from "./helpers";

describe.skipIf(!hasDb)("roles (#18)", () => {
  const db = testPool();
  afterAll(() => db.end());

  it("a student person cannot be given a staff role", async () => {
    const p = await createPerson(db, testKeys);
    await assignRole(db, p, "student");
    for (const role of ["approver", "sponsor", "admin", "owner"] as const) {
      await expect(assignRole(db, p, role)).rejects.toThrow(/student/);
    }
    expect(await rolesOf(db, p)).toEqual(["student"]);
  });

  it("a staff person cannot become a student", async () => {
    const p = await createPerson(db, testKeys);
    await assignRole(db, p, "approver");
    await expect(assignRole(db, p, "student")).rejects.toThrow(/staff role/);
  });

  it("a person may hold several staff roles (owner and sponsor in the pilot)", async () => {
    const p = await createPerson(db, testKeys);
    await assignRole(db, p, "owner");
    await assignRole(db, p, "sponsor");
    expect(await rolesOf(db, p)).toEqual(["sponsor", "owner"]);
  });

  it("assigning the same role twice is harmless", async () => {
    const p = await createPerson(db, testKeys);
    await assignRole(db, p, "admin");
    await assignRole(db, p, "admin");
    expect(await rolesOf(db, p)).toEqual(["admin"]);
  });
});
