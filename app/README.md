# SSDF app (plan v0)

Next.js (App Router, TypeScript) on a normal Node server, with PostgreSQL. See `plan-v0/ssdf-plan-v0.md` section 15.

## Run locally
```bash
docker compose up --build        # app on :3000, PostgreSQL on :5432 (podman compose works too)
docker compose exec app node scripts/migrate.mjs
curl localhost:3000/api/health   # {"status":"ok"}
```
Or without Docker: copy `.env.example` to `.env`, start a PostgreSQL, then `npm install && npm run migrate && npm run dev`.

## Commands (in `app/`)
| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests (Vitest) |
| `npm run migrate` | Applies `db/migrations/*.sql` in order, once each, in a transaction |
| `npm run build` | Production build (standalone server) |

## Foundations built so far (Phase 1)
| Area | Where | Issue |
|---|---|---|
| Encrypted personal-data store, one key per person, blind lookup | `src/lib/crypto.ts`, `src/lib/personal-data.ts`, migration 0002 | #17 |
| Roles, permission matrix, route guard | `src/lib/permissions.ts`, `src/lib/authz.ts`, `src/lib/users.ts`, migration 0003 | #18 |
| Write-once hash-chained audit log | `src/lib/audit.ts`, migration 0004 | #24 |
| Roll-list import; student sign-up, sign-in, password reset | `src/lib/roll-list.ts`, `student-auth.ts`, `identity.ts`, `delivery.ts`, `src/app/api/admin/rolllist/*`, `src/app/api/auth/student/*`, migration 0006 | #21, #20 |
| Fallback sign-up; contact change and lost-phone recovery | `src/lib/fallback.ts`, `contact.ts`, `otp.ts`, `src/app/api/admin/fallback/*`, `src/app/api/admin/recovery/*`, `src/app/api/account/contact/*`, migrations 0007 and 0008 | #93, #22 |
| Two-person actions; reference numbers; versioned settings | `src/lib/two-person.ts`, `references.ts`, `settings.ts`, `src/app/api/settings/*`, migrations 0009 to 0011 | #23, #25, #26 |
| Scheduled jobs; notifications | `src/lib/jobs.ts`, `job-registry.ts`, `time.ts`, `notifications.ts`, `notification-templates.ts`, `delivery.ts`, `scripts/worker.ts`, migrations 0012 and 0013 | #27, #28 |
| Student lifecycle: graduation, claim window, expiry | `src/lib/lifecycle.ts`, `src/app/api/admin/graduation/*`, `src/app/api/student/status`, migration 0014 | #31 |
| Categories and category versions (sponsor screens) | `src/lib/categories.ts`, `src/lib/money.ts`, `src/app/staff/sponsor/categories/`, `db/migrations/0015_categories.sql` | #34 |
| Design system, PWA shell, owner and admin screens | `src/components/*`, `src/app/**/page.tsx`, `src/app/manifest.ts`, `public/sw.js`, `src/lib/staff-admin.ts`, `students-admin.ts`, `e2e/` | #16, #29, #30 |
| File upload, virus scan and document versions | `src/lib/documents.ts`, `file-check.ts`, `virus-scan.ts`, `upload-limits.ts`, migration 0016 | #33 |
| Staff sign-in: invite, password, authenticator (TOTP), sessions, lockout, rate limit, step-up | `src/lib/staff-auth.ts`, `sessions.ts`, `password.ts`, `totp.ts`, `src/app/api/auth/*`, migration 0005 | #19 |

Rules for new code: wrap every API route in `withPermission(...)` (a test fails otherwise); call `appendAudit` inside the same transaction as the write it describes; never put personal values in logs or audit rows in clear (pass them as `changes` so they are encrypted).

Tests that touch the database need `APP_ENV=test` and a migrated database (`npm run migrate` first); they are skipped otherwise.

