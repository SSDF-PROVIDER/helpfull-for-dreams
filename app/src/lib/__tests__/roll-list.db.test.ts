import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { createPerson, findPersonByLookup, getField } from "../personal-data";
import { RollListError, confirmImport, discardImport, previewImport } from "../roll-list";
import { hasDb, testKeys, testPool, uid } from "./helpers";

const k = testKeys;
const HEAD = "student_id,name,passing_year,dob,mobile,email\n";

describe.skipIf(!hasDb)("roll-list import (#21)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const admin = () => createPerson(db, k);

  it("previews without changing anything, then confirm creates the students", async () => {
    const a = await admin();
    const id = uid();
    const csv = `${HEAD}${id},Priya Sharma,2027,2003-05-04,9876500001,priya@example.org\n`;
    const { batchId, report } = await previewImport(db, { csv, uploadedBy: a }, {}, k);
    expect(report).toMatchObject({ total: 1, valid: 1, newStudents: 1, unchanged: 0, withoutSecondSecret: 0, needsReason: false });
    expect(await findPersonByLookup(db, "student_id", id, k)).toBeNull(); // nothing applied yet

    expect(await confirmImport(db, { batchId, confirmedBy: a }, {}, k)).toEqual({ created: 1, updated: 0, unchanged: 0 });
    const p = (await findPersonByLookup(db, "student_id", id, k))!;
    expect(await getField(db, p, "name", k)).toBe("Priya Sharma");
    expect((await db.query("SELECT passing_year FROM roll_list_entries WHERE person_id = $1", [p])).rows[0].passing_year).toBe(2027);
  });

  it("stores no student detail in clear: not in the batch, the staged file, personal_data or the audit log", async () => {
    const a = await admin();
    const id = uid(), name = `Secretive${id}`;
    const { batchId } = await previewImport(db, { csv: `${HEAD}${id},${name},2027,2003-05-04,9876500002,\n`, uploadedBy: a }, {}, k);
    const staged = await db.query("SELECT file_enc, summary::text AS s FROM roll_list_batches WHERE id = $1", [batchId]);
    expect(JSON.stringify(staged.rows)).not.toContain(name);
    expect(JSON.stringify(staged.rows)).not.toContain(id);
    await confirmImport(db, { batchId, confirmedBy: a }, {}, k);
    for (const sql of ["SELECT ciphertext::text AS t FROM personal_data", "SELECT (changes_enc::text || coalesce(reason,'') || entity_id) AS t FROM audit_events", "SELECT summary::text AS t FROM roll_list_batches"]) {
      const r = await db.query<{ t: string }>(sql);
      expect(r.rows.some((x) => x.t.includes(name) || x.t.includes(id))).toBe(false);
    }
    const after = await db.query("SELECT file_enc FROM roll_list_batches WHERE id = $1", [batchId]);
    expect(after.rows[0].file_enc).toBeNull(); // staged file removed after confirm
  });

  it("the report lists every row that cannot be imported, and counts rows without a second secret", async () => {
    const a = await admin();
    const ok1 = uid(), ok2 = uid();
    const csv = `${HEAD}${ok1},One,2026,2003-01-01,,\n${ok2},Two,2026,,,\n,Nobody,2026,,,\n${uid()},Bad Year,19,,,\n`;
    const { report } = await previewImport(db, { csv, uploadedBy: a }, {}, k);
    expect(report.total).toBe(4);
    expect(report.valid).toBe(2);
    expect(report.unmatched.map((u) => u.line)).toEqual([4, 5]);
    expect(report.withoutSecondSecret).toBe(1);
  });

  it("a second import updates changed rows, audits each change, and needs a reason for a passing-year change", async () => {
    const a = await admin();
    const id = uid();
    const first = await previewImport(db, { csv: `${HEAD}${id},Ravi Kumar,2026,2003-01-01,9876500003,\n`, uploadedBy: a }, {}, k);
    await confirmImport(db, { batchId: first.batchId, confirmedBy: a }, {}, k);

    // same data: unchanged
    const same = await previewImport(db, { csv: `${HEAD}${id},kumar ravi,2026,01/01/2003,98765 00003,\n`, uploadedBy: a }, {}, k);
    expect(same.report).toMatchObject({ newStudents: 0, unchanged: 1, changed: [] });

    // year back: needs a reason
    const yb = await previewImport(db, { csv: `${HEAD}${id},Ravi Kumar,2027,2003-01-01,9876500003,\n`, uploadedBy: a }, {}, k);
    expect(yb.report.changed).toEqual([{ line: 2, id: expect.stringContaining("***"), fields: ["passing_year"] }]);
    expect(yb.report.needsReason).toBe(true);
    await expect(confirmImport(db, { batchId: yb.batchId, confirmedBy: a }, {}, k)).rejects.toMatchObject({ code: "reason_required" });
    expect(await confirmImport(db, { batchId: yb.batchId, confirmedBy: a, reason: "year back, backlog" }, {}, k)).toMatchObject({ updated: 1 });

    const p = (await findPersonByLookup(db, "student_id", id, k))!;
    expect((await db.query("SELECT passing_year FROM roll_list_entries WHERE person_id = $1", [p])).rows[0].passing_year).toBe(2027);
    const ev = await db.query("SELECT reason, field_names FROM audit_events WHERE action = 'rolllist.update' AND entity_id = $1", [p]);
    expect(ev.rows).toEqual([{ reason: "year back, backlog", field_names: ["passing_year"] }]);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("students missing from a later file are left untouched and only counted", async () => {
    const a = await admin();
    const id = uid();
    const f = await previewImport(db, { csv: `${HEAD}${id},Someone,2026,2003-01-01,,\n`, uploadedBy: a }, {}, k);
    await confirmImport(db, { batchId: f.batchId, confirmedBy: a }, {}, k);
    const other = await previewImport(db, { csv: `${HEAD}${uid()},Else,2026,2003-01-01,,\n`, uploadedBy: a }, {}, k);
    expect(other.report.notInFile).toBeGreaterThanOrEqual(1);
    await confirmImport(db, { batchId: other.batchId, confirmedBy: a }, {}, k);
    expect(await findPersonByLookup(db, "student_id", id, k)).not.toBeNull();
  });

  it("an import is audited (preview and confirm), cannot be applied twice, and can be discarded", async () => {
    const a = await admin();
    const f = await previewImport(db, { csv: `${HEAD}${uid()},Audited,2026,2003-01-01,,\n`, uploadedBy: a }, {}, k);
    await confirmImport(db, { batchId: f.batchId, confirmedBy: a }, {}, k);
    await expect(confirmImport(db, { batchId: f.batchId, confirmedBy: a }, {}, k)).rejects.toMatchObject({ code: "not_previewable" });
    const actions = (await db.query<{ action: string }>("SELECT action FROM audit_events WHERE entity_id = $1", [f.batchId])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["rolllist.preview", "rolllist.import"]));

    const g = await previewImport(db, { csv: `${HEAD}${uid()},Dropped,2026,2003-01-01,,\n`, uploadedBy: a }, {}, k);
    await discardImport(db, g.batchId, a, k);
    await expect(confirmImport(db, { batchId: g.batchId, confirmedBy: a }, {}, k)).rejects.toBeInstanceOf(RollListError);
  });
});
