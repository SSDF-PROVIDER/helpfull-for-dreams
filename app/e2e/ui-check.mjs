// Checkboxes and radio buttons are small by nature; what a person taps is their label row (".check label"), so that is what is measured.
// Real-browser checks: opens every page at phone and desktop size and runs the accessibility scan (axe, including colour
// contrast), checks for sideways scrolling and small tap targets, then tries the key flows and the installable-app behaviour.
// See e2e/README.md for how to run it.
import { chromium } from "playwright";
import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const OUT = process.env.E2E_OUT ?? "./e2e-out";
fs.mkdirSync(OUT + "/shots", { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.E2E_SESSION ?? "./e2e-out/session.json", "utf8"));
const base = process.env.E2E_BASE ?? "http://127.0.0.1:3300";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // a tiny real picture to upload
// Every upload needs its own bytes: the same file on a second claim is flagged as a duplicate.
const uniquePng = () => Buffer.concat([PNG, Buffer.from(String(Math.random()))]);
let firstBill = "", firstRef = ""; // the first claim made below, which a later flow reuses
const results = { pass: 0, fail: 0, lines: [] };
const ok = (cond, msg) => { cond ? results.pass++ : results.fail++; results.lines.push(`${cond ? "PASS" : "FAIL"}  ${msg}`); };

const b32 = (s) => { const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, v = 0; const out = []; for (const c of s) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
const totp = (secret) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000))); const h = crypto.createHmac("sha1", b32(secret)).update(c).digest(); const o = h[h.length - 1] & 15; return String(((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6).padStart(6, "0"); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const ctxFor = async (cookie, viewport) => {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: "en-IN", ...(viewport.width < 500 ? { hasTouch: true, isMobile: true } : {}) });
  if (cookie) await ctx.addCookies([{ name: "ssdf_session", value: S[cookie], url: base }]);
  return ctx;
};

const PAGES = [
  ["home", "/", null], ["staff-login", "/staff/login", null], ["student-login", "/student/login", null], ["student-signup", "/student/signup", null],
  ["student-fallback", "/student/signup/fallback", null], ["student-forgot", "/student/forgot", null], ["offline", "/offline", null], ["report", "/report/sometoken", null],
  ["staff-accept", "/staff/accept?token=abcdefghijklmnop", null],
  ["owner-home", "/staff", "ownerB"], ["owner-team", "/staff/owner/team", "ownerB"], ["owner-settings", "/staff/owner/settings", "ownerB"], ["owner-approvals", "/staff/approvals", "ownerB"], ["owner-audit", "/staff/audit", "ownerB"],
  ["admin-home", "/staff", "admin"], ["admin-students", `/staff/admin/students?studentId=${S.editStudentId}`, "admin"], ["admin-graduation", "/staff/admin/graduation", "admin"], ["admin-rolllist", "/staff/admin/rolllist", "admin"],
  ["admin-fallback", "/staff/admin/fallback", "admin"], ["admin-recovery", "/staff/admin/recovery", "admin"], ["admin-audit", "/staff/audit", "admin"],
  ["approver-agreement", "/staff/approver/agreement", "approver"],
  ["sponsor-tickets", "/staff/sponsor/tickets", "sponsor"],
  ["sponsor-reports", "/staff/reports", "sponsor"], ["sponsor-reports-approvers", "/staff/reports?report=approvers", "sponsor"], ["sponsor-reports-claims", "/staff/reports?report=claims", "sponsor"],
  ["sponsor-home", "/staff", "sponsor"], ["sponsor-categories", "/staff/sponsor/categories", "sponsor"], ["sponsor-category", `/staff/sponsor/categories/${S.categoryId}`, "sponsor"],
  ["student-tickets", "/student/tickets", "student"],
  ["student-home", "/student", "student"], ["student-claim-new", "/student/claims/new", "student"], ["student-claims", "/student/claims", "student"],
  // the sponsor's money area, approvers and rules; the student's profile, messages and returns
  ["sponsor-money", "/staff/sponsor/money", "sponsor"], ["sponsor-pay", "/staff/sponsor/money/pay", "sponsor"], ["sponsor-payments", "/staff/sponsor/money/payments", "sponsor"],
  ["sponsor-batches", "/staff/sponsor/money/batches", "sponsor"], ["sponsor-donations", "/staff/sponsor/money/donations", "sponsor"], ["sponsor-statements", "/staff/sponsor/money/statements", "sponsor"],
  ["sponsor-recovery", "/staff/sponsor/money/recovery", "sponsor"], ["sponsor-bank-checks", "/staff/sponsor/money/bank-checks", "sponsor"],
  ["sponsor-approvers", "/staff/sponsor/approvers", "sponsor"], ["sponsor-rules", "/staff/sponsor/rules", "sponsor"], ["sponsor-claims", "/staff/sponsor/claims", "sponsor"],
  ["student-profile", "/student/profile", "student"], ["student-notifications", "/student/notifications", "student"], ["student-returns", "/student/returns", "student"],
];

// ---------- interaction tests ----------
async function flow(name, fn) { try { await fn(); } catch (e) { ok(false, `${name}: ${String(e).split("\n")[0]}`); } }
const newPage = async (cookie, viewport = { width: 390, height: 800 }) => { const c = await ctxFor(cookie, viewport); const p = await c.newPage(); return { c, p }; };
/** The accessibility scan (axe, including colour contrast) on whatever the page shows right now. */
const scan = async (p, label) => {
  await p.addScriptTag({ content: axeSource });
  const v = await p.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } })).violations.map((x) => ({ id: x.id, n: x.nodes.length, sample: x.nodes[0]?.html.slice(0, 120) })));
  ok(v.length === 0, `${label}: no accessibility violations${v.length ? " -> " + JSON.stringify(v) : ""}`);
};
const text = (p, t, o = {}) => p.getByText(t, { exact: false, ...o });

