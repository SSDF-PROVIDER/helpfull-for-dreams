import { afterAll, describe, expect, it } from "vitest";
import { allow } from "../rate-limit";
import { withTransaction } from "../tx";
import { HOUR_MS } from "../time";
import { hasDb, testPool } from "./helpers";

describe.skipIf(!hasDb)("rate limits", () => {
  const db = testPool();
  afterAll(() => db.end());
  const key = () => `test:${Math.random()}`;

  it("let exactly the limit through when many requests arrive at once", async () => {
    const one = key();
    const answers = await Promise.all(Array.from({ length: 100 }, () => allow(db, one, 5, HOUR_MS)));
    expect(answers.filter(Boolean)).toHaveLength(5);
    expect((await db.query("SELECT 1 FROM rate_events WHERE key = $1", [one])).rows).toHaveLength(5);
  });
  it("are just as exact inside the caller's own transaction", async () => {
    const one = key();
    const answers = await Promise.all(Array.from({ length: 30 }, () => withTransaction(db, (tx) => allow(tx, one, 5, HOUR_MS))));
    expect(answers.filter(Boolean)).toHaveLength(5);
  });
  it("count each address or person apart, and free up when the window has passed", async () => {
    const one = key(), now = new Date();
    expect(await allow(db, one, 1, HOUR_MS, now)).toBe(true);
    expect(await allow(db, one, 1, HOUR_MS, now)).toBe(false);
    expect(await allow(db, key(), 1, HOUR_MS, now)).toBe(true);
    expect(await allow(db, one, 1, HOUR_MS, new Date(now.getTime() + HOUR_MS + 1))).toBe(true);
  });
});
