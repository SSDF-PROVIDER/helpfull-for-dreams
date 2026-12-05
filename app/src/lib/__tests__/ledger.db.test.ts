import { afterAll, describe, expect, it } from "vitest";
import { LEDGER_ACCOUNTS, LedgerError, balances, checkLines, move, poolSummary, post, release, reserve, reverse, sourceBalances, verifyLedger } from "../ledger";
import { withTransaction } from "../tx";
import { hasDb, testPool } from "./helpers";

describe("ledger lines", () => {
  it("must have two or more entries, whole non-zero paise, and sum to zero", () => {
    expect(() => checkLines([{ account: "trust_bank", amountPaise: 100 }])).toThrow(LedgerError);
    expect(() => checkLines([{ account: "trust_bank", amountPaise: 100 }, { account: "sponsor_funds", amountPaise: -99 }])).toThrow(/sum to zero/);
    expect(() => checkLines([{ account: "trust_bank", amountPaise: 1.5 }, { account: "sponsor_funds", amountPaise: -1.5 }])).toThrow(/whole paise/);
    expect(() => checkLines([{ account: "trust_bank", amountPaise: 0 }, { account: "sponsor_funds", amountPaise: 0 }])).toThrow(LedgerError);
    expect(() => checkLines([{ account: "trust_bank", amountPaise: 100 }, { account: "sponsor_funds", amountPaise: -100 }])).not.toThrow();
  });
});

describe.skipIf(!hasDb)("double-entry ledger and pool balance (#58)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const src = () => `test-${Math.random().toString(36).slice(2)}`;
  /** Puts confirmed money in the pool, as a confirmed donation would. */
  const fund = (amountPaise: number) => withTransaction(db, (c) => post(c, {
    kind: "test.fund", createdBy: null, sourceType: "test", sourceId: src(),
    lines: [{ account: "trust_bank", amountPaise }, { account: "sponsor_funds", amountPaise: -amountPaise }],
  }));

  it("every account in the code exists in the database", async () => {
    expect(Object.keys(await balances(db)).sort()).toEqual([...LEDGER_ACCOUNTS].sort());
    const { rows } = await db.query<{ code: string }>("SELECT code FROM ledger_accounts ORDER BY code");
    expect(rows.map((r) => r.code)).toEqual([...LEDGER_ACCOUNTS].sort());
  });

  it("a movement changes the balances by exactly its amount, and the ledger still adds up", async () => {
    const before = await poolSummary(db);
    await fund(10_000_00);
    const after = await poolSummary(db);
    expect(after.availablePaise - before.availablePaise).toBe(10_000_00);
    expect(after.expectedBankPaise - before.expectedBankPaise).toBe(10_000_00);
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });

  it("the database refuses a transaction that does not sum to zero, even bypassing the code", async () => {
    await expect(withTransaction(db, async (c) => {
      const t = (await c.query<{ id: string }>("INSERT INTO ledger_transactions (kind, created_at) VALUES ('bad', now()) RETURNING id")).rows[0]!.id;
      await c.query("INSERT INTO ledger_entries (transaction_id, account, amount_paise) VALUES ($1, 'donations_unconfirmed', 500), ($1, 'sponsor_funds', -400)", [t]);
    })).rejects.toThrow(/does not balance/);
  });

  it("balances are never typed in, and entries are never edited or deleted", async () => {
    await expect(db.query("UPDATE ledger_accounts SET balance_paise = balance_paise + 100 WHERE code = 'trust_bank'")).rejects.toThrow(/only by posting entries/);
    await expect(db.query("DELETE FROM ledger_accounts WHERE code = 'trust_bank'")).rejects.toThrow(/only by posting entries/);
    await expect(db.query("UPDATE ledger_entries SET amount_paise = amount_paise + 1")).rejects.toThrow(/write-once/);
    await expect(db.query("DELETE FROM ledger_entries")).rejects.toThrow(/write-once/);
    await expect(db.query("DELETE FROM ledger_transactions")).rejects.toThrow(/write-once/);
  });

  it("no movement may take the pool below zero", async () => {
    const { availablePaise } = await poolSummary(db);
    await expect(withTransaction(db, (c) => move(c, { kind: "test", createdBy: null, from: "trust_bank", to: "reserved", amountPaise: availablePaise + 1 })))
      .rejects.toMatchObject({ code: "insufficient_funds" });
    expect((await poolSummary(db)).availablePaise).toBe(availablePaise);
  });

  it("reserve sets money aside when the pool has it, and says no (posting nothing) when it does not", async () => {
    await fund(500_00);
    const { availablePaise } = await poolSummary(db);
    const id = src();
    const r = await withTransaction(db, (c) => reserve(c, { amountPaise: 200_00, sourceType: "claim", sourceId: id, createdBy: null }));
    expect(r.ok).toBe(true);
    expect(await sourceBalances(db, "claim", id)).toEqual({ reserved: 200_00, trust_bank: -200_00 });
    const no = await withTransaction(db, (c) => reserve(c, { amountPaise: availablePaise, sourceType: "claim", sourceId: src(), createdBy: null }));
    expect(no).toEqual({ ok: false, availablePaise: availablePaise - 200_00 });
    await withTransaction(db, (c) => release(c, { amountPaise: 200_00, sourceType: "claim", sourceId: id, createdBy: null }));
    expect(await sourceBalances(db, "claim", id)).toEqual({});
    expect((await poolSummary(db)).availablePaise).toBe(availablePaise);
  });

  it("two simultaneous approvals cannot overdraw the pool", async () => {
    await fund(1_000_00);
    const { availablePaise: amount } = await poolSummary(db);
    // Both try to take the whole pool at the same moment: exactly one gets it.
    const results = await Promise.all([0, 1].map(() => withTransaction(db, async (c) => {
      const r = await reserve(c, { amountPaise: amount, sourceType: "claim", sourceId: src(), createdBy: null });
      await new Promise((res) => setTimeout(res, 50)); // hold the lock a moment, as a real approval would
      return r.ok;
    })));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await poolSummary(db)).availablePaise).toBe(0);
  });

  it("even without the check in reserve, the database lets only one of two racing withdrawals through", async () => {
    await fund(700_00);
    const { availablePaise: amount } = await poolSummary(db);
    const results = await Promise.allSettled([0, 1].map(() => withTransaction(db, (c) =>
      move(c, { kind: "test", createdBy: null, from: "trust_bank", to: "reserved", amountPaise: amount, sourceType: "claim", sourceId: src() }))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "insufficient_funds" } });
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });

  it("a reversal is a new, mirror-image transaction, and a transaction can be reversed only once", async () => {
    await fund(300_00);
    const before = await balances(db);
    const id = src();
    const t = await withTransaction(db, (c) => move(c, { kind: "test", createdBy: null, from: "trust_bank", to: "bank_charges", amountPaise: 300_00, sourceType: "test", sourceId: id }));
    await withTransaction(db, (c) => reverse(c, { transactionId: t, kind: "test.reverse", createdBy: null }));
    expect(await balances(db)).toEqual(before);
    expect(await sourceBalances(db, "test", id)).toEqual({});
    await expect(withTransaction(db, (c) => reverse(c, { transactionId: t, kind: "test.reverse", createdBy: null }))).rejects.toMatchObject({ code: "already_reversed" });
  });
});