await flow("staff sign in with an authenticator code", async () => {
  const { c, p } = await newPage(null);
  await p.goto(base + "/staff/login");
  await p.getByLabel("Email").fill(S.login.email);
  await p.getByLabel("Password").fill("correct horse battery staple");
  await p.getByLabel("Authenticator code").first().fill("000000");
  await p.getByRole("button", { name: "Sign in" }).click();
  await text(p, "Sign-in failed").first().waitFor({ timeout: 8000 });
  ok(true, "staff sign in: a wrong code shows a clear message");
  await new Promise((r) => setTimeout(r, 30500)); // a fresh code step
  await p.getByLabel("Authenticator code").first().fill(totp(S.login.secret));
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.waitForURL(base + "/staff", { timeout: 10000 });
  ok(await p.getByRole("heading", { name: "Welcome" }).isVisible(), "staff sign in: the right code opens the staff home");
  await p.screenshot({ path: OUT + "/shots/flow-staff-home-after-login.png", fullPage: true });
  await c.close();
});

await flow("owner approves a new sponsor and sees the invite link", async () => {
  const { c, p } = await newPage("ownerB");
  await p.goto(base + "/staff/approvals", { waitUntil: "networkidle" });
  const card = p.locator("article", { hasText: S.kavithaEmail }).first();
  ok(await card.isVisible(), "approvals: the request from the other owner is listed in plain words");
  await card.getByRole("button", { name: "Approve" }).click();
  await text(p, "Copy the link").first().waitFor({ timeout: 8000 });
  ok(await p.locator(".mono", { hasText: "/staff/accept?token=" }).first().isVisible(), "approvals: approving shows the one-time invite link");
  await p.screenshot({ path: OUT + "/shots/flow-owner-approved.png", fullPage: true });
  await c.close();
});

await flow("owner cannot approve their own request", async () => {
  const { c, p } = await newPage("ownerA");
  await p.goto(base + "/staff/approvals", { waitUntil: "networkidle" });
  ok((await p.locator("article", { hasText: S.kavithaEmail }).count()) === 0, "approvals: your own requests are not offered to you");
  await c.close();
});

await flow("a new student signs up with an ID card and is in at once, without an admin", async () => {
  const { c, p } = await newPage(null);
  const id = `NEW${Date.now() % 1e8}`, name = "NILA NEWCOMER", year = new Date().getFullYear() + 2;
  const { makeTestCard } = await import("./make-test-card.mjs");
  const card = await makeTestCard({ id, name, from: year - 4, to: year });
  await p.goto(base + "/student/signup", { waitUntil: "networkidle" });
  await p.getByLabel("Student ID").fill(id); await p.getByLabel("Full name").fill("Nila Newcomer");
  await p.getByLabel("Passing year").fill(String(year - 1)); // not the card's: accepted, and noted for the sponsor
  await p.getByLabel("ID card: front").setInputFiles({ name: "front.jpg", mimeType: "image/jpeg", buffer: card.front });
  await p.getByLabel("ID card: back").setInputFiles({ name: "back.jpg", mimeType: "image/jpeg", buffer: card.front });
  await p.getByLabel("Mobile number").fill("9876543210"); await p.getByLabel("Email").fill("mistyped@example.org");
  await p.getByLabel("Choose a password").fill("correct horse battery staple");
  const send = () => p.getByRole("button", { name: "Check my card and send a code" }).click();
  await send();
  await text(p, "does not look like the back").waitFor({ timeout: 60000 });
  ok(true, "sign-up: a picture that is not the back of the card is refused, and says so");
  await scan(p, "sign-up: the card is refused");
  await p.getByLabel("ID card: back").setInputFiles({ name: "back.jpg", mimeType: "image/jpeg", buffer: card.back }); await send();
  await text(p, "We sent a code to mistyped@example.org").waitFor({ timeout: 60000 });
  await scan(p, "sign-up: waiting for the code");
  await p.getByRole("button", { name: "Change my details" }).click();
  const email = `${id.toLowerCase()}@example.org`;
  ok((await p.getByLabel("Full name").inputValue()) === "Nila Newcomer", "sign-up: going back keeps what was typed");
  await p.getByLabel("Email").fill(email); await send();
  await text(p, `We sent a code to ${email}`).waitFor({ timeout: 60000 });
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import("pg");
    const db = new pg.Client(process.env.DATABASE_URL); await db.connect();
    const code = (await db.query("SELECT substring(body from '\\m[0-9]{6}\\M') AS c FROM fake_outbox WHERE channel = 'email' AND recipient = $1 ORDER BY id DESC LIMIT 1", [email])).rows[0].c;
    await db.end();
    await p.getByLabel("6-digit code").fill(code); await p.getByRole("button", { name: "Create my account" }).click();
    await p.waitForURL(/\/student$/, { timeout: 15000 });
    ok(true, "sign-up: the right code opens the account and signs the student in");
  }
  await c.close();
});

await flow("a proof still being virus-checked cannot be opened or approved", async () => {
  const { c, p } = await newPage("admin");
  await p.goto(base + "/staff/admin/fallback", { waitUntil: "networkidle" });
  const q = p.locator("article", { hasText: S.quarantineStudentId });
  ok(await text(q, "The file is being checked for viruses").first().isVisible(), "quarantine: the admin is told the file is being checked");
  ok((await q.getByRole("button", { name: "Show the proof" }).count()) === 0, "quarantine: there is no way to open the picture");
  ok((await q.getByRole("button", { name: /Approve: they can sign in/ }).count()) === 0, "quarantine: the sign-up cannot be approved yet");
  ok((await q.getByRole("button", { name: "Reject" }).count()) === 1, "quarantine: it can still be rejected");
  await p.screenshot({ path: OUT + "/shots/flow-admin-proof-checking.png", fullPage: true });
  await c.close();
});

