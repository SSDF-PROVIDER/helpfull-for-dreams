import { describe, expect, it } from "vitest";
import { parseEnv } from "../env";
import {
  DEV_INDEX_KEY,
  DEV_MASTER_KEY,
  assertDatabaseMatchesEnv,
  assertEnvironment,
  environmentProblems,
} from "../startup-check";

const base = {
  APP_ENV: "development",
  DATABASE_URL: "postgres://u:p@localhost:5432/ssdf",
  SMS_PROVIDER: "fake",
  PUBLIC_BASE_URL: "http://localhost:3000",
  MASTER_KEY: DEV_MASTER_KEY,
  INDEX_KEY: DEV_INDEX_KEY,
};

describe("parseEnv", () => {
  it("accepts a valid environment", () => {
    expect(parseEnv(base).APP_ENV).toBe("development");
  });
  it("rejects a missing or unknown value", () => {
    expect(() => parseEnv({ ...base, APP_ENV: "prod" })).toThrow(/Invalid environment/);
    expect(() => parseEnv({ ...base, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });
  it("rejects encryption keys that are not 32 bytes", () => {
    expect(() => parseEnv({ ...base, MASTER_KEY: "c2hvcnQ=" })).toThrow(/MASTER_KEY/);
    expect(() => parseEnv({ ...base, INDEX_KEY: "" })).toThrow(/INDEX_KEY/);
  });
});

describe("environment rules", () => {
  it("lets development and staging use fake SMS only", () => {
    expect(environmentProblems(parseEnv({ ...base, APP_ENV: "staging", SMS_PROVIDER: "real" }))).toHaveLength(1);
    expect(environmentProblems(parseEnv({ ...base, APP_ENV: "staging" }))).toHaveLength(0);
  });
  it("requires real SMS, a remote database and https in production", () => {
    const problems = environmentProblems(parseEnv({ ...base, APP_ENV: "production" }));
    expect(problems).toHaveLength(5); // fake SMS, localhost database, dev keys, no https, fake virus scanner
    const ok = parseEnv({
      APP_ENV: "production",
      DATABASE_URL: "postgres://u:p@db.internal:5432/ssdf",
      SMS_PROVIDER: "real",
      SCAN_PROVIDER: "clamd",
      PUBLIC_BASE_URL: "https://ssdf.example.org",
      MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
      INDEX_KEY: Buffer.alloc(32, 9).toString("base64"),
    });
    expect(() => assertEnvironment(ok)).not.toThrow();
  });
  it("production must use the real virus scanner; development and staging may use the fake one", () => {
    const prod = { ...base, APP_ENV: "production", DATABASE_URL: "postgres://u:p@db.internal:5432/ssdf", SMS_PROVIDER: "real", PUBLIC_BASE_URL: "https://ssdf.example.org", MASTER_KEY: Buffer.alloc(32, 7).toString("base64"), INDEX_KEY: Buffer.alloc(32, 9).toString("base64") };
    expect(environmentProblems(parseEnv({ ...prod, SCAN_PROVIDER: "fake" }))).toEqual(["APP_ENV=production must use SCAN_PROVIDER=clamd (real virus scanning)"]);
    expect(environmentProblems(parseEnv(prod))).toHaveLength(1); // not set means fake
    expect(environmentProblems(parseEnv({ ...prod, SCAN_PROVIDER: "clamd" }))).toEqual([]);
    expect(environmentProblems(parseEnv({ ...base, SCAN_PROVIDER: "clamd" }))).toEqual([]);
  });
  it("virus scanner settings have safe defaults and are checked", () => {
    expect(parseEnv(base)).toMatchObject({ SCAN_PROVIDER: "fake", CLAMD_HOST: "127.0.0.1", CLAMD_PORT: 3310 });
    expect(parseEnv({ ...base, SCAN_PROVIDER: "clamd", CLAMD_HOST: "clamav", CLAMD_PORT: "3311" })).toMatchObject({ CLAMD_HOST: "clamav", CLAMD_PORT: 3311 });
    expect(() => parseEnv({ ...base, SCAN_PROVIDER: "other" })).toThrow(/SCAN_PROVIDER/);
    expect(() => parseEnv({ ...base, CLAMD_PORT: "70000" })).toThrow(/CLAMD_PORT/);
  });
  it("refuses a database tagged for a different environment", () => {
    const env = parseEnv(base);
    expect(() => assertDatabaseMatchesEnv(env, "production")).toThrow(/Refusing to start/);
    expect(() => assertDatabaseMatchesEnv(env, "development")).not.toThrow();
    expect(() => assertDatabaseMatchesEnv(env, null)).not.toThrow();
  });
});
