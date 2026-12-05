// @vitest-environment jsdom
import axe from "axe-core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UPLOAD, UPLOAD_MAX_MB } from "@/lib/upload-limits";
import { Alert, Badge, Button, Card, CheckboxField, DataTable, EmptyState, FileField, LinkButton, PageHeader, SelectField, SkipLink, Spinner, Stat, TextAreaField, TextField } from "../ui";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/staff" }));
afterEach(cleanup);

/** axe checks the rendered HTML against WCAG 2.1 A and AA. (Colour contrast needs a real browser: see design-tokens.test.ts and the e2e checks.) */
async function violations(container: HTMLElement): Promise<string[]> {
  const r = await axe.run(container, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] }, rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);
}
const page = (ui: React.ReactNode) => render(<main>{ui}</main>).container;

describe("base components pass automatic WCAG checks", () => {
  it("buttons and links", async () => {
    expect(await violations(page(<><Button>Save</Button><Button variant="danger">Delete</Button><Button variant="secondary" disabled>Wait</Button><LinkButton href="/x">Go</LinkButton></>))).toEqual([]);
  });
  it("form fields", async () => {
    expect(await violations(page(<form>
      <TextField label="Name" name="n" required hint="As on your ID" />
      <TextField label="Email" name="e" type="email" error="Enter a valid email" />
      <TextAreaField label="Why" name="w" required />
      <SelectField label="Role" name="r" options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
      <CheckboxField label="I agree" name="c" hint="Tick to continue" />
      <FileField label="Proof" name="f" required />
    </form>))).toEqual([]);
  });
  it("messages, cards and badges", async () => {
    expect(await violations(page(<>
      <PageHeader title="Title" subtitle="Subtitle" />
      <Alert kind="error" title="It failed"><p>Try again.</p></Alert><Alert kind="success" title="Saved" /><Alert kind="warning" title="Careful" /><Alert kind="info" title="Note" />
      <Card title="Card"><Badge tone="ok">Active</Badge> <Badge tone="danger">Suspended</Badge></Card>
      <Stat value={3} label="waiting" href="/staff/approvals" /><EmptyState title="Nothing here">Come back later.</EmptyState><Spinner />
    </>))).toEqual([]);
  });
  it("tables", async () => {
    const rows = [{ id: "1", name: "Priya" }, { id: "2", name: "Ravi" }];
    expect(await violations(page(<DataTable caption="Students" rows={rows} rowKey={(r) => r.id} columns={[{ header: "Name", cell: (r) => r.name }, { header: "ID", cell: (r) => r.id }]} />))).toEqual([]);
  });
  it("an empty list keeps the heading order (no skipped level under the page title)", async () => {
    const c = render(<main><PageHeader title="Students" /><DataTable caption="Students" rows={[]} rowKey={() => "x"} columns={[]} /><EmptyState title="Nothing yet" /></main>).container;
    expect(await violations(c)).toEqual([]);
  });
  it("the skip link", async () => {
    const c = render(<><SkipLink /><main id="main"><h1>Page</h1></main></>).container;
    expect(await violations(c)).toEqual([]);
  });
});

describe("the details that make them accessible", () => {
  it("every field has a label that is connected to it, and marks required fields in words too", () => {
    render(<TextField label="Mobile number" name="m" required hint="We send a code" />);
    const input = screen.getByLabelText(/Mobile number/);
    expect((input as HTMLInputElement).required).toBe(true);
    expect(screen.getByText("(required)")).toBeTruthy();
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("We send a code");
  });
  it("an error is tied to its field, marked invalid, and shown as text", () => {
    render(<TextField label="Email" name="e" error="Enter a valid email" />);
    const input = screen.getByLabelText("Email");
    expect(input).toHaveProperty("ariaInvalid", "true");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("Enter a valid email");
  });
  it("errors are announced at once and other messages politely, and a word as well as a colour names the kind", () => {
    render(<><Alert kind="error" title="Bad" /><Alert kind="success" title="Good" /></>);
    expect(screen.getByRole("alert").textContent).toContain("Problem");
    expect(screen.getByRole("status").textContent).toContain("Done");
  });
  it("the file field opens the camera on a phone and only takes photos and PDFs", () => {
    render(<FileField label="Proof" name="f" />);
    const input = screen.getByLabelText(/Proof/);
    expect(input.getAttribute("capture")).toBe("environment");
    expect(input.getAttribute("accept")).toBe(UPLOAD.mimeTypes.join(",")); // exactly what the server accepts
    expect(input.getAttribute("type")).toBe("file");
  });
  it("the file field tells people the real size limit", () => {
    render(<FileField label="Proof" name="f" />);
    expect(screen.getByText(`A photo or a PDF, up to ${UPLOAD_MAX_MB} MB.`)).toBeTruthy();
  });
  it("tables have a caption and column headers; an empty table says so", () => {
    const { container } = render(<DataTable caption="Staff" rows={[{ a: 1 }]} rowKey={(r) => String(r.a)} columns={[{ header: "A", cell: (r) => r.a }]} />);
    expect(container.querySelector("caption")?.textContent).toBe("Staff");
    expect(container.querySelector("th")?.getAttribute("scope")).toBe("col");
    expect(container.querySelector("td")?.getAttribute("data-label")).toBe("A");
    expect(container.querySelector('[role="region"]')?.getAttribute("tabindex")).toBe("0"); // a scrolling table can be reached with the keyboard
    cleanup();
    render(<DataTable caption="Staff" rows={[]} rowKey={() => "x"} columns={[]} empty="No staff yet." />);
    expect(screen.getByText("No staff yet.")).toBeTruthy();
  });
  it("buttons are buttons (not links styled as buttons) and never submit by accident", () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole("button").getAttribute("type")).toBe("button");
  });
});

describe("a form sends what was typed, and says plainly what went wrong", async () => {
  const { ApiForm } = await import("../client/api-form");
  const fields = [{ name: "name", label: "Name", required: true }, { name: "year", label: "Year", type: "number" as const, required: true }, { name: "note", label: "Note" }];

  it("sends JSON (numbers as numbers, empty optional fields left out, nested groups) and shows success", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ApiForm endpoint="/api/x" submitLabel="Send" success="Sent." nest={{ changes: ["year"] }} fields={fields} />);
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "Priya" } });
    fireEvent.change(screen.getByLabelText(/Year/), { target: { value: "2027" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getAllByRole("status").some((e) => e.textContent?.includes("Sent."))).toBe(true));
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({ name: "Priya", changes: { year: 2027 } });
    vi.unstubAllGlobals();
  });

  it("shows a server error in plain words, as an alert", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "same_person" }), { status: 403 })));
    render(<ApiForm endpoint="/api/x" submitLabel="Send" fields={fields.slice(0, 1)} />);
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("A second, different person has to approve this."));
    vi.unstubAllGlobals();
  });
});