await flow("admin views a proof and approves it", async () => {
  const { c, p } = await newPage("admin");
  await p.goto(base + "/staff/admin/fallback", { waitUntil: "networkidle" });
  const mine = p.locator("article", { hasText: S.fbStudentId });
  await mine.getByRole("button", { name: "Show the proof" }).click();
  const img = mine.getByRole("img", { name: "Proof uploaded by the student" });
  await img.waitFor({ timeout: 8000 });
  ok((await img.evaluate((el) => el.naturalWidth)) > 0, "proof: the picture really loads");
  await p.screenshot({ path: OUT + "/shots/flow-admin-proof.png", fullPage: true });
  p.once("dialog", (d) => d.accept());
  await mine.getByRole("button", { name: /Approve: they can sign in/ }).click();
  await text(p, "Approved.").first().waitFor({ timeout: 8000 });
  ok(true, "proof: approving shows a confirmation");
  await c.close();
});

await flow("admin saves graduation decisions", async () => {
  const { c, p } = await newPage("admin");
  await p.goto(base + "/staff/admin/graduation", { waitUntil: "networkidle" });
  const sel = p.getByLabel(/^Decision for/).first();
  await sel.selectOption("keep_active");
  await p.getByRole("button", { name: "Save decisions" }).click();
  await text(p, "Please say why", { exact: false }).first().waitFor({ timeout: 4000 }).catch(() => {});
  const reason = p.getByLabel(/^Reason for/).first();
  await reason.fill("two backlogs " + Date.now());
  await p.getByRole("button", { name: "Save decisions" }).click();
  await text(p, "Saved:").first().waitFor({ timeout: 8000 });
  ok(true, "graduation: keeping a student active with a reason is saved");
  await p.screenshot({ path: OUT + "/shots/flow-admin-graduation.png", fullPage: true });
  await c.close();
});

await flow("a sponsor adds a category and a second sponsor approves it", async () => {
  const name = "Laptop " + Date.now().toString(36);
  const a = await newPage("sponsor");
  await a.p.goto(base + "/staff/sponsor/categories", { waitUntil: "networkidle" });
  ok(await text(a.p, S.categoryName).first().isVisible(), "categories: the category already in force is listed with its amounts");
  await a.p.getByLabel(/^Name/).fill(name);
  await a.p.getByLabel("Group").fill("Equipment");
  await a.p.getByLabel("Min (₹)").fill("2000"); await a.p.getByLabel("Typical (₹)").fill("30000.5"); await a.p.getByLabel("Max (₹)").fill("40000"); // 30000.5 has paise: the browser must accept it
  await a.p.getByLabel("Why?").fill("cost survey 2026");
  await a.p.getByRole("button", { name: "Ask for approval" }).click();
  await text(a.p, "Sent. A second sponsor now has to approve it.").first().waitFor({ timeout: 8000 });
  ok(true, "categories: a proposal is sent and the category does not exist yet");
  await a.p.goto(base + "/staff/sponsor/categories", { waitUntil: "networkidle" });
  ok((await text(a.p, name).count()) === 0, "categories: not listed before the second sponsor approves");
  await a.p.goto(base + "/staff/approvals", { waitUntil: "networkidle" });
  ok((await text(a.p, name).count()) === 0, "categories: the sponsor who asked is not offered their own request");
  const b = await newPage("sponsor2");
  await b.p.goto(base + "/staff/approvals", { waitUntil: "networkidle" });
  ok(await text(b.p, name).first().isVisible(), "categories: the second sponsor sees the request in plain words");
  ok(await text(b.p, "₹2,000").first().isVisible(), "categories: with the amounts in rupees");
  ok(await text(b.p, "₹30,000.50").first().isVisible(), "categories: an amount with paise is accepted and shown exactly");
  await b.p.locator(".card", { hasText: name }).getByRole("button", { name: /^Approve/ }).click();
  await b.p.waitForTimeout(1200);
  await a.p.goto(base + "/staff/sponsor/categories", { waitUntil: "networkidle" });
  ok(await text(a.p, name).first().isVisible(), "categories: listed once approved");
  await a.p.screenshot({ path: OUT + "/shots/flow-sponsor-categories.png", fullPage: true });
  await a.c.close(); await b.c.close();
});

await flow("a sponsor retires a category from its page", async () => {
  const { c, p } = await newPage("sponsor");
  await p.goto(base + `/staff/sponsor/categories/${S.categoryId}`, { waitUntil: "networkidle" });
  ok(await text(p, "Version history").first().isVisible(), "category page: shows the version history");
  await p.getByRole("button", { name: "Ask to retire it" }).click();
  await p.getByLabel("Why?").last().fill("no longer funded");
  await p.getByRole("button", { name: "Send" }).click();
  await text(p, "Sent. A second sponsor now has to approve it.").first().waitFor({ timeout: 8000 });
  ok(true, "category page: retiring is sent for a second sponsor and the category stays open until then");
  await c.close();
});