## Staff sign-in (issue #19)
- **Invite-only.** Setup: `invite/accept` (choose a password, get the authenticator secret) then `invite/confirm` (enter a code). Roles are granted only after the code is confirmed.
- **Sign in needs password AND authenticator code.** Every failure gets the same answer. 5 failures lock the account for 15 minutes; 20 failures from one address in 15 minutes blocks that address. A code cannot be used twice.
- **Sessions:** HttpOnly, SameSite=Lax, Secure in production; 30 minutes idle, 12 hours absolute.
- **Step-up:** signing in counts as a fresh check; after 10 minutes sensitive routes answer 403 `step_up_required` until `POST /api/auth/step-up` with a new code. Use `withPermission(action, handler, { stepUp: true })`.
- **First owner:** run once from a shell with the app's settings: `npm run bootstrap-owner -- "Full Name" email owner,sponsor`. It prints a one-time token (needs the dev tools, so run it from a checkout or the build stage, not the slim runtime image).
- Not built yet: the sign-in screens and the owner's screen for inviting staff (#29), sending the invite by email, and student sign-in (#20).

## Roll list and student sign-up (issues #21 and #20)
- **Roll-list import (admin):** `POST /api/admin/rolllist/preview` with the CSV as the request body, then `POST /api/admin/rolllist/confirm {batchId, reason?}`. Columns: `student_id`, `name`, `passing_year` (required) and `dob` / `admission_number` (the second secret), `mobile`, `email` (optional). The preview applies nothing and lists every row that cannot be used; confirm creates or updates students and audits each change. A changed passing year needs a reason. The staged file is encrypted and removed after confirm; reports and audit rows never hold student details in clear.
- **Student sign-up:** `signup/start` (student ID, name, passing year, second secret, mobile, optional email, password) checks the roll list, sends one code by SMS and email, then `signup/verify` makes the account ACTIVE immediately. Any wrong detail gives the same `not_matched` answer and sends nothing. Passing year is stored from the roll list. A student whose row has no second secret cannot sign up automatically.
- **Student sign-in:** student ID + password, 5 failures lock for 15 minutes. **Forgot password:** `forgot/start` and `forgot/reset` with a code by SMS and email; a reset ends all sessions.
- **Delivery:** development and staging write messages to the `fake_outbox` table. A real SMS (TRAI DLT) and email provider is not wired yet (issue #28), so production sign-up and password reset cannot send codes until it is.
- Not built yet: the fallback upload for students who do not match (#93), lost or changed phone (#22), and the screens.

## Fallback sign-up and contact changes (issues #93 and #22)
- **Fallback sign-up (#93):** a student who does not match the roll list sends the details plus a JPEG, PNG or PDF proof (ID card, marksheet, fee receipt or bonafide) to `POST /api/auth/student/fallback/start` (multipart), confirms their mobile with a code (`.../verify`), and only then appears in the admin queue (`GET /api/admin/fallback`, which also shows what the roll list says for that ID). The admin opens the image (`.../[id]/image`, only while pending, every view audited) and approves or rejects with a reason (`.../[id]/decision`). Approve makes the account ACTIVE at once. A rejected student sees the reason at `.../status` and can resubmit (`.../resubmit`) up to 3 times; the fourth is refused with "contact the fund". Images are encrypted and deleted 90 days after the decision. Virus scanning is not built yet (Phase 2 upload issue).
- **Contact changes (#22):** `POST /api/account/contact/change` then `.../verify` (a code to the NEW mobile or email) starts a 48 hour wait and alerts the OLD mobile and email with a report link; `POST /api/account/contact/report` ("Not you?") cancels it, signs the account out and forces a password reset. The database itself refuses any other edit or delete of a verified mobile or email (migration 0008), so no screen can change them.
- **Lost phone:** `POST /api/auth/student/recovery/request` (always answers the same) puts the student in an admin queue (`GET /api/admin/recovery`, no contact details shown); the admin approves after checking identity in person (`.../[id]/decision` with `identityChecked: true`), which starts the 48 hour wait and alerts the old contacts. After 48 hours the new number is used, everyone is signed out, and the student sets a new password with "Forgot password".
- **Due jobs:** The worker (below) applies changes and recoveries whose 48 hours are over and deletes old proof images; `npm run jobs:once` does the same once, for cron or a manual catch-up.

## Two-person rule, reference numbers and versioned settings (issues #23, #25, #26)
- **Two-person actions (`src/lib/two-person.ts`):** `requestAction` (one person asks) then `approveAndExecute` (a DIFFERENT person approves and the action runs in the same transaction, once). "Different" is the person id, so two roles or two accounts on one person count once, and the database also refuses an approval by the person who asked. Kinds are listed in `KINDS` (create sponsor/admin, approver create/limit/deactivate, rules change, daily limit, write-off, refund, reconciliation sign-off, resume payments); a test keeps them in step with the permission matrix. For "the confirmer is not the person who recorded it" use `assertDistinctPersons`. Requests expire after 7 days.
- **Reference numbers (`src/lib/references.ts`):** `nextReference(db, kind)` inside the transaction that stores the record gives SSDF-2026-000123, PAY-, TOP-, RET-, WO-. One counter per kind and Indian calendar year; the database refuses any counter going down or being deleted.
- **Versioned settings (`src/lib/settings.ts`):** every plan default (money in paise) is in a catalogue with limits. A sponsor proposes (`POST /api/settings/propose`), a different sponsor approves (`POST /api/settings/{id}/approve`), and that creates a new immutable version. A claim stores `stampRuleVersion(db)` when submitted and is always judged by `ruleSetVersion(db, thatVersion)`, so changing a cap never touches claims in flight.

## Scheduled jobs and notifications (issues #27 and #28)
- **Worker:** `npm run worker` (docker compose starts one beside the app) runs every job that is due, every 15 seconds, and sends queued notifications on each pass. `npm run jobs:once` runs what is due once and exits. Jobs are listed in `src/lib/job-registry.ts`; a job does "everything due as of now", so a second run changes nothing. One row per job and schedule slot is kept in `job_runs`: a slot never runs twice (even with several workers), missed slots after downtime run once (or one by one for jobs that need it) and the skipped ones stay visible, a failed run is retried up to 5 times, and a run stuck mid-way is taken again after 10 minutes. Schedules are on India time. Feature issues add their jobs to the registry.
- **Time helpers (`src/lib/time.ts`):** deadlines and quiet hours use the Indian calendar: `deadlineAfterDays(from, 14)` ends at midnight India time, not 5:30 AM. Instants are stored as `timestamptz`.
- **Notifications:** `notify(db, {personId, template, vars})` inside the transaction that does the work: it creates the in-app message and queues email then SMS, so nothing is sent for work that rolled back. SMS only for OTPs, payments, blocks, Emergency and account security. Reminders wait out quiet hours (9 PM to 8 AM). Contact details are looked up when sending and never stored with the message. Failed deliveries are retried (5, 10, 20, 40 minutes), then marked failed. Every message is defined in `src/lib/notification-templates.ts`; `npm run dlt-templates -- --md` prints the SMS list for TRAI DLT, and a test keeps `plan-v0/phase-0/sms-dlt-templates.md` identical to the code. Inbox routes: `GET /api/notifications`, `POST /api/notifications/{id}/read`. `recordConsent` / `latestConsent` keep what a person agreed to and which version.
- **Providers:** email is real when `SMTP_URL` is set (any SMTP server; optional `EMAIL_FROM`). A real SMS provider needs the TRAI DLT registration and a vendor, so production cannot send SMS yet and one-time codes go by email; put the registered ids in `DLT_TEMPLATE_IDS` (JSON: template key to id). Development and staging use the fake provider.

## Student lifecycle (issue #31)
- **Academic year** starts in June [setting] and is named by the year it ends. A student with passing year Y is ACTIVE through the academic year ending Y, GRADUATED from 1 June Y and still able to claim until 31 May Y+3 [window setting], then EXPIRED (no new claims; open bills and course proofs still due). Status follows the dates, so a later passing year (a year-back, from the roll list) brings a graduate back to ACTIVE, and `studentClaimState(db, personId)` answers "can this student start a claim now?" from the dates themselves, so the window closes on time even before the daily job runs. Suspended and dropped-out students are never changed.
- **Daily job `student-lifecycle` (04:00 India time):** applies the changes (each audited, with a notice to the student) and sends the yearly notices once: the graduation notice to final-year students and the review reminder to admins in the 30 days before the rollover, and "allowances reset" just after it. Allowances are per academic year, so a new year needs no clean-up and open claims are never touched.
- **Admin review list:** `GET /api/admin/graduation` lists the students due to graduate; `POST /api/admin/graduation/decide` records bulk decisions (graduate, or keep active with a reason). `GET /api/student/status` shows a student their own status and claim window.
- **Records are kept:** an expired student's record, ID and sign-in stay (to close bills); only an erasure request removes personal data (Phase 6).

## Screens and the design system (issues #16, #29, #30)
- **Design system:** `src/app/globals.css` (colour tokens, 48 px tap targets, 16 px form text, focus rings, reduced motion, tables that turn into cards on a phone) and `src/components/ui.tsx` (Button, TextField, SelectField, FileField with camera capture, Alert, Badge, Card, DataTable, ...). Colour pairs are checked against WCAG 2.1 AA by a test, and the components by axe in jsdom. Errors are announced and named in words, never colour alone.
- **Translation:** write `t("English text", {name})`; mark fixed message tables with `tr("...")`. `npm run i18n:extract` lists every string for a translator; register a catalogue with `register("ta", {...})`. English only for now.
- **Installable app (PWA):** `manifest.ts` (name, colours, 192/512/maskable icons), `public/sw.js` (caches only the app's own static files and an offline page, never the API or any account page), registered in production only. The Docker image copies `public/`.
- **Screens:** public: home, student sign-in, sign-up (and the proof upload with camera for students not on the list, with a status page), forgot password, staff sign-in, invite set-up with a QR code, the "Not you?" report page. Staff (menu depends on role): Waiting for you (approve or reject what needs a second person; a new sponsor's invite link is shown once), Audit log (owners and sponsors see all with an "is it intact?" check; admins see only their own actions), **Owner:** Team (add or deactivate sponsors and admins, each needing a second owner) and Global settings (academic year start, two owners), **Admin:** Students (find by ID, change ID/year/status with a reason; name changes need a second person; contact and bank details are never shown or editable), Graduation list, Roll list upload with preview, Sign-up proofs, Lost phone. Admins have no claims, money or reports. Student home shows status, claim window and messages.
- **Every page checks who is signed in** (`requireStaff` / `requireStudent`; a test fails if one forgets) and sensitive actions ask for a fresh authenticator code in a dialog.
- **Real-browser checks:** `e2e/` (see its README) opens every page at phone and desktop size with axe (including colour contrast) and tries the key flows and the offline behaviour.

## Claims (Phase 2)
- **Status machine (`src/lib/claim-status.ts`, `src/lib/claims.ts`, issue #40):** the whole plan v0 status map (including the money, bill and course-proof statuses later phases use) is data in `TRANSITIONS`; the database holds the same list (`claim_transitions`, a test compares them) and refuses any other status change. Every change goes through `transition(db, {claimId, to, actor})` inside the caller's transaction: it locks the claim, refuses moves not on the map or not the actor's (students submit, answer, accept, appeal, cancel, upload; staff decide; the system routes and runs clocks), writes the write-once timeline (`claim_events`) and the audit row, and starts or stops the status's clock. Submitting stamps the rule version and the academic year.
- **Clocks:** draft (30 days), information requested (14), part approval with no reply (7, then cancelled), waiting for funds (60). The deadline is stored on the claim from the claim's own rule version; the `claim-timers` job (every 10 minutes) moves what is due, catches up after downtime, and a second run changes nothing.
- **Student:** `POST /api/student/claims/{id}/cancel` (any time before a payment is recorded), `GET /api/student/claims/{id}/timeline` (staff shown as "Approver"). Another student's claim answers "not found".

## Money (Phase 4)
- **Ledger (`src/lib/ledger.ts`, issue #58):** double entry in whole paise. Accounts are buckets of the fund's money (`db/migrations/0030_ledger.sql` explains each); the **pool** (free to pay claims) is `trust_bank`, and the bank should hold `trust_bank + reserved`. Post with `move` / `post` inside the transaction that stores the record; undo with `reverse` (nothing is edited). The database keeps the balances from the entries (they cannot be typed in), refuses a transaction that does not sum to zero, and refuses any movement that takes a bucket below zero, so two approvals at once cannot overdraw the pool. `reserve` locks the pool and returns `ok: false` when there is not enough (the claim then waits for funds). `verifyLedger` recomputes everything. `GET /api/money/pool`.
- **Donations (`src/lib/donations.ts`, issue #59):** a sponsor records donor, amount, mode (NEFT, RTGS, IMPS, UPI, cheque; no cash), bank reference and date (`POST /api/money/donations`); it gets a TOP- number and is **unconfirmed and not in the pool** until a different person confirms it (`POST /api/money/donations/{id}/confirm`) or a matching statement line does (`confirmDonationFromStatement`, for #64). The same bank reference cannot be recorded twice. A mistake is cancelled with a reason before confirmation (the ledger entry is reversed). Donor details are personal data under the donor's own key (the same PAN is the same donor). The receipt PDF (`GET /api/money/donations/{id}/receipt`) is issued only for confirmed donations; set `TRUST_NAME`, `TRUST_ADDRESS`, `TRUST_PAN`, and `TRUST_80G_REGISTRATION` once the trust is registered under 80G (adds the 80G wording).
- **Reservation and the waiting-for-funds queue (`src/lib/funds.ts`, issue #61):** call `fundApprovedClaim(db, {claimId, actor})` in the transaction that approves a claim: the amount due now (the whole amount, or the first part of a course) is set aside and the claim is READY TO PAY, or it goes to WAITING FOR FUNDS when the pool cannot cover it. The queue is served Emergency first, then oldest approval. A claim too big for the money there is gets passed over so smaller ones behind it are paid, until it has waited `queue_protect_days` (14; 0 = strict order): from then on nobody behind it is paid before it. A new approval goes through the same pass, so it never takes money ahead of an older claim it would also cover; `processFundsQueue` runs right after a donation is confirmed and every 10 minutes. Cancelling or expiring a claim gives its set-aside money back (`transition` does it). Sponsors get a daily alert when the free pool is below the alert level (Rs 25,000) or two weeks of average payments (last 28 days). `GET /api/money/queue`.

## File uploads and the virus scan (issue #33)
- Every upload (claim documents, bills, completion proof, bank photos, sign-up proofs) goes through `file-check.ts` (the real type from the first bytes, JPEG/PNG/PDF only, up to 5 MB) and `virus-scan.ts`. An infected file is refused and nothing of it is kept; only its fingerprint is logged.
- `uploadDocument()` stores each upload as a **new version** (SHA-256, uploader, time), encrypted under the owner's key; versions are never overwritten or deleted (the database refuses it). `readDocumentVersion()` opens one only after the scan passed, checks the fingerprint, and audits every opening; the caller says which roles may open that kind of document.
- **Scanner down:** the file is accepted into quarantine (`pending`, shown as "checking"); nobody can open it, and a sign-up proof cannot be approved, until the `documents-rescan` job (every 5 minutes) scans it and it passes. A virus found later wipes the file.
- `SCAN_PROVIDER=fake` (development, tests; flags the standard EICAR test string) or `clamd` (ClamAV on `CLAMD_HOST:CLAMD_PORT`). Production refuses `fake`. `docker compose --profile scan up` starts a ClamAV container.

## Bank details (Phase 4, issue #60)
- `src/lib/bank.ts`. The student enters holder name, account number, IFSC, optional UPI id and a photo of the passbook page or a cancelled cheque (`POST /api/student/bank`, multipart). Every entry is a new version; the name, number and UPI id are encrypted under the student's key (only the last 4 digits and the IFSC are in clear), and the database refuses edits and deletes.
- A sponsor opens the photo (`GET /api/money/bank-checks/{id}/photo`, audited, only after the virus scan), adds the beneficiary in net banking and ticks "name matches" (`POST /api/money/bank-checks/{id}`). A mismatch goes to manual review, where a sponsor verifies with a note or rejects with a reason (`.../reject`); the student is told.
- A **change** reuses the contact-change mechanism (field `bank`): a code to the registered mobile and email (`POST /api/student/bank/verify`), a new photo, a sponsor check, 48 hours of cooling-off, and an alert to the old contacts with "Not you? Report" (which throws the new details away).
- `payeeFor(db, student)` is the only way to find where a payment may go: nothing before verification, nothing while a change is checked, nothing to a changed account until its 48 hours are over. Payments store the version id as the payee snapshot (`bankVersion` reads it back).

## Payments (Phase 4, issues #62 and #63)
- `src/lib/payments.ts`. **Ready to pay** (`GET /api/money/ready-to-pay`): claims with money set aside, Emergency first, with the payee from the student's verified bank details to copy into net banking, or why it is held. `POST /api/money/ready-to-pay/{claimId}/open` marks "being paid by".
- **Record payment** (`POST /api/money/payments`, step-up; JSON or multipart with an optional bank screenshot): UTR, mode, date, amount (must equal the amount set aside), from-account. One locked step: READY TO PAY → PAID (unconfirmed), payment row with the payee snapshot (bank-account version), ledger reserved → payments_unconfirmed, and the student's SMS queued so it goes out only after the commit. One payment per claim part and each UTR once (the database enforces both); two sponsors at once, one succeeds.
- **Confirm** (`POST /api/money/payments/{id}/confirm`): a different person (also a database check), or a matching statement line (`confirmPaymentFromStatement`, for #64). PAID; ledger payments_unconfirmed → paid_to_students; a reimbursement is then settled, a course's first part waits for its completion proof, an advance stays PAID for its bill (Phase 5). Sponsors are told daily about payments unconfirmed for more than 3 days.

## Returned payments (Phase 4, issue #65)
- `src/lib/payment-returns.ts`. A sponsor records that the bank sent a payment back (`POST /api/money/payments/{id}/return`, step-up: what the bank said and the date). The payment becomes **returned** (final; its UTR and the claim part are free again), its ledger movements are reversed so the money is **set aside for the claim again** (not back in the pool), the claim goes to PAYMENT RETURNED and the student gets an SMS to check their bank details. This works even after the claim was settled or a course moved on to its proof, since banks return money days later. `markReturned` runs in the caller's transaction for the statement import (#64).
- **Paying again:** the `returned-payments-retry` job (every 10 minutes) makes the claim READY TO PAY once the student's **new** bank details are verified and past their 48 hours. If the bank confirms the same account can be paid, a sponsor sends it back to Ready to pay with a note (`POST /api/money/returned/{claimId}/retry`). `GET /api/money/returned` lists the claims waiting and whether new bank details have arrived.

## Pause switch and payment limits (Phase 4, issue #67)
- `src/lib/payment-safety.ts`. The app never moves money, so every check runs when a sponsor presses **Pay** (`POST /api/money/ready-to-pay/{claimId}/open`) and on the ready-to-pay list (each claim shows its `hold`), before any money leaves. Recording a payment is checked again only if the payer did not press Pay first; a payment already on its way is always recorded.
- **Pause:** any one sponsor pauses all payments (`POST /api/money/pause`, step-up). Ready to pay locks and students see "payments delayed" on their claim. Resuming needs two different sponsors: one asks (`POST /api/money/pause/resume`), another approves (`POST /api/approvals/{id}/approve`); the database also refuses one person doing both. A reconciliation mismatch (#64) will open the same pause (`openPause`), resumed by a two-person sign-off.
- **Daily limit** (rule `daily_payment_limit_paise`, Rs 1,00,000; payments recorded today plus claims being paid now): a payment that would pass it is refused and sponsors are alerted once a day. Raising it is a rule change, which needs two sponsors.
- **Same bank account** paid `same_account_hold_count` (3) times in `same_account_hold_days` (7), across all students (a keyed fingerprint of the account; the number stays encrypted): the next payment to it is held until a sponsor reviews it with a note (`POST /api/money/ready-to-pay/{claimId}/review-hold`).
- More than `manual_payments_per_day` (15) payments in a day: sponsors are told once (time for bulk payouts).

## Environment safety
`APP_ENV` is one of `development`, `test`, `staging`, `production`. At start the app **refuses to run** when:
- required settings are missing or invalid;
- staging or development use real SMS, or production uses fake SMS, a localhost database or a non-https base URL;
- production uses the development encryption keys (`MASTER_KEY` / `INDEX_KEY`; generate real ones with `openssl rand -base64 32`);
- the database was created for a different `APP_ENV` (the migrate script tags the database on first run).

Secrets belong in an encrypted env file on the server, never in git.

## Conventions (from the plan)
Money in whole paise (integers) · deadlines in Asia/Kolkata · every write creates an audit row · each feature adds its own migration.
