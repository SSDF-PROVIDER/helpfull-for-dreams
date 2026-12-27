// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaimWizard } from "../client/claim-wizard";
import type { WizardCategory } from "../client/claim-wizard";
import { EMERGENCY_KINDS } from "@/lib/domain";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/student" }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const books: WizardCategory = { id: "c1", name: "Books", group: "Education", description: "", period: "each year", maxText: "₹3,000", leftText: "₹3,000 left.", leftPaise: 300000, perIncident: false, claimTypes: ["reimbursement", "advance"], emergency: false, course: false, blocked: {} };
const declaration = { version: "v", paragraphs: ["I declare it is true."] };
const terms = { firstPartPct: 60, proofDays: 30, emergencyProofDays: 7, leadDays: 7 };
const render1 = (categories: WizardCategory[] = [books]) => render(<ClaimWizard categories={categories} declaration={declaration} terms={terms} />);
const next = () => fireEvent.click(screen.getByRole("button", { name: "Next" }));
const heading = (name: string) => screen.getByRole("heading", { name });
const saves = (body: unknown = { id: "claim-1", expiresAt: null }) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 })));
function toDetails(kind: RegExp) {
  fireEvent.click(screen.getByLabelText(/Books/)); next();
  fireEvent.click(screen.getByLabelText(kind)); next();
  heading("The details");
}

describe("the claim form screen", () => {
  it("after the first save the category and kind can no longer be gone back to (the server keeps the first choice)", async () => {
    saves();
    render1();
    toDetails(/I have already paid/);
    fireEvent.change(screen.getByLabelText(/^What is this claim for/), { target: { value: "Books" } });
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "500" } });
    next();
    await waitFor(() => heading("Your documents"));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    heading("The details");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull(); // nothing earlier to go back to
    expect(screen.queryByRole("radio")).toBeNull();
    // The counter does not jump to "1 of 3" (#152), and the fixed choices are shown with why.
    expect(screen.getByText(/^Step 3 of 5/)).toBeTruthy();
    expect(screen.getByText(/These are fixed once the draft is saved/)).toBeTruthy();
    expect(screen.getByText(/I have already paid/)).toBeTruthy();
  });
  it("the step counter counts the same before and after the draft is saved (#152)", async () => {
    saves();
    render1();
    toDetails(/I have not paid yet/);
    expect(screen.getByText(/^Step 3 of 5/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^What is this claim for/), { target: { value: "Hostel" } });
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "100" } });
    next();
    // An advance may carry the provider's quotation (FR-04); here it is optional, so the student goes on without one.
    await waitFor(() => heading("Your documents"));
    expect(screen.getByText(/^Step 4 of 5/)).toBeTruthy();
    next();
    await waitFor(() => heading("Check and send"));
    expect(screen.getByText(/^Step 5 of 5/)).toBeTruthy();
  });
  it("an amount above what is left in the category stops Next with how much is left, and saves nothing (#152)", () => {
    saves();
    render1([{ ...books, leftPaise: 100000, leftText: "₹1,000 left." }]);
    toDetails(/I have already paid/);
    fireEvent.change(screen.getByLabelText(/^What is this claim for/), { target: { value: "Books" } });
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "999999" } });
    next();
    expect(screen.getByRole("alert").textContent).toContain("You have ₹1,000 left in Books each year. Lower the amount to continue.");
    heading("The details");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("in a per-incident category it says the most one claim can be", () => {
    render1([{ ...books, perIncident: true, leftText: "", period: "each time" }]);
    toDetails(/I have already paid/);
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "3000.01" } });
    next();
    expect(screen.getByRole("alert").textContent).toContain("The most you can ask for in Books is ₹3,000.");
  });
  it("the amount and prices are text boxes a mouse wheel cannot change, and words in them are caught before saving (#152)", () => {
    saves();
    render1();
    toDetails(/I have not paid yet/);
    expect(screen.getByLabelText(/^Amount/).getAttribute("type")).not.toBe("number");
    fireEvent.click(screen.getByRole("button", { name: "Add an item" }));
    expect(screen.getByLabelText(/^Price 1/).getAttribute("type")).not.toBe("number");
    fireEvent.change(screen.getByLabelText("Item 1"), { target: { value: "Pen" } });
    fireEvent.change(screen.getByLabelText(/^Price 1/), { target: { value: "ten" } });
    next();
    expect(screen.getByRole("alert").textContent).toContain("Write the amount in rupees");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("before the first save, going back to change the category is fine", () => {
    render1();
    toDetails(/I have already paid/);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    heading("Which kind of claim?");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    heading("What are you claiming for?");
  });
  it("the total of the items is added up in whole paise: 0.10 and 0.20 make 0.3, not 0.30000000000000004", () => {
    render1();
    toDetails(/I have not paid yet/);
    fireEvent.click(screen.getByRole("button", { name: "Add an item" }));
    fireEvent.click(screen.getByRole("button", { name: "Add an item" }));
    fireEvent.change(screen.getByLabelText("Item 1"), { target: { value: "Pen" }});
    fireEvent.change(screen.getByLabelText(/^Price 1/), { target: { value: "0.1" } });
    fireEvent.change(screen.getByLabelText("Item 2"), { target: { value: "Pencil" } });
    fireEvent.change(screen.getByLabelText(/^Price 2/), { target: { value: "0.2" } });
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe("0.3");
    expect(screen.getByText(/Total: ₹0.3/)).toBeTruthy();
    for (const [a, b, sum] of [["19.99", "0.01", "20"], ["1.15", "2.3", "3.45"], ["0.07", "0.14", "0.21"]]) {
      fireEvent.change(screen.getByLabelText(/^Price 1/), { target: { value: a } });
      fireEvent.change(screen.getByLabelText(/^Price 2/), { target: { value: b } });
      expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value, `${a} + ${b}`).toBe(sum);
    }
  });
  it("a saved draft with no expiry date shows no date at all (never 1970)", async () => {
    saves({ id: "claim-1", expiresAt: null });
    render1();
    toDetails(/I have not paid yet/);
    fireEvent.change(screen.getByLabelText(/^What is this claim for/), { target: { value: "Hostel" } });
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "100" } });
    next();
    await waitFor(() => heading("Your documents"));
    next();
    await waitFor(() => heading("Check and send"));
    expect(screen.queryByText(/kept until/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/197[0-9]|1969/);
  });
  it("a saved draft with an expiry date shows the last day it is kept, in India time", async () => {
    saves({ id: "claim-1", expiresAt: "2027-01-04T18:30:00.000Z" }); // midnight starting 5 January in India: the last day is the 4th
    render1();
    toDetails(/I have not paid yet/);
    fireEvent.change(screen.getByLabelText(/^What is this claim for/), { target: { value: "Hostel" } });
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "100" } });
    next();
    await waitFor(() => screen.getByText(/Your draft is kept until 4 January 2027/));
  });
  it("a kind of claim that is blocked is switched off with the reason; one that is not stays on", () => {
    render1([{ ...books, blocked: { advance: "You already have an advance (SSDF-2026-000001)." } }]);
    fireEvent.click(screen.getByLabelText(/Books/)); next();
    expect((screen.getByLabelText(/I have not paid yet/) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/I have already paid/) as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByText(/SSDF-2026-000001/)).toBeTruthy();
  });
  it("a category blocked for every kind is switched off at the first step, with the reason", () => {
    const reason = "Upload the bill for SSDF-2026-000003 to make new requests.";
    render1([{ ...books, blocked: { reimbursement: reason, advance: reason } }, { ...books, id: "c2", name: "Hostel" }]);
    expect((screen.getByLabelText(/Books/) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/Hostel/) as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByText(reason)).toBeTruthy();
  });
  it("going on without choosing says what to do", () => {
    render1();
    next();
    expect(screen.getByRole("alert").textContent).toContain("Choose what you are claiming for.");
  });
});