await flow("a student makes a claim: category, details with paise, a bill, the declaration, submit", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + "/student", { waitUntil: "networkidle" });
  ok(await text(p, S.categoryName).first().isVisible(), "claim form: the home page lists the categories with how much can be claimed");
  ok(await p.locator("li", { hasText: S.categoryName }).getByText("₹3,000 left.").isVisible(), "claim form: and how much is left of each");
  await p.getByRole("link", { name: `Claim for ${S.categoryName}` }).click();
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor({ timeout: 8000 });
  await scan(p, "claim form step: kind of claim");
  await p.getByRole("button", { name: "Next" }).click();
  await text(p, "Choose the kind of claim.").first().waitFor({ timeout: 4000 });
  ok(true, "claim form: going on without choosing says what to do");
  await p.getByLabel("I have already paid").check();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "The details" }).waitFor({ timeout: 8000 });
  await p.getByLabel(/^What is this claim for/).fill("Textbooks for the semester");
  await p.getByLabel(/^Amount/).fill("1500.5"); // paise: the browser must accept it
  await p.getByLabel(/^Bill number/).fill((firstBill = "INV-" + Date.now().toString(36)));
  await p.getByLabel(/^Who sold it/).fill("College Store");
  await p.getByLabel(/^Date on the bill/).fill(new Date().toISOString().slice(0, 10));
  await scan(p, "claim form step: details");
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Your bill" }).waitFor({ timeout: 8000 });
  await text(p, "Your draft is kept until").first().waitFor({ timeout: 4000 });
  ok(true, "claim form: the draft is saved and says how long it is kept");
  await scan(p, "claim form step: bill");
  await p.getByRole("button", { name: "Next" }).click();
  ok(await p.getByRole("button", { name: "Submit the claim" }).isDisabled(), "claim form: submit is off while the bill is missing and the declaration is not accepted");
  ok(await text(p, "Your bill is missing.").first().isVisible(), "claim form: a missing bill is called out on the review step");
  await p.getByRole("button", { name: "Back" }).click();
  await p.getByLabel(/Photo or PDF of the bill/).setInputFiles({ name: "bill.png", mimeType: "image/png", buffer: uniquePng() });
  await p.getByRole("button", { name: "Upload" }).click();
  await text(p, "Added").first().waitFor({ timeout: 8000 });
  ok(true, "claim form: the bill is uploaded and shown");
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Check and send" }).waitFor({ timeout: 8000 });
  ok(await text(p, "₹1,500.5").first().isVisible(), "claim form: the review shows the amount with paise");
  ok(await p.getByRole("button", { name: "Submit the claim" }).isDisabled(), "claim form: submit stays off until the declaration is accepted");
  await scan(p, "claim form step: review and declaration");
  await p.getByLabel(/I have read this declaration/).check();
  await p.getByRole("button", { name: "Submit the claim" }).click();
  await p.waitForURL(base + "/student", { timeout: 8000 });
  await p.getByText("Waiting for an approver", { exact: true }).first().waitFor({ timeout: 8000 });
  ok(true, "claim form: after submitting, My claims shows the claim as waiting for an approver (above Typical, so a person decides)");
  firstRef = ((await p.getByRole("link", { name: /^Open SSDF-/ }).first().textContent()) ?? "").replace("Open ", "").trim();
  await p.screenshot({ path: OUT + "/shots/flow-claim-submitted.png", fullPage: true });
  await c.close();
});

await flow("an emergency claim is sent without its bill, and the proof follows from the claim page", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + `/student/claims/new?category=${S.emergencyCategoryId}`, { waitUntil: "networkidle" });
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor({ timeout: 8000 });
  await p.getByLabel("I have already paid").check();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "The details" }).waitFor({ timeout: 8000 });
  ok(await text(p, "What kind of emergency is it?").first().isVisible(), "emergency: the form asks which kind of emergency it is");
  ok((await p.getByLabel(/^Bill number/).count()) === 0, "emergency: it does not ask for a bill number, a seller or a bill date");
  ok(await text(p, "up to 7 days after you submit").first().isVisible(), "emergency: it says how long there is to send the proof");
  await scan(p, "claim form step: emergency details");
  await p.getByLabel("Medical").check();
  await p.getByLabel(/^What is this claim for/).fill("Hospital admission");
  await p.getByLabel(/^Amount/).fill("4000");
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Your documents" }).waitFor({ timeout: 8000 });
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Check and send" }).waitFor({ timeout: 8000 });
  ok((await text(p, "Your bill is missing.").count()) === 0, "emergency: a missing bill is not called out");
  await p.getByLabel(/I have read this declaration/).check();
  await p.getByRole("button", { name: "Submit the claim" }).click();
  await p.waitForURL(base + "/student", { timeout: 8000 });
  const row = p.locator("li", { hasText: S.emergencyCategoryName });
  ok(await row.getByText("Waiting for an approver").isVisible(), "emergency: submitted without the bill, and waiting for a person (never automatic)");
  await row.getByRole("link", { name: /^Open SSDF-/ }).click();
  await p.getByRole("heading", { name: /^Claim SSDF-/ }).waitFor({ timeout: 8000 });
  ok(await text(p, "Please send your proof by").first().isVisible(), "emergency: the claim page says by when to send the proof");
  await scan(p, "claim detail: an emergency claim waiting for proof");
  await p.getByLabel(/Photo or PDF of your proof/).setInputFiles({ name: "report.png", mimeType: "image/png", buffer: uniquePng() });
  await p.getByRole("button", { name: "Send proof" }).click();
  await text(p, "We have your proof.").first().waitFor({ timeout: 8000 });
  ok(true, "emergency: after sending, the page says the proof was received");
  await scan(p, "claim detail: an emergency claim with its proof");
  await c.close();
});

