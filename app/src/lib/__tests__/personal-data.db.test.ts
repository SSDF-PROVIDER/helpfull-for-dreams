import { afterAll, describe, expect, it } from "vitest";
import { createPerson, destroyPersonData, findPersonByLookup, getField, getFields, KeyDestroyedError, setField } from "../personal-data";
import { hasDb, testKeys, testPool } from "./helpers";

describe.skipIf(!hasDb)("personal-data store (#17)", () => {
  const db = testPool();
  afterAll(() => db.end());

  it("stores values encrypted and reads them back", async () => {
    const id = await createPerson(db, testKeys);
    await setField(db, id, "name", "Priya Sharma", {}, testKeys);
    await setField(db, id, "mobile", "9876543210", {}, testKeys);
    expect(await getField(db, id, "name", testKeys)).toBe("Priya Sharma");
    expect(await getFields(db, id, ["name", "mobile", "email"], testKeys)).toEqual({
      name: "Priya Sharma", mobile: "9876543210", email: null,
    });
    const raw = await db.query("SELECT ciphertext FROM personal_data WHERE person_id = $1", [id]);
    expect(JSON.stringify(raw.rows)).not.toContain("Priya");
    expect(JSON.stringify(raw.rows)).not.toContain("9876543210");
  });

  it("updates a value in place", async () => {
    const id = await createPerson(db, testKeys);
    await setField(db, id, "email", "a@example.org", {}, testKeys);
    await setField(db, id, "email", "b@example.org", {}, testKeys);
    expect(await getField(db, id, "email", testKeys)).toBe("b@example.org");
  });

  it("finds a person by a searchable value without storing it in clear", async () => {
    const id = await createPerson(db, testKeys);
    const sid = `21CS${Math.floor(Math.random() * 1e9)}`;
    await setField(db, id, "student_id", sid, { lookup: true }, testKeys);
    expect(await findPersonByLookup(db, "student_id", sid.toLowerCase(), testKeys)).toBe(id);
    expect(await findPersonByLookup(db, "student_id", "no-such-id", testKeys)).toBeNull();
    const raw = await db.query("SELECT lookup_hash::text AS h, ciphertext FROM personal_data WHERE person_id = $1", [id]);
    expect(JSON.stringify(raw.rows)).not.toContain(sid);
  });

  it("cannot move one person's ciphertext to another person", async () => {
    const a = await createPerson(db, testKeys);
    const b = await createPerson(db, testKeys);
    await setField(db, a, "name", "Person A", {}, testKeys);
    await db.query(
      "INSERT INTO personal_data (person_id, field, ciphertext) SELECT $2, field, ciphertext FROM personal_data WHERE person_id = $1",
      [a, b],
    );
    await expect(getField(db, b, "name", testKeys)).rejects.toThrow();
  });

  it("cannot be read with the wrong master key", async () => {
    const id = await createPerson(db, testKeys);
    await setField(db, id, "name", "X", {}, testKeys);
    await expect(getField(db, id, "name", { ...testKeys, master: Buffer.alloc(32, 9) })).rejects.toThrow();
  });

  it("destroying the key makes the data unreadable and removes the rows", async () => {
    const id = await createPerson(db, testKeys);
    await setField(db, id, "name", "To Erase", {}, testKeys);
    await destroyPersonData(db, id);
    await expect(getField(db, id, "name", testKeys)).rejects.toBeInstanceOf(KeyDestroyedError);
    const left = await db.query("SELECT count(*)::int AS n FROM personal_data WHERE person_id = $1", [id]);
    expect(left.rows[0]!.n).toBe(0);
  });
});
