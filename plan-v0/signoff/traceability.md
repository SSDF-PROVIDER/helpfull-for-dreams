# Requirements to tests

Each requirement of the functional requirements v1.1 (sections 8 and 10) and the automated tests that prove it, with how many tests each file holds. Run them with `npm test`.

| ID | Requirement | Tests (count) |
|---|---|---|
| FR-01 | Authenticate users and verify enrollment/graduation eligibility. | `student-auth.db.test.ts` (18)<br>`staff-auth.db.test.ts` (15)<br>`card-signup.db.test.ts` (8)<br>`roll-list.db.test.ts` (6)<br>`lifecycle.db.test.ts` (12) |
| FR-02 | Manage fund contributions, cash balance, commitments, disbursements and refunds. | `donations.db.test.ts` (12)<br>`ledger.db.test.ts` (10)<br>`funds.db.test.ts` (14)<br>`payments.db.test.ts` (9)<br>`refunds-returns.db.test.ts` (4) |
| FR-03 | Configure and version categories, eligibility, windows and documents. | `categories.db.test.ts` (26)<br>`categories.test.ts` (7)<br>`requirements-v1-1.db.test.ts` (4)<br>`requirements-v1-1-last.db.test.ts` (9)<br>`starting-categories.db.test.ts` (3) |
| FR-04 | Support drafts, multi-line applications, quotations and secure uploads. | `claim-form.db.test.ts` (39)<br>`claim-form.test.ts` (10)<br>`documents.db.test.ts` (33)<br>`virus-scan.test.ts` (15)<br>`requirements-v1-1-last.db.test.ts` (9) |
| FR-05 | Record total opportunity cost, other funding, shortfall and requested support. | `requirements-v1-1-rest.db.test.ts` (9) |
| FR-06 | Review, clarify, approve fully/partially, defer or decline with reasons. | `review.db.test.ts` (12)<br>`claims-review.db.test.ts` (8)<br>`second-approval.db.test.ts` (7)<br>`requirements-v1-1.db.test.ts` (4) |
| FR-07 | Capture provider-defined installment schedule and changes. | `requirements-v1-1-rest.db.test.ts` (9) |
| FR-08 | Allocate full, percentage or fixed support among SSDF, student and others. | `requirements-v1-1-rest.db.test.ts` (9)<br>`course-decisions.db.test.ts` (20) |
| FR-09 | Track conditional additional assistance as uncommitted until new sanction. | `requirements-v1-1-rest.db.test.ts` (9) |
| FR-10 | Authorize each payment; prevent overpayment and duplicate transfers. | `payments.db.test.ts` (9)<br>`payment-safety.db.test.ts` (5)<br>`payment-batches.db.test.ts` (4) |
| FR-11 | Handle cancellation, reimbursement, refund and reconciliation. | `claims.db.test.ts` (10)<br>`refunds-returns.db.test.ts` (4)<br>`payment-returns.db.test.ts` (3)<br>`statements.db.test.ts` (4) |
| FR-12 | Collect optional learning reflections, excluding medical cases. | `course-proof.db.test.ts` (5)<br>`requirements-v1-1.db.test.ts` (4) |
| FR-13 | Generate student-facing decisions and allow one reconsideration. | `appeals.db.test.ts` (5)<br>`notifications-sent.db.test.ts` (2) |
| FR-14 | Log balance snapshot, exceptional decisions and immutable audit events. | `requirements-v1-1.db.test.ts` (4)<br>`requirements-v1-1-last.db.test.ts` (9)<br>`audit.db.test.ts` (10) |
| FR-15 | Provide confidential referral and incident handling separate from approval. | `requirements-v1-1-rest.db.test.ts` (9)<br>`requirements-v1-1-last.db.test.ts` (9) |
| FR-16 | Offer de-identified reporting and restricted accounting exports. | `reports.db.test.ts` (12)<br>`reports.test.ts` (13) |
| FR-17 | Enforce role permissions, encryption, consent, retention and backups. | `permissions.test.ts` (12)<br>`routes-guarded.test.ts` (2)<br>`crypto.test.ts` (6)<br>`personal-data.db.test.ts` (6)<br>`privacy.db.test.ts` (4)<br>`retention.db.test.ts` (4)<br>`backups.db.test.ts` (5) |
| FR-18 | Support student acknowledgment of no-entitlement and sanction terms. | `declaration.test.ts` (3)<br>`claim-form.db.test.ts` (39) |
| AT-1 | A ₹1,50,000 course with four institute installments; a 60% sanction reserves ₹90,000, the student share is ₹60,000. | `requirements-v1-1-rest.db.test.ts` (9) |
| AT-2 | A proposed later reimbursement is discretionary and does not reduce available funds until approved. | `requirements-v1-1-rest.db.test.ts` (9) |
| AT-3 | Urgent medical need: apply without reflection questions or a detailed diagnosis. | `emergency.db.test.ts` (30)<br>`claim-form.db.test.ts` (39) |
| AT-4 | A volunteer cannot change sanction amounts or see confidential medical attachments. | `requirements-v1-1-rest.db.test.ts` (9)<br>`permissions.test.ts` (12) |
| AT-5 | A second transfer with the same payment reference is blocked; refunds restore cash and commitments. | `payments.db.test.ts` (9)<br>`refunds-returns.db.test.ts` (4) |
| AT-6 | A reconsideration preserves the original decision and logs the new disposition. | `appeals.db.test.ts` (5) |
| AT-7 | An applicant reporting distress receives support guidance without automatic funding approval. | `requirements-v1-1-rest.db.test.ts` (9) |
| AT-8 | Closed training windows block new routine submissions without cancelling existing commitments. | `requirements-v1-1.db.test.ts` (4) |