await flow("an approver must accept the confidentiality agreement before anything else", async () => {
  const { c, p } = await newPage("approver");
  await p.goto(base + "/staff", { waitUntil: "networkidle" });
  ok(p.url().endsWith("/staff/approver/agreement"), "approver: the first page is the agreement, not the home page");
  ok(await text(p, "What you agree to").first().isVisible(), "approver: the agreement words are shown");
  await p.goto(base + "/staff/audit", { waitUntil: "networkidle" });
  ok(p.url().endsWith("/staff/approver/agreement"), "approver: other staff pages send them back to the agreement");
  await scan(p, "approver agreement");
  await p.getByRole("button", { name: "I accept" }).click();
  await text(p, "Please read the agreement and tick that you accept it.").first().waitFor({ timeout: 4000 });
  ok(true, "approver: accepting without ticking the box says what to do");
  await p.getByLabel(/I have read this agreement and I accept it/).check();
  await p.getByRole("button", { name: "I accept" }).click();
  await p.waitForURL(base + "/staff", { timeout: 8000 });
  ok(true, "approver: after accepting they go on to their home page");
  await p.goto(base + "/staff/approver/agreement", { waitUntil: "networkidle" });
  ok(await text(p, "You accepted this agreement on").first().isVisible(), "approver: the agreement page now shows when they accepted");
  ok((await p.getByRole("button", { name: "I accept" }).count()) === 0, "approver: there is nothing left to accept");
  await p.goto(base + "/staff/audit", { waitUntil: "networkidle" });
  ok(p.url().endsWith("/staff/audit"), "approver: other staff pages now open");
  await c.close();
});

await flow("a student writes to the approver and asks the fund for help, and a sponsor answers", async () => {
  const s = await newPage("student");
  await s.p.goto(base + "/student/claims", { waitUntil: "networkidle" });
  await s.p.getByRole("link", { name: `Open ${firstRef}` }).click();
  await s.p.getByRole("heading", { name: /^Claim SSDF-/ }).waitFor({ timeout: 8000 });
  ok(await text(s.p, "Messages").first().isVisible(), "messages: the claim page has a conversation with the approver");
  await s.p.getByLabel("Your message").first().fill("Is anything missing from my bill?");
  await s.p.getByRole("button", { name: "Send message" }).click();
  await text(s.p, "Is anything missing from my bill?").first().waitFor({ timeout: 8000 });
  ok(true, "messages: what the student wrote appears in the conversation");
  await s.p.getByText("Ask for help", { exact: true }).click();
  await s.p.getByLabel("What do you need help with?").fill("I do not know what happens next.");
  await scan(s.p, "claim detail: messages and help");
  await s.p.getByRole("button", { name: "Send request" }).click();
  await s.p.getByRole("link", { name: "See your help request" }).waitFor({ timeout: 8000 });
  ok(true, "help: the request is sent and the claim page now points to it");
  await s.p.goto(base + "/student/tickets", { waitUntil: "networkidle" });
  ok(await s.p.locator("tr", { hasText: firstRef }).getByText("Waiting for the fund").isVisible(), "help: My help requests lists it as waiting for the fund");
  await scan(s.p, "student help requests");
  const a = await newPage("sponsor");
  await a.p.goto(base + "/staff/sponsor/tickets", { waitUntil: "networkidle" });
  const row = a.p.locator("tr", { hasText: firstRef });
  ok(await row.getByText("Waiting").isVisible(), "help: the sponsor sees the request, with when an answer is due");
  await row.getByRole("link", { name: `Open ${firstRef}` }).click();
  await text(a.p, "I do not know what happens next.").first().waitFor({ timeout: 8000 });
  ok(true, "help: the sponsor reads what the student wrote");
  await a.p.getByLabel("Your reply").fill("We are looking at your claim and will tell you soon.");
  await scan(a.p, "sponsor help request");
  await a.p.getByRole("button", { name: "Send reply" }).click();
  await text(a.p, "We are looking at your claim and will tell you soon.").first().waitFor({ timeout: 8000 });
  ok(true, "help: the sponsor's reply appears");
  await s.p.goto(base + "/student/tickets", { waitUntil: "networkidle" });
  ok(await s.p.locator("tr", { hasText: firstRef }).getByText("Answered").isVisible(), "help: the student sees that it has been answered");
  await s.p.getByRole("link", { name: `Open ${firstRef}` }).click();
  await text(s.p, "We are looking at your claim and will tell you soon.").first().waitFor({ timeout: 8000 });
  ok(true, "help: and can read the answer");
  await a.p.goto(base + "/staff/sponsor/tickets", { waitUntil: "networkidle" });
  await a.p.locator("tr", { hasText: firstRef }).getByRole("link").click();
  a.p.once("dialog", (d) => d.accept());
  await a.p.getByRole("button", { name: "Close this request" }).click();
  await text(a.p, "This request is closed.").first().waitFor({ timeout: 8000 });
  ok(true, "help: the sponsor can close it");
  await s.c.close(); await a.c.close();
});

