// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { categoryFields } from "../category-fields";
import { ApiForm } from "../client/api-form";
import type { CategoryData } from "@/lib/categories";
import { parseRupees } from "@/lib/money";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/staff" }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const existing: CategoryData = {
  name: "Books", group: "Education", description: "Textbooks and notes", supportPeriod: "per_year", minPaise: 50_000, typicalPaise: 150_050, maxPaise: 300_000,
  claimTypes: ["reimbursement", "advance"], health: false, emergency: false,
};
const editForm = () => render(<ApiForm endpoint="/api/x" submitLabel="Ask" success="Sent." reset={false} fields={[{ name: "op", label: "op", type: "hidden", value: "edit" }, ...categoryFields(existing)]} />);
const amount = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

describe("the category form", () => {
  it("pre-fills what is in force, including paise", () => {
    editForm();
    expect(amount(/^Min/).value).toBe("500");
    expect(amount(/^Typical/).value).toBe("1500.5");
    expect((screen.getByLabelText(/What it covers/) as HTMLTextAreaElement).value).toBe("Textbooks and notes");
  });
  it("the amount boxes accept exactly what the server accepts: rupees with up to two decimals", () => {
    editForm();
    for (const label of [/^Min/, /^Typical/, /^Max/]) {
      const input = amount(label);
      for (const [typed, shouldPass] of [["1500", true], ["1500.5", true], ["1500.55", true], ["1500.555", false]] as const) {
        fireEvent.change(input, { target: { value: typed } });
        expect(input.validity.valid, `${label} ${typed}`).toBe(shouldPass);
        expect(parseRupees(Number(typed)) !== null, `server on ${typed}`).toBe(shouldPass); // the screen and the server agree
      }
    }
  });
  it("a description that was filled in can be cleared: the empty value is sent", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "x" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    editForm();
    fireEvent.change(screen.getByLabelText(/What it covers/), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText(/^Why/), { target: { value: "no longer needed" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toMatchObject({ op: "edit", description: "", reason: "no longer needed" });
  });
  it("other optional boxes that are left empty are still left out", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ApiForm endpoint="/api/x" submitLabel="Go" fields={[{ name: "a", label: "A" }, { name: "b", label: "B", sendEmpty: true }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({ b: "" });
  });
});
