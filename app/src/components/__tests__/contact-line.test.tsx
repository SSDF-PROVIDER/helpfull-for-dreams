// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactLine } from "../shell";

const BASE = { APP_ENV: "test", DATABASE_URL: "postgres://x@localhost/x", SMS_PROVIDER: "fake", PUBLIC_BASE_URL: "http://localhost:3000", MASTER_KEY: Buffer.alloc(32).toString("base64"), INDEX_KEY: Buffer.alloc(32, 1).toString("base64") };
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });
const withEnv = (extra: Record<string, string>) => { for (const [k, v] of Object.entries({ ...BASE, ...extra })) vi.stubEnv(k, v); };

describe("where students email their questions", () => {
  it("shows the address as an email link when SUPPORT_EMAIL is set", () => {
    withEnv({ SUPPORT_EMAIL: "help@example.org" });
    render(<ContactLine />);
    const link = screen.getByRole("link", { name: "help@example.org" });
    expect(link.getAttribute("href")).toBe("mailto:help@example.org");
    expect(screen.getByRole("contentinfo").textContent).toContain("Questions? Email");
  });
  it("shows nothing when it is not set", () => {
    withEnv({});
    vi.stubEnv("SUPPORT_EMAIL", undefined as unknown as string);
    const { container } = render(<ContactLine />);
    expect(container.innerHTML).toBe("");
  });
});
