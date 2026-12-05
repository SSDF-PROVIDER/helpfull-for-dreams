import { afterAll, describe, expect, it } from "vitest";
import { appendAudit, logView, verifyChain } from "../audit";
import { createPerson, destroyPersonData, setField } from "../personal-data";
import { hasDb, testKeys, testPool } from "./helpers";

describe.skipIf(!hasDb)("audit log (#24)", () => {
  const db = testPool();
  afterAll(() => db.end());

  async function inTx<T>(fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const r = await fn(c);
      await c.query("COMMIT");
      return r;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }

  it("records who, role, action, entity, fields, reason, request details and chains rows", async () => {
    const subject = await createPerson(db, testKeys);
    const actor = await createPerson(db, testKeys);
    const a = await inTx((c) =>
      appendAudit(c, {
        actorPersonId: actor, actorRole: "admin", action: "student.update", entityType: "student", entityId: subject,
        subjectPersonId: subject, changes: { passing_year: { before: 2027, after: 2028 } },
        reason: "year back", ip: "10.0.0.1", device: "Firefox", requestId: "req-1",
      }, testKeys),
    );
    const b = await inTx((c) => appendAudit(c, { action: "login", entityType: "session", entityId: "s1" }, testKeys));
    expect(b.seq).toBe(a.seq + 1);
    const row = (await db.query("SELECT * FROM audit_events WHERE seq = $1", [a.seq])).rows[0];
    expect(row).toMatchObject({ actor_role: "admin", action: "student.update", reason: "year back", request_id: "req-1", field_names: ["passing_year"] });
    const next = (await db.query("SELECT prev_hash FROM audit_events WHERE seq = $1", [b.seq])).rows[0];
    expect(next.prev_hash).toBe(a.hash);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("never stores personal values in clear", async () => {
    const subject = await createPerson(db, testKeys);
    const secret = `Secret-Name-${Math.random().toString(36).slice(2)}`;
    await inTx((c) =>
      appendAudit(c, { action: "student.update", entityType: "student", entityId: subject, subjectPersonId: subject, changes: { name: { before: "old", after: secret } } }, testKeys),
    );
    const found = await db.query("SELECT count(*)::int AS n FROM audit_events WHERE changes_enc::text LIKE $1", [`%${secret}%`]);
    expect(found.rows[0]!.n).toBe(0);
  });

  it("requires a subject person when personal values are recorded", async () => {
    await expect(
      inTx((c) => appendAudit(c, { action: "x", entityType: "t", entityId: "1", changes: { name: { after: "A" } } }, testKeys)),
    ).rejects.toThrow(/subjectPersonId/);
  });

  it("refuses to update, delete or truncate rows (write-once)", async () => {
    await inTx((c) => appendAudit(c, { action: "seed", entityType: "t", entityId: "1" }, testKeys));
    await expect(db.query("UPDATE audit_events SET reason = 'x' WHERE seq = 1")).rejects.toThrow(/write-once/);
    await expect(db.query("DELETE FROM audit_events WHERE seq = 1")).rejects.toThrow(/write-once/);
    await expect(db.query("TRUNCATE audit_events")).rejects.toThrow(/write-once/);
  });

  it("detects an edited row even when the database protection is bypassed", async () => {
    await inTx((c) => appendAudit(c, { action: "victim", entityType: "t", entityId: "1" }, testKeys));
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("ALTER TABLE audit_events DISABLE TRIGGER audit_events_no_change");
      const target = (await c.query("SELECT max(seq) AS s FROM audit_events")).rows[0].s;
      await c.query("UPDATE audit_events SET action = 'tampered' WHERE seq = $1", [target]);
      const result = await verifyChain(c);
      expect(result).toMatchObject({ ok: false, reason: "row was modified" });
      await c.query("ROLLBACK");
    } finally {
      c.release();
    }
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("detects a removed row", async () => {
    await inTx((c) => appendAudit(c, { action: "a", entityType: "t", entityId: "1" }, testKeys));
    await inTx((c) => appendAudit(c, { action: "b", entityType: "t", entityId: "2" }, testKeys));
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("ALTER TABLE audit_events DISABLE TRIGGER audit_events_no_change");
      const mid = (await c.query("SELECT max(seq) - 1 AS s FROM audit_events")).rows[0].s;
      await c.query("DELETE FROM audit_events WHERE seq = $1", [mid]);
      expect(await verifyChain(c)).toMatchObject({ ok: false, reason: "missing row" });
      await c.query("ROLLBACK");
    } finally {
      c.release();
    }
  });

  it("keeps the chain valid when a person's key is destroyed (erasure)", async () => {
    const subject = await createPerson(db, testKeys);
    await setField(db, subject, "name", "Erase Me", {}, testKeys);
    await inTx((c) =>
      appendAudit(c, { action: "student.update", entityType: "student", entityId: subject, subjectPersonId: subject, changes: { name: { before: null, after: "Erase Me" } } }, testKeys),
    );
    await destroyPersonData(db, subject);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
    // the ciphertext is still there but can no longer be decrypted, and new values cannot be written for this person
    await expect(
      inTx((c) => appendAudit(c, { action: "x", entityType: "student", entityId: subject, subjectPersonId: subject, changes: { name: { after: "n" } } }, testKeys)),
    ).rejects.toThrow(/destroyed/);
  });

  it("an approver viewing a student creates a row", async () => {
    const approver = await createPerson(db, testKeys);
    const student = await createPerson(db, testKeys);
    const before = (await db.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'view' AND actor_person_id = $1", [approver])).rows[0].n;
    await inTx((c) => logView(c, { actorPersonId: approver, actorRole: "approver", entityType: "student", entityId: student, subjectPersonId: student }, testKeys));
    await inTx((c) => logView(c, { actorPersonId: approver, actorRole: "approver", entityType: "document", entityId: "doc-1" }, testKeys));
    const after = (await db.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'view' AND actor_person_id = $1", [approver])).rows[0].n;
    expect(after - before).toBe(2);
  });

  it("a rolled-back write leaves no audit row", async () => {
    const before = (await db.query("SELECT count(*)::int AS n FROM audit_events")).rows[0].n;
    await expect(
      inTx(async (c) => {
        await appendAudit(c, { action: "will-roll-back", entityType: "t", entityId: "1" }, testKeys);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await db.query("SELECT count(*)::int AS n FROM audit_events")).rows[0].n).toBe(before);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("keeps a single unbroken chain under concurrent writers", async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => inTx((c) => appendAudit(c, { action: "burst", entityType: "t", entityId: String(i) }, testKeys))));
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });
});