await flow("a bill used on an earlier claim flags the new one, and the student is told only that it is being checked", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + `/student/claims/new?category=${S.fraudCategoryId}`, { waitUntil: "networkidle" });
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor({ timeout: 8000 });
  await p.getByLabel("I have already paid").check();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByLabel(/^What is this claim for/).fill("The same bill again");
  await p.getByLabel(/^Amount/).fill("1500.5");
  await p.getByLabel(/^Bill number/).fill(firstBill.toLowerCase().replace("-", " ")); // written differently: capitals and punctuation do not matter
  await p.getByLabel(/^Who sold it/).fill("college store.");
  await p.getByLabel(/^Date on the bill/).fill(new Date().toISOString().slice(0, 10));
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Your documents" }).waitFor({ timeout: 8000 });
  await p.getByLabel(/Photo or PDF of the bill/).setInputFiles({ name: "other.png", mimeType: "image/png", buffer: uniquePng() }); // a different file: the match is on the bill details
  await p.getByRole("button", { name: "Upload" }).click();
  await text(p, "Added").first().waitFor({ timeout: 8000 });
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByLabel(/I have read this declaration/).check();
  await p.getByRole("button", { name: "Submit the claim" }).click();
  await p.waitForURL(base + "/student", { timeout: 8000 });
  const row = p.locator("li", { hasText: S.fraudCategoryName });
  ok(await row.getByText("Being checked").isVisible(), "fraud: the repeated bill puts the claim under 'Being checked'");
  await row.getByRole("link", { name: /^Open SSDF-/ }).click();
  await p.getByRole("heading", { name: /^Claim SSDF-/ }).waitFor({ timeout: 8000 });
  ok(firstRef.startsWith("SSDF-") && !(await p.content()).includes(firstRef), "fraud: the claim page says nothing about the earlier claim it matched");
  await scan(p, "claim detail: a claim being checked");
  await c.close();
});

await flow("a student leaves a draft and carries on later", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + `/student/claims/new?category=${S.categoryId}`, { waitUntil: "networkidle" });
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor({ timeout: 8000 });
  await p.getByLabel(/I have not paid yet/).check();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByLabel(/^What is this claim for/).fill("Hostel fee for the next term");
  await p.getByLabel(/^Amount/).fill("2000");
  await p.getByRole("button", { name: "Add an item" }).click();
  await p.getByLabel("Item 1").fill("Hostel fee"); await p.getByLabel(/^Price 1/).fill("1250.75");
  ok(await p.getByLabel(/^Amount/).inputValue() === "1250.75", "claim form: with items, the amount becomes their total");
  await p.getByRole("button", { name: "Save the draft and leave" }).click();
  await p.waitForURL(base + "/student", { timeout: 8000 });
  const draft = p.getByRole("link", { name: /^Continue SSDF-/ }).first();
  ok(await draft.isVisible(), "claim form: a draft shows in My claims with a Continue link");
  await draft.click();
  await p.getByRole("heading", { name: "The details" }).waitFor({ timeout: 8000 });
  ok((await p.getByLabel(/^What is this claim for/).inputValue()) === "Hostel fee for the next term", "claim form: carrying on shows what was saved");
  ok((await p.getByLabel("Item 1").inputValue()) === "Hostel fee", "claim form: the items are kept too");
  await scan(p, "claim form: a continued draft");
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Check and send" }).waitFor({ timeout: 8000 });
  await p.getByLabel(/I have read this declaration/).check();
  await p.getByRole("button", { name: "Submit the claim" }).click();
  await p.waitForURL(base + "/student", { timeout: 8000 });
  ok(await p.getByRole("link", { name: /^Open SSDF-/ }).count() >= 2, "claim form: the advance is submitted too (an open advance, bill not yet verified)");
  await c.close();
});

await flow("a second advance is blocked while the first has no verified bill, and the form says why", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + `/student/claims/new?category=${S.categoryId}`, { waitUntil: "networkidle" });
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor({ timeout: 8000 });
  ok(await p.getByLabel(/I have not paid yet/).isDisabled(), "blocked: the advance option is switched off");
  ok(await p.getByLabel("I have already paid").isEnabled(), "blocked: the other kinds of claim still work");
  ok(await text(p, "You already have an advance").first().isVisible(), "blocked: and it says which advance is in the way");
  await scan(p, "claim form: a blocked kind of claim");
  await c.close();
});

await flow("a student claims for a course paid in two parts, and cannot start a second course", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + `/student/claims/new?category=${S.courseCategoryId}`, { waitUntil: "networkidle" });
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor({ timeout: 8000 });
  ok(await text(p, "A sponsor decides every course claim.").first().isVisible(), "course: the terms are explained before choosing");
  await p.getByLabel("Pay for a course in two parts").check();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByLabel(/^What is this claim for/).fill("Certificate course in data entry");
  await p.getByLabel(/^Amount/).fill("4000");
  await p.getByLabel(/^Date the course ends/).fill(new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10)); // a few months from today
  await scan(p, "claim form: a course");
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Check and send" }).waitFor({ timeout: 8000 });
  ok(await text(p, "is paid after approval, the rest after your completion certificate").first().isVisible(), "course: the review shows the two-part terms");
  await p.getByLabel(/I have read this declaration/).check();
  await p.getByRole("button", { name: "Submit the claim" }).click();
  await p.waitForURL(base + "/student", { timeout: 8000 });
  await p.goto(base + `/student/claims/new?category=${S.courseCategoryId}`, { waitUntil: "networkidle" });
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor({ timeout: 8000 });
  ok(await p.getByLabel("Pay for a course in two parts").isDisabled(), "course: a second course is switched off while the first is unfinished");
  ok(await text(p, "You already have a course").first().isVisible(), "course: and says which one is in the way");
  ok(await p.getByLabel("I have already paid").isEnabled(), "course: paying the fee yourself and claiming it back is still possible");
  await c.close();
});

