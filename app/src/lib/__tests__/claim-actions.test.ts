import { describe, expect, it } from "vitest";
import { CLAIM_ACTIONS, actionsFor } from "../claim-actions";
import type { ClaimAction } from "../claim-actions";
import { CANCELLABLE, CLAIM_STATUSES } from "../claim-status";
import type { ClaimStatus } from "../claim-status";

const of = (status: ClaimStatus, claimType: "reimbursement" | "advance" | "staged" = "reimbursement", supportPeriod: "per_year" | "monthly" = "per_year") => actionsFor({ status, claimType, supportPeriod });
/** The statuses in which an action is offered (for one kind of claim and period). */
const where = (action: ClaimAction, claimType: "reimbursement" | "advance" | "staged" = "reimbursement", supportPeriod: "per_year" | "monthly" = "per_year") =>
  CLAIM_STATUSES.filter((s) => of(s, claimType, supportPeriod).includes(action)).sort();

describe("actions by status (plan 13.1): each appears only in its own status", () => {
  it("edit and resubmit: only when the fund asked for more information", () => expect(where("edit_resubmit")).toEqual(["info_requested"]));
  it("accept the part approval: only when part was approved", () => expect(where("accept_partial")).toEqual(["partly_approved"]));
  it("appeal: only after a rejection", () => expect(where("appeal")).toEqual(["rejected"]));
  it("cancel: any time before a payment is recorded, exactly the statuses the status map lets a claim be cancelled from", () => {
    expect(where("cancel")).toEqual([...CANCELLABLE].sort());
    for (const s of ["paid_unconfirmed", "paid", "settled", "rejected", "cancelled", "expired"] as const) expect(where("cancel"), s).not.toContain(s);
    for (const s of ["draft", "submitted", "awaiting_approver", "approved", "ready_to_pay"] as const) expect(where("cancel"), s).toContain(s);
  });
  it("upload the bill: only for an advance that is paid or whose bill is overdue", () => {
    expect(where("upload_bill", "advance")).toEqual(["bill_overdue", "paid"]);
    expect(where("upload_bill", "reimbursement")).toEqual([]); // a reimbursement brought its bill with the claim
    expect(where("upload_bill", "staged")).toEqual([]);
  });
  it("send the completion proof: only while it is awaited or overdue", () => expect(where("upload_proof", "staged")).toEqual(["awaiting_completion_proof", "proof_overdue"]));
  it("'not received': once a payment is recorded, while paid and after it moved on (the time limit is in not-received.ts)", () => {
    expect(where("not_received")).toEqual(["awaiting_completion_proof", "bill_overdue", "paid", "paid_unconfirmed", "proof_overdue", "settled"]);
    for (const s of ["ready_to_pay", "payment_returned", "bill_submitted", "bill_verified", "proof_submitted"] as const) expect(where("not_received"), s).not.toContain(s);
  });
  it("return money: when money is owed back (a bill or proof overdue, or an advance with a bill in)", () => {
    expect(where("return_money", "advance")).toEqual(["bill_overdue", "bill_submitted", "proof_overdue"]);
    expect(where("return_money", "reimbursement")).toEqual(["bill_overdue", "proof_overdue"]);
  });
  it("repeat monthly: only in a monthly category, once the first month is paid or settled", () => {
    expect(where("repeat_monthly", "reimbursement", "monthly")).toEqual(["paid", "settled"]);
    expect(where("repeat_monthly", "reimbursement", "per_year")).toEqual([]);
  });
  it("help: always, in every status", () => expect(where("help")).toEqual([...CLAIM_STATUSES].sort()));
  it("every action is known, and a closed claim offers nothing but help (a settled one also 'not received', for a while after its payment)", () => {
    for (const s of CLAIM_STATUSES) for (const a of of(s)) expect(CLAIM_ACTIONS).toContain(a);
    for (const s of ["settled", "cancelled", "expired", "returned", "written_off", "adjusted"] as const) {
      const allowed = ["help", "repeat_monthly", ...(s === "settled" ? ["not_received"] : [])];
      expect(of(s, "advance", "monthly").filter((a) => !allowed.includes(a)), s).toEqual([]);
    }
  });
  it("a verified bill that was less than paid offers 'return money' only once a sponsor asked for the rest back", () => {
    const c = { status: "bill_verified" as const, claimType: "advance" as const, supportPeriod: "one_time" as never };
    expect(actionsFor(c)).not.toContain("return_money");
    expect(actionsFor({ ...c, returnAsked: true })).toContain("return_money");
  });
});
