// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiForm } from "../client/api-form";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh }), usePathname: () => "/staff" }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockClear(); });

const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
const fields = (version: string) => [{ name: "version", label: "", type: "hidden" as const, value: version }, { name: "note", label: "Note", type: "text" as const }];
const hidden = (container: HTMLElement) => (container.querySelector('input[name="version"]') as HTMLInputElement).value;

describe("a form whose page can go out of date", () => {
  it("an error code listed in refreshOnError shows its message and then reloads the page", async () => {
    answer(409, { error: "stale_version", message: "The agreement has changed." });
    render(<ApiForm endpoint="/x" fields={fields("1")} submitLabel="Go" refreshOnError={["stale_version"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(screen.getByText("The agreement has changed. Please read the new one and accept it.")).toBeTruthy());
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("other errors do not reload the page (the person keeps what they typed)", async () => {
    answer(400, { error: "invalid" });
    render(<ApiForm endpoint="/x" fields={fields("1")} submitLabel="Go" refreshOnError={["stale_version"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(refresh).not.toHaveBeenCalled();
  });
  it("without the option nothing reloads", async () => {
    answer(409, { error: "stale_version" });
    render(<ApiForm endpoint="/x" fields={fields("1")} submitLabel="Go" />);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(refresh).not.toHaveBeenCalled();
  });
  it("when the page comes back with a new hidden value, that is what the next submit sends (not the old one)", async () => {
    answer(200, {});
    const { container, rerender } = render(<ApiForm endpoint="/x" fields={fields("2026-1")} submitLabel="Go" reset={false} then="none" />);
    expect(hidden(container)).toBe("2026-1");
    rerender(<ApiForm endpoint="/x" fields={fields("2026-2")} submitLabel="Go" reset={false} then="none" />);
    expect(hidden(container)).toBe("2026-2");
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(JSON.parse((vi.mocked(fetch).mock.calls[0]![1] as RequestInit).body as string)).toMatchObject({ version: "2026-2" });
  });
});