await flow("a sponsor decides the course claim: it is marked as a course, they see the terms, and the student sees it approved", async () => {
  const a = await newPage("sponsor");
  await a.p.goto(base + "/staff/sponsor/claims", { waitUntil: "networkidle" });
  const row = a.p.locator("tr", { hasText: S.courseCategoryName });
  ok(await row.getByText("Course", { exact: true }).isVisible(), "course decision: the sponsors' queue marks it as a course");
  await row.getByRole("link", { name: /^SSDF-/ }).click();
  await text(a.p, "A course claim: you decide it").first().waitFor({ timeout: 8000 });
  ok(await text(a.p, "paid in two parts").first().isVisible(), "course decision: the page explains the two parts and when a second sponsor is needed");
  ok(await text(a.p, "a different sponsor has to confirm it").first().isVisible(), "course decision: and that a second sponsor is needed only above the second-approval amount");
  await scan(a.p, "course claim review");
  await a.p.getByRole("button", { name: "Approve ₹4,000" }).click();
  await a.p.waitForURL(base + "/staff/sponsor/claims", { timeout: 8000 });
  ok((await a.p.locator("tr", { hasText: S.courseCategoryName }).count()) === 0, "course decision: an approval within the amount is final, so it leaves the queue");
  const s = await newPage("student");
  await s.p.goto(base + "/student", { waitUntil: "networkidle" });
  ok(await s.p.locator("li", { hasText: S.courseCategoryName }).filter({ hasText: /Approved|Ready to pay|Waiting for funds/ }).first().isVisible(), "course decision: the student sees the claim approved");
  await a.c.close(); await s.c.close();
});

await flow("a submitted claim shows its history, documents and declaration, and can be cancelled", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + "/student/claims", { waitUntil: "networkidle" });
  await scan(p, "my claims list");
  const first = p.getByRole("link", { name: /^Open SSDF-/ }).last();
  await first.click();
  await p.getByRole("heading", { name: /^Claim SSDF-/ }).waitFor({ timeout: 8000 });
  ok(await p.getByRole("table", { name: "What happened" }).isVisible() || (await p.getByText("What happened").count()) > 0, "claim detail: shows what happened to the claim");
  ok(await text(p, "You accepted this on").first().isVisible(), "claim detail: shows when the declaration was accepted");
  await scan(p, "claim detail");
  p.on("dialog", (d) => d.accept()); // the button asks "Cancel this claim?" first
  await p.getByRole("button", { name: "Cancel this claim" }).click();
  await p.getByLabel(/^Why are you cancelling/).fill("changed my mind");
  await p.getByRole("button", { name: "Send", exact: true }).click(); // exact: the page also has "Send message" and "Send request"
  await text(p, "The claim was cancelled.").first().waitFor({ timeout: 8000 });
  ok(true, "claim detail: the claim can be cancelled and says so");
  await c.close();
});

await flow("the whole claim on a slow phone (3G, CPU four times slower) is done in under three minutes", async () => {
  const { c, p } = await newPage("student");
  const url = base + `/student/claims/new?category=${S.categoryId}`;
  const fastStart = Date.now();
  await p.goto(url, { waitUntil: "load" });
  const fastLoad = Date.now() - fastStart; // the same page with no slowing down, to prove the slowing down below really happens
  const cdp = await c.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }); // "regular 3G"
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  p.setDefaultTimeout(60000);
  const started = Date.now();
  await p.goto(url, { waitUntil: "load" });
  const slowLoad = Date.now() - started;
  ok(slowLoad > fastLoad, `speed: the throttling is real: the claim page loads in ${slowLoad} ms on the slow phone against ${fastLoad} ms unthrottled`);
  await p.getByRole("heading", { name: "Which kind of claim?" }).waitFor();
  await p.getByLabel("I have already paid").check();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByLabel(/^What is this claim for/).fill("Notebooks and pens");
  await p.getByLabel(/^Amount/).fill("200");
  await p.getByLabel(/^Bill number/).fill("SLOW-" + Date.now().toString(36));
  await p.getByLabel(/^Who sold it/).fill("Stationery shop");
  await p.getByLabel(/^Date on the bill/).fill(new Date().toISOString().slice(0, 10));
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("heading", { name: "Your documents" }).waitFor();
  await p.getByLabel(/Photo or PDF of the bill/).setInputFiles({ name: "bill.png", mimeType: "image/png", buffer: uniquePng() });
  await p.getByRole("button", { name: "Upload" }).click();
  await text(p, "Added").first().waitFor();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByLabel(/I have read this declaration/).check();
  await p.getByRole("button", { name: "Submit the claim" }).click();
  await p.waitForURL(base + "/student");
  // ₹200 is within Typical with its bill, so it is approved automatically and handed to the funds step.
  const row = p.locator("li", { hasText: S.categoryName }).filter({ hasText: /Approved|Ready to pay/ });
  ok((await row.count()) > 0, "routing: a small claim with its bill is approved automatically, and says so");
  const seconds = (Date.now() - started) / 1000;
  console.log(`SLOW-PHONE: the whole claim took ${seconds.toFixed(1)} seconds on emulated 3G with a CPU four times slower (typing is instant here; a person takes longer)`);
  ok(seconds < 180, `speed: the claim path takes ${seconds.toFixed(1)} s of waiting on a slow phone, well under the 3-minute target (typing time not included)`);
  await c.close();
});

await flow("student sees messages and marks one read", async () => {
  const { c, p } = await newPage("student");
  await p.goto(base + "/student", { waitUntil: "networkidle" });
  const n = await p.getByRole("button", { name: "Mark as read" }).count();
  ok(n > 0, "student: unread messages are shown with a Mark-as-read button");
  await p.getByRole("button", { name: "Mark as read" }).first().click();
  await p.waitForTimeout(800);
  ok((await p.getByRole("button", { name: "Mark as read" }).count()) === n - 1, "student: marking one read removes its button");
  await c.close();
});

