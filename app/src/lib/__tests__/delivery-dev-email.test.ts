import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeDelivery, RoutedDelivery, SkipMadeUp, getDelivery } from "../delivery";
import type { Message } from "../delivery";

describe("real email on a development site", () => {
  afterEach(() => vi.unstubAllEnvs());
  const using = (env: Record<string, string>) => { for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v); return getDelivery(); };
  const base = { SMS_PROVIDER: "fake", DATABASE_URL: "postgres://x:x@localhost:1/x", PUBLIC_BASE_URL: "http://localhost:3000", MASTER_KEY: Buffer.alloc(32, 1).toString("base64"), INDEX_KEY: Buffer.alloc(32, 2).toString("base64") };
  const SMTP_URL = "smtp://localhost:1";
  it("only in development, and only when SMTP_URL is set", () => {
    expect(using({ ...base, APP_ENV: "development", SMTP_URL })).toBeInstanceOf(RoutedDelivery);
    for (const APP_ENV of ["staging", "test"]) expect(using({ ...base, APP_ENV, SMTP_URL })).toBeInstanceOf(FakeDelivery);
    vi.unstubAllEnvs();
    expect(using({ ...base, APP_ENV: "development" })).toBeInstanceOf(FakeDelivery);
  });
  it("made-up addresses are never mailed", async () => {
    const real: string[] = [], fake: string[] = [];
    const to = (list: string[]) => ({ send: async (m: Message) => { list.push(m.to); } });
    const d = new SkipMadeUp(to(real), to(fake));
    for (const a of ["a@example.org", "b@mail.example.com", "c@x.test", "d@gmail.com", "e@myexample.org"]) await d.send({ channel: "email", to: a, body: "x" });
    expect(fake).toEqual(["a@example.org", "b@mail.example.com", "c@x.test"]);
    expect(real).toEqual(["d@gmail.com", "e@myexample.org"]);
  });
});
