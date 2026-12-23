// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactLine } from "../shell";

// Outside a request there is no connection to wait for.
vi.mock("next/server", () => ({ connection: async () => {} }));

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });
const withEnv = (extra: Record<string, string>) => { for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v); };

describe("where students email their questions", () => {
  it("shows the address as an email link when SUPPORT_EMAIL is set", async () => {
    withEnv({ SUPPORT_EMAIL: "help@example.org" });
    render(await ContactLine());
    const link = screen.getByRole("link", { name: "help@example.org" });
    expect(link.getAttribute("href")).toBe("mailto:help@example.org");
    expect(screen.getByRole("contentinfo").textContent).toContain("Questions? Email");
  });
  it("works without the other settings, as on a page built ahead (they are not stubbed here)", async () => {
    withEnv({ SUPPORT_EMAIL: "help@example.org", DATABASE_URL: "" });
    render(await ContactLine());
    expect(screen.getByRole("link", { name: "help@example.org" })).toBeTruthy();
  });
  it("shows nothing when it is not set", async () => {
    withEnv({});
    vi.stubEnv("SUPPORT_EMAIL", undefined as unknown as string);
    const { container } = render(await ContactLine());
    expect(container.innerHTML).toBe("");
  });
});