await flow("admin edits a student, and cannot touch contact details", async () => {
  const { c, p } = await newPage("admin");
  await p.goto(base + `/staff/admin/students?studentId=${S.editStudentId}`, { waitUntil: "networkidle" });
  ok(await text(p, "You cannot see or change these").first().isVisible(), "students: contact and bank details are clearly off limits");
  await p.getByLabel("Status", { exact: true }).selectOption("suspended");
  await p.getByRole("button", { name: "Save the change" }).click();
  await p.waitForTimeout(500);
  ok((await p.getByRole("alert").count()) > 0 || (await text(p, "Please say why").count()) > 0 || (await p.locator(":invalid").count()) > 0, "students: a change without a reason is refused");
  await p.getByLabel("Why are you changing this?").fill("complaint under review");
  await p.getByRole("button", { name: "Save the change" }).click();
  await text(p, "Saved.").first().waitFor({ timeout: 8000 });
  ok(true, "students: a change with a reason is saved");
  await p.screenshot({ path: OUT + "/shots/flow-admin-student-saved.png", fullPage: true });
  await c.close();
});

await flow("the app is installable and works offline", async () => {
  const { c, p } = await newPage(null);
  await p.goto(base + "/", { waitUntil: "networkidle" });
  const manifestHref = await p.locator('link[rel="manifest"]').getAttribute("href");
  ok(!!manifestHref, "install: the page links a manifest");
  const m = await (await p.request.get(base + manifestHref)).json();
  ok(m.display === "standalone" && m.start_url === "/" && m.name && m.short_name, "install: the manifest has name, start page and standalone display");
  ok(m.icons.some((i) => i.sizes === "192x192") && m.icons.some((i) => i.sizes === "512x512") && m.icons.some((i) => i.purpose === "maskable"), "install: 192, 512 and maskable icons are declared");
  for (const i of m.icons) ok((await p.request.get(base + i.src)).status() === 200, `install: icon ${i.src} is served`);
  ok((await p.locator('meta[name="theme-color"]').count()) === 1 && (await p.locator('meta[name="viewport"]').getAttribute("content")).includes("width=device-width"), "install: theme colour and mobile viewport are set");
  await p.evaluate(async () => { await navigator.serviceWorker.ready; });
  const sw = await p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return { scope: r?.scope, active: !!r?.active }; });
  ok(sw.active && sw.scope === base + "/", "install: the service worker is active for the whole app");
  await p.reload({ waitUntil: "networkidle" }); // now controlled by the worker
  await c.setOffline(true);
  await p.goto(base + "/student/login").catch(() => {});
  ok(await p.getByRole("heading", { name: "Offline" }).isVisible().catch(() => false), "offline: with no connection the offline page is shown");
  await p.screenshot({ path: OUT + "/shots/flow-offline.png" });
  await c.setOffline(false);
  const cached = await p.evaluate(async () => (await (await caches.open("ssdf-static-v1")).keys()).map((r) => new URL(r.url).pathname));
  ok(!cached.some((x) => x.startsWith("/api/") || x.startsWith("/staff") || x.startsWith("/student")), `offline: nothing private is cached (${cached.length} files, none are API or account pages)`);
  await c.close();
});

const report = [];
for (const [vpName, viewport] of [["phone", { width: 360, height: 640 }], ["tablet", { width: 800, height: 1000 }], ["desktop", { width: 1280, height: 800 }]]) {
  for (const [name, path, who] of PAGES) {
    const ctx = await ctxFor(who, viewport);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const res = await page.goto(base + path, { waitUntil: "networkidle" });
    await page.screenshot({ path: `${OUT}/shots/${vpName}-${name}.png`, fullPage: true });
    await page.addScriptTag({ content: axeSource });
    const axe = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } })).violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, n: v.nodes.length, sample: v.nodes[0]?.html.slice(0, 140) })));
    const facts = await page.evaluate(() => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
      const small = [...document.querySelectorAll("a[href], button, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea, summary, .check label")].filter(vis).filter((el) => { const r = el.getBoundingClientRect(); return r.height < 44 && !(el.tagName === "A" && el.closest("p, li") && getComputedStyle(el).display === "inline"); })
        .map((el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)} "${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 30)}"`);
      return { overflow: document.documentElement.scrollWidth - window.innerWidth, h1: document.querySelectorAll("h1").length, title: document.title, lang: document.documentElement.lang, main: !!document.querySelector("main"), small };
    });
    report.push({ vp: vpName, name, status: res.status(), axe, facts, errors });
    await ctx.close();
  }
}
for (const r of report) {
  ok(r.status === 200, `${r.vp}/${r.name}: loads (HTTP ${r.status})`);
  ok(r.axe.length === 0, `${r.vp}/${r.name}: no accessibility violations${r.axe.length ? " -> " + JSON.stringify(r.axe) : ""}`);
  ok(r.facts.overflow <= 1, `${r.vp}/${r.name}: no sideways scrolling (${r.facts.overflow}px over)`);
  ok(r.facts.h1 === 1 && r.facts.title.length > 0 && r.facts.lang === "en" && r.facts.main, `${r.vp}/${r.name}: one heading, a title, language set, a main area`);
  ok(r.errors.length === 0, `${r.vp}/${r.name}: no browser errors${r.errors.length ? " -> " + r.errors.join(" | ") : ""}`);
  if (r.vp === "phone") ok(r.facts.small.length === 0, `phone/${r.name}: every control is at least 44px tall${r.facts.small.length ? " -> " + r.facts.small.join("; ") : ""}`);
}

fs.writeFileSync(OUT + "/results.json", JSON.stringify(results.lines));
console.log(results.lines.filter((l) => l.startsWith("FAIL")).join("\n") || "(no failures)");
console.log(`\nALL CHECKS: ${results.pass} passed, ${results.fail} failed of ${results.pass + results.fail}`);
await browser.close();
