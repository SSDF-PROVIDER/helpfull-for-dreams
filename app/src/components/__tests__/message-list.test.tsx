// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageList } from "../message-list";
import type { Message } from "@/lib/messaging";

afterEach(cleanup);
const m = (over: Partial<Message> & { id: string }): Message => ({ fromRole: "student", mine: false, body: "words", sentAt: new Date("2030-01-02T03:04:05Z"), ...over });

describe("a conversation on screen", () => {
  it("says so when nothing has been written yet", () => {
    render(<MessageList messages={[]} empty="No messages yet." />);
    expect(screen.getByText("No messages yet.")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });
  it("shows each message in order, as 'You' when it is the reader's own and by role otherwise", () => {
    render(<MessageList empty="-" messages={[m({ id: "1", fromRole: "student", mine: true, body: "my question" }), m({ id: "2", fromRole: "approver", body: "the answer" }), m({ id: "3", fromRole: "sponsor", body: "from the fund" })]} />);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]!.textContent).toContain("You");
    expect(items[0]!.textContent).toContain("my question");
    expect(items[1]!.textContent).toContain("Approver");
    expect(items[2]!.textContent).toContain("Sponsor");
    expect(screen.getByRole("list", { name: "Messages" })).toBeTruthy();
  });
  it("shows the words exactly as written, including line breaks, and never as html", () => {
    render(<MessageList empty="-" messages={[m({ id: "1", body: "<b>bold?</b>\nsecond line" })]} />);
    const p = screen.getByText(/bold\?/);
    expect(p.textContent).toBe("<b>bold?</b>\nsecond line");
    expect(p.querySelector("b")).toBeNull();
    expect((p as HTMLElement).style.whiteSpace).toBe("pre-wrap");
  });
  it("when the student's details were erased the words are gone, and it says so instead of showing nothing", () => {
    render(<MessageList empty="-" messages={[m({ id: "1", body: null })]} />);
    expect(screen.getByText(/removed when the student's details were erased/)).toBeTruthy();
  });
});
