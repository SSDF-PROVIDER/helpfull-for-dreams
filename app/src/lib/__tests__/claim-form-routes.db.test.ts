import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { POST as saveRoute } from "@/app/api/student/claims/route";
import { POST as submitRoute } from "@/app/api/student/claims/[id]/submit/route";
import { POST as documentRoute } from "@/app/api/student/claims/[id]/documents/route";
import { POST as proofRoute } from "@/app/api/student/claims/[id]/emergency-proof/route";
import { setPrincipalResolver } from "../authz";
import { getDraftView } from "../claim-form";
import { CURRENT_DECLARATION } from "../declaration";
import { UPLOAD } from "../file-check";
import { rupees } from "../money";
import { istDate } from "../time";
import { uniqueBill } from "./claim-flow-helper";
import { makeCategory } from "./claims-helper";
import { infectedJpeg, jpeg, png } from "./files";
import { hasDb, testPool } from "./helpers";
import { makeStaff, makeStudent } from "./students-helper";

/** The routes are what the claim form really calls: rupees in, paise stored; plain-words errors with the right status. */
describe.skipIf(!hasDb)("student claim routes (#35)", () => {
  const db = testPool();
  afterAll(() => db.end());
  afterEach(() => setPrincipalResolver(async () => null));

  const own = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
  const headers = { origin: own };
  const signedInAs = async () => { const personId = (await makeStudent(db)).personId; setPrincipalResolver(async () => ({ personId, roles: ["student"] })); return personId; };
  const post = (handler: (r: Request, c: never) => Promise<Response> | Response, path: string, body: unknown, id?: string) =>
    handler(new Request(`${own}${path}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id: id ?? "x" }) } as never);
  const save = (body: unknown) => post(saveRoute as never, "/api/student/claims", body);
  const submit = (id: string, body: unknown) => post(submitRoute as never, `/api/student/claims/${id}/submit`, body, id);
  const upload = (id: string, parts: Record<string, string | Blob>, extra: Record<string, string> = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(parts)) form.append(k, v);
    return (documentRoute as never as (r: Request, c: unknown) => Promise<Response>)(new Request(`${own}/api/student/claims/${id}/documents`, { method: "POST", headers: { ...headers, ...extra }, body: form }), { params: Promise.resolve({ id }) });
  };
  const file = (bytes: Buffer, name = "bill.png") => new File([new Uint8Array(bytes)], name);
  const form = async (over: Record<string, unknown> = {}) => ({
    categoryId: await makeCategory(db, "normal"), claimType: "reimbursement", amount: 1500.5, purpose: "Textbooks", billNumber: uniqueBill(), vendor: "Store", billDate: istDate(new Date()), ...over,
  });

  it("saves a draft: rupees become paise, and the answer says what was saved and when it expires", async () => {
    await signedInAs();
    const res = await save(await form());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "draft", amountPaise: 150050, details: { purpose: "Textbooks", billNumber: expect.stringMatching(/^INV-/) } });
    expect(body.ref).toMatch(/^SSDF-\d{4}-\d{6}$/);
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });
  it("item prices are in rupees too, and their total becomes the amount", async () => {
    await signedInAs();
    const body = await (await save(await form({ amount: undefined, items: [{ description: "Physics", price: 700.25 }, { description: "Maths", price: 800 }] }))).json();
    expect(body.amountPaise).toBe(rupees(1500.25));
    expect(body.details.items).toEqual([{ description: "Physics", amountPaise: 70025 }, { description: "Maths", amountPaise: 80000 }]);
  });
  it("saving again by id updates the same draft", async () => {
    await signedInAs();
    const first = await (await save(await form())).json();
    const second = await (await save({ claimId: first.id, purpose: "New purpose" })).json();
    expect(second).toMatchObject({ id: first.id, ref: first.ref });
    expect(second.details).toMatchObject({ purpose: "New purpose", billNumber: expect.stringMatching(/^INV-/) });
  });
  it("an amount with more than two decimals, or a negative one, says which field and what is wrong (#152)", async () => {
    await signedInAs();
    const res = await save(await form({ amount: 12.345, items: [{ description: "x", price: -1 }, { description: "y", price: 0 }] }));
    expect(res.status).toBe(400);
    expect((await res.json()).problems).toEqual(["item 1 price, item 2 price: must be more than ₹0", "amount: enter an amount in rupees, at most two decimals"]);
    expect((await (await save(await form({ amount: -100 }))).json()).problems).toEqual(["amount: must be more than ₹0"]);
  });
  it("form mistakes are 400 in words, another student's claim is 404, an unknown category is 404, garbage is 400", async () => {
    await signedInAs();
    const bad = await save(await form({ billDate: "2999-01-01" }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toContain("bill date");
    const mine = await (await save(await form())).json();
    await signedInAs(); // someone else
    expect((await save({ claimId: mine.id, purpose: "mine now" })).status).toBe(404);
    expect((await save(await form({ categoryId: randomUUID() }))).status).toBe(404);
    for (const garbage of ["not json", "{}x", JSON.stringify({ claimType: "gift" }), JSON.stringify({ amount: "5" }), JSON.stringify({ claimId: "not-a-uuid" })]) expect((await save(garbage)).status, garbage).toBe(400);
  });
  it("only a signed-in student, from our own site: no one signed in is 401, staff are 403, another website is 403", async () => {
    expect((await save(await form())).status).toBe(401);
    const staff = await makeStaff(db, "sponsor");
    setPrincipalResolver(async () => ({ personId: staff, roles: ["sponsor"] }));
    expect((await save(await form())).status).toBe(403);
    await signedInAs();
    const cross = await (saveRoute as never as (r: Request, c: unknown) => Promise<Response>)(new Request(`${own}/api/student/claims`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify(await form()) }), {});
    expect(cross.status).toBe(403);
  });

  describe("documents", () => {
    it("a picture is attached, and the answer says whether it is still being checked", async () => {
      const student = await signedInAs();
      const draft = await (await save(await form())).json();
      const res = await upload(draft.id, { file: file(png()) });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ version: 1, checking: false });
      expect((await getDraftView(db, draft.id, student)).claim.id).toBe(draft.id);
    });
    it("a new version of the same document, and a proof kind, can be sent", async () => {
      await signedInAs();
      const draft = await (await save(await form())).json();
      const first = await (await upload(draft.id, { file: file(png()) })).json();
      expect(await (await upload(draft.id, { file: file(jpeg(), "better.jpg"), documentId: first.documentId })).json()).toMatchObject({ documentId: first.documentId, version: 2 });
      expect(await (await upload(draft.id, { file: file(jpeg()), kind: "claim_proof" })).json()).toMatchObject({ version: 1 });
    });
    it("an infected file is 400, a wrong type is 400, nothing is attached", async () => {
      await signedInAs();
      const draft = await (await save(await form())).json();
      const infected = await upload(draft.id, { file: file(infectedJpeg()) });
      expect(infected.status).toBe(400);
      expect((await infected.json()).error).toBe("infected");
      expect((await upload(draft.id, { file: file(Buffer.from("MZ program"), "bill.exe") })).status).toBe(400);
    });
    it("a file over the size limit is 413 and is not even read", async () => {
      await signedInAs();
      const draft = await (await save(await form())).json();
      const res = await upload(draft.id, { file: file(png()) }, { "content-length": String(UPLOAD.maxBytes + 1024 * 1024) });
      expect(res.status).toBe(413);
      expect((await res.json()).error).toBe("too_large");
      const real = await upload(draft.id, { file: file(Buffer.concat([png(), Buffer.alloc(UPLOAD.maxBytes)])) });
      expect(real.status).toBe(400); // under the early limit but over the real one: the upload service refuses it
      expect((await real.json()).error).toBe("too_large");
    });
    it("no file, a wrong field, or a body that is not a form is 400; someone else's claim is 404; not a student is 403", async () => {
      await signedInAs();
      const draft = await (await save(await form())).json();
      expect((await upload(draft.id, { note: "no file here" })).status).toBe(400);
      expect((await upload(draft.id, { file: file(png()), kind: "selfie" })).status).toBe(400);
      expect((await post(documentRoute as never, `/api/student/claims/${draft.id}/documents`, "plain text", draft.id)).status).toBe(400);
      await signedInAs();
      expect((await upload(draft.id, { file: file(png()) })).status).toBe(404);
      const staff = await makeStaff(db, "approver");
      setPrincipalResolver(async () => ({ personId: staff, roles: ["approver"] }));
      expect((await upload(draft.id, { file: file(png()) })).status).toBe(403);
    });
  });

  describe("submitting", () => {
    it("the whole path: save, attach the bill, accept the declaration, submitted", async () => {
      const student = await signedInAs();
      const draft = await (await save(await form())).json();
      expect((await upload(draft.id, { file: file(png()) })).status).toBe(200);
      const res = await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: true });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: draft.id, status: "awaiting_approver" });
      expect((await getDraftView(db, draft.id, student)).details).toMatchObject({ declarationVersion: CURRENT_DECLARATION });
    });
    it("what is missing is 400 with the list; a wrong or unaccepted declaration is 400; submitting twice is 409", async () => {
      await signedInAs();
      const draft = await (await save(await form())).json();
      const missing = await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: true });
      expect(missing.status).toBe(400);
      expect((await missing.json()).message).toContain("a photo or PDF of the bill");
      await upload(draft.id, { file: file(png()) });
      expect((await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: false })).status).toBe(400);
      expect((await submit(draft.id, { declarationVersion: "1999-1", accepted: true })).status).toBe(400);
      expect((await submit(draft.id, { declarationVersion: CURRENT_DECLARATION })).status).toBe(400);
      expect((await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: true })).status).toBe(200);
      expect((await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: true })).status).toBe(409);
    });
    it("someone else's claim is 404, and nobody signed in is 401", async () => {
      await signedInAs();
      const draft = await (await save(await form())).json();
      await signedInAs();
      expect((await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: true })).status).toBe(404);
      setPrincipalResolver(async () => null);
      expect((await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: true })).status).toBe(401);
    });
  });

  describe("emergency proof", () => {
    const sendProof = (id: string, parts: Record<string, string | Blob>, extra: Record<string, string> = {}) => {
      const body = new FormData();
      for (const [k, v] of Object.entries(parts)) body.append(k, v);
      return (proofRoute as never as (r: Request, c: unknown) => Promise<Response>)(new Request(`${own}/api/student/claims/${id}/emergency-proof`, { method: "POST", headers: { ...headers, ...extra }, body }), { params: Promise.resolve({ id }) });
    };
    /** An emergency claim made through the real routes: the kind and the amount, no bill details, no document. */
    async function emergencyClaim(over: Record<string, unknown> = {}) {
      const draft = await (await save({ categoryId: await makeCategory(db, "emergency"), claimType: "advance", amount: 800, purpose: "Hospital", emergencyKind: "medical", ...over })).json();
      return { draft, res: await submit(draft.id, { declarationVersion: CURRENT_DECLARATION, accepted: true }) };
    }
    it("the kind is saved and shown back; the claim is submitted without a bill, and proof follows from the claim page", async () => {
      await signedInAs();
      const { draft, res } = await emergencyClaim();
      expect(draft.details.emergencyKind).toBe("medical");
      expect(res.status).toBe(200);
      const sent = await sendProof(draft.id, { file: file(jpeg("hospital letter"), "letter.jpg") });
      expect(sent.status).toBe(200);
      expect(await sent.json()).toMatchObject({ version: 1, checking: false });
    });
    it("a kind that is not on the list is refused with a 400", async () => {
      await signedInAs();
      expect((await save({ categoryId: await makeCategory(db, "emergency"), claimType: "advance", amount: 800, purpose: "x", emergencyKind: "boredom" })).status).toBe(400);
    });
    it("without the kind the claim cannot be submitted, and says what is missing in plain words", async () => {
      await signedInAs();
      const { res } = await emergencyClaim({ emergencyKind: undefined });
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain("what kind of emergency");
    });
    it("is refused for a claim that is not an emergency (400), for someone else's claim (404), with no file (400), and when not signed in (401)", async () => {
      await signedInAs();
      const ordinary = await (await save(await form({ claimType: "advance" }))).json();
      await submit(ordinary.id, { declarationVersion: CURRENT_DECLARATION, accepted: true });
      expect((await sendProof(ordinary.id, { file: file(jpeg("x")) })).status).toBe(400);
      const { draft } = await emergencyClaim();
      expect((await sendProof(draft.id, {})).status).toBe(400);
      await signedInAs(); // another student
      expect((await sendProof(draft.id, { file: file(jpeg("not mine")) })).status).toBe(404);
      setPrincipalResolver(async () => null);
      expect((await sendProof(draft.id, { file: file(jpeg("anonymous")) })).status).toBe(401);
    });
    it("a file that is too large is refused before it is read", async () => {
      await signedInAs();
      const { draft } = await emergencyClaim();
      expect((await sendProof(draft.id, { file: file(jpeg("x")) }, { "content-length": String(UPLOAD.maxBytes + 1_000_000) })).status).toBe(413);
    });
    it("an infected file is refused", async () => {
      await signedInAs();
      const { draft } = await emergencyClaim();
      const res = await sendProof(draft.id, { file: file(infectedJpeg()) });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("infected");
    });
  });
});