describe("an emergency claim on the form", () => {
  const emergency: WizardCategory = { ...books, id: "e1", name: "Emergency help", emergency: true, claimTypes: ["reimbursement", "advance"] };
  const toEmergencyDetails = () => { fireEvent.click(screen.getByLabelText(/Emergency help/)); next(); fireEvent.click(screen.getByLabelText(/I have already paid/)); next(); heading("The details"); };
  it("asks which kind of emergency it is, tells how long there is to send proof, and does not ask for bill details", () => {
    render1([emergency]);
    toEmergencyDetails();
    expect(screen.getByText("What kind of emergency is it?")).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(EMERGENCY_KINDS.length);
    expect(screen.getByText(/up to 7 days after you submit/)).toBeTruthy();
    expect(screen.queryByLabelText(/Bill number/)).toBeNull();
    expect(screen.queryByLabelText(/Seller/)).toBeNull();
  });
  it("sends the chosen kind with the draft", async () => {
    saves();
    render1([emergency]);
    toEmergencyDetails();
    fireEvent.click(screen.getByLabelText("Accident"));
    fireEvent.change(screen.getByLabelText(/^What is this claim for/), { target: { value: "Road accident" } });
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "800" } });
    next();
    await waitFor(() => heading("Your documents"));
    const sent = JSON.parse((vi.mocked(fetch).mock.calls[0]![1] as RequestInit).body as string);
    expect(sent).toMatchObject({ emergencyKind: "accident", purpose: "Road accident" });
  });
  it("an ordinary category shows no emergency question, and a day count that follows the rules", () => {
    render(<ClaimWizard categories={[books]} declaration={declaration} terms={{ ...terms, emergencyProofDays: 3 }} />);
    toDetails(/I have already paid/);
    expect(screen.queryByText("What kind of emergency is it?")).toBeNull();
    expect(screen.getByLabelText(/Bill number/)).toBeTruthy();
  });
  it("shows the number of days from the rules, not a fixed one", () => {
    render(<ClaimWizard categories={[emergency]} declaration={declaration} terms={{ ...terms, emergencyProofDays: 3 }} />);
    toEmergencyDetails();
    expect(screen.getByText(/up to 3 days after you submit/)).toBeTruthy();
  });
});
