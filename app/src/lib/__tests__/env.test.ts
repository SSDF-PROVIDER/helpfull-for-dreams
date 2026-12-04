import { describe, expect, it } from "vitest";
import { parseEnv } from "../env";
import { assertDatabaseMatchesEnv, assertEnvironment, environmentProblems } from "../startup-check";

const base = {
  APP_ENV: "development",
  DATABASE_URL: "postgres://u:p@localhost:5432/ssdf",
  SMS_PROVIDER: "fake",
  PUBLIC_BASE_URL: "http://localhost:3000",
};

describe("parseEnv", () => {
  it("accepts a valid environment", () => {
    expect(parseEnv(base).APP_ENV).toBe("development");
  });
  it("rejects a missing or unknown value", () => {
    expect(() => parseEnv({ ...base, APP_ENV: "prod" })).toThrow(/Invalid environment/);
    expect(() => parseEnv({ ...base, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });
});

describe("environment rules", () => {
  it("lets development and staging use fake SMS only", () => {
    expect(environmentProblems(parseEnv({ ...base, APP_ENV: "staging", SMS_PROVIDER: "real" }))).toHaveLength(1);
    expect(environmentProblems(parseEnv({ ...base, APP_ENV: "staging" }))).toHaveLength(0);
  });
  it("requires real SMS, a remote database and https in production", () => {
    const problems = environmentProblems(parseEnv({ ...base, APP_ENV: "production" }));
    expect(problems).toHaveLength(3);
    const ok = parseEnv({
      APP_ENV: "production",
      DATABASE_URL: "postgres://u:p@db.internal:5432/ssdf",
      SMS_PROVIDER: "real",
      PUBLIC_BASE_URL: "https://ssdf.example.org",
    });
    expect(() => assertEnvironment(ok)).not.toThrow();
  });
  it("refuses a database tagged for a different environment", () => {
    const env = parseEnv(base);
    expect(() => assertDatabaseMatchesEnv(env, "production")).toThrow(/Refusing to start/);
    expect(() => assertDatabaseMatchesEnv(env, "development")).not.toThrow();
    expect(() => assertDatabaseMatchesEnv(env, null)).not.toThrow();
  });
});
