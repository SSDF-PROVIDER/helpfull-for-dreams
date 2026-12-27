# Decisions register (issues #6 and #13)

Mark each row **Agreed** with the date. The "Proposed" column is a starting point from the plan, not a decision.

## Open decisions (plan section 18)

| # | Decision | Proposed | Who decides | Status |
|---|---|---|---|---|
| 1 | Owners (at least 2), sponsors (at least 2; for the pilot the same 2+ people may hold both roles and handle the money), grievance officer | Founders as owners; two donors/alumni as sponsors; one sponsor as grievance officer. Names go in [people.md](people.md). | Founders | Open |
| 2 | Waiting-for-funds priority | Emergency first, then oldest approved | Sponsors | **Agreed** |
| 3 | Regional languages, and when | English first; add Tamil (the local language at Erode) after the pilot | Sponsors | **Agreed** |
| 4 | 12A / 80G / FCRA | CA to confirm; needed only if donors want tax receipts or any donor is foreign | CA + founders | Open |
| 5 | Which categories exist and their Min / Typical / Max | From the cost survey (cost-survey.md) | Sponsors | Open |
| 6 | Which bank, and its statement CSV and bulk-upload formats | Pick on corporate net banking with maker-checker and CSV export (college-and-bank-checklists.md) | Founders | Open |
| 7 | Bank statement upload frequency | Weekly (daily if payments exceed about 5 a day) | Sponsors | **Agreed** (weekly) |
| 8 | Sign-up identity check | **Agreed:** roll list + a second secret (date of birth or admission number) + fallback upload (ID card, marksheet, fee receipt or bonafide) reviewed by admin for exceptions. Ask the college which secret it can supply, and for mobile numbers. | College | Changed: the college will not provide a roll list (see 8a) |
| 8a | How students get on a list, since the college will not provide a roll list or an agreement | The team builds its own list (a CSV with the same columns, imported by an admin), or every student uses the fallback sign-up (see README, "Without a college roll list") | Founders | Decided: neither, see 8d |
| 8b | Under-18 students | **Agreed:** rare; handled on paper by a sponsor outside the app. Lawyer to confirm. | Lawyer | Agreed |
| 8d | Sign-up without a college list | **Agreed (2026-12-15):** every student uploads a photo of their ID card and confirms their email with a code. The account opens at once, with no admin approval. Replaces 8 and 8a. | Founders | **Agreed** |
| 8e | Checking the ID card | **Agreed (2026-12-16):** automatic. The app reads both sides on its own server and compares the barcode (student ID), name and batch with what was typed. It cannot recognise a fake or edited card. The back is not stored. | Founders | **Agreed** |
| 8f | Fake ID cards | **Agreed (2026-12-16):** before the first payment the sponsor's existing bank check also shows the ID card and the student's name. An account in another name, or a card with signs of editing, needs a written reason. The card is kept until 90 days have passed and a bank account is verified, a year at most. | Founders | **Agreed** |
| 8g | Typed details at sign-up | **Agreed (2026-12-16):** any card with the college's pattern is accepted. The typed student ID, name and passing year are not compared with the card at sign-up (changes 8e). Differences are shown to the sponsor at the bank check (8f). Known risk: someone can sign up with another student's ID, and that student then cannot until an admin corrects it. | Founders | **Agreed** |
| 8c | How messages and codes reach people | **Agreed (2026-12-10):** in the app and by email only. No SMS and no WhatsApp (both need a registered entity and cost money; email is free at SSDF's size). So email is required at sign-up. | Founders | **Agreed** |

## Rule values to confirm (plan section 18, item 9)

These are **every** value the app can be set to, with the starting value it ships with. Fill in "Confirmed value" and the date, or write the new value if you change it. Any of them can be changed later by two sponsors from the settings screen; a change applies to new claims only. The table is produced from the code (`npm run rule-values -- --md`) and a test fails if it goes out of date, so it cannot drift. The "Confirmed value" and "Date" columns are yours: when the table is regenerated, copy them across.

| Setting | What it does | Starting value | Allowed range | Confirmed value | Date |
|---|---|---|---|---|---|
| `two_approver_threshold_paise` | Approved amounts above this need a second approver | ₹10,000 | ₹1,000 to ₹10,00,000 | | |
| `auto_approve_max_paise` | Largest reimbursement that can be approved automatically | ₹10,000 | ₹0 to ₹10,00,000 | | |
| `approver_daily_cap_paise` | Most one approver can approve in a day | ₹50,000 | ₹1,000 to ₹1,00,00,000 | | |
| `refund_two_person_threshold_paise` | Refunds above this need a second person | ₹5,000 | ₹0 to ₹10,00,000 | | |
| `low_pool_alert_paise` | Alert sponsors when the pool falls below this | ₹25,000 | ₹0 to ₹10,00,00,000 | | |
| `daily_payment_limit_paise` | Most the fund pays out in a day | ₹1,00,000 | ₹1,000 to ₹10,00,00,000 | | |
| `manual_payments_per_day` | Manual payments a day before moving to automatic payouts | 15 payments | 1 to 500 payments | | |
| `same_account_hold_count` | Payments to the same bank account that trigger a hold | 3 payments | 1 to 20 payments | | |
| `same_account_hold_days` | Window for the same-account hold | 7 days | 1 to 60 days | | |
| `advance_auto_approve_basis` | Advances up to the category minimum are approved automatically | the category's Min | the category's Min or off | | |
| `auto_approvals_per_month` | Automatic approvals per student per month | 2 claims | 0 to 20 claims | | |
| `post_check_sample_pct` | Share of automatic approvals checked by a person afterwards | 5% | 0% to 100% | | |
| `unbilled_advances_per_student` | Open advances without a bill per student | 1 advance | 1 to 5 advances | | |
| `bill_grace_days` | Days to upload a bill after an advance is paid | 14 days | 1 to 60 days | | |
| `bill_extension_days` | Length of the single bill extension | 7 days | 1 to 30 days | | |
| `course_first_part_pct` | Share of a course paid before completion (60, or 40) | 60% | 40% to 60% | | |
| `course_proof_due_days` | Days after the course ends to submit proof | 30 days | 1 to 120 days | | |
| `course_unfinished_per_student` | Unfinished staged courses per student | 1 course | 1 to 5 courses | | |
| `instalment_lead_days` | A course on the institute's dates: each part can be paid from this many days before its date | 7 days | 0 to 30 days | | |
| `academic_year_start_month` | Month the academic year starts (6 = June); allowances reset and graduation happens then | month 6 | 1 to 12 (month of the year) | | |
| `graduation_review_days_before` | Admin gets the graduation review list, and final-year students a notice, this many days before the rollover | 30 days | 1 to 120 days | | |
| `graduate_claim_window_years` | Years after the passing year a graduate can still claim | 3 years | 0 to 10 years | | |
| `approver_sla_days` | Time an approver has to decide | 3 days | 1 to 30 days | | |
| `emergency_sla_working_hours` | Working hours to decide an Emergency claim | 8 hours | 1 to 72 hours | | |
| `ticket_response_days` | Days to answer a student's help request (the grievance response target) | 30 days | 1 to 90 days | | |
| `emergency_proof_days` | Days after an Emergency claim to send its proof | 7 days | 1 to 30 days | | |
| `draft_expiry_days` | A draft claim expires after | 30 days | 1 to 365 days | | |
| `info_requested_expiry_days` | Time a student has to answer a request for information | 14 days | 1 to 90 days | | |
| `partly_approved_reply_days` | Time to accept or cancel a part-approved claim | 7 days | 1 to 60 days | | |
| `appeal_window_days` | Time to appeal a rejection | 7 days | 1 to 60 days | | |
| `queue_protect_days` | A claim waiting for funds this long is paid before anyone behind it (0 = strict order: nobody is ever passed over) | 14 days | 0 to 60 days | | |
| `waiting_for_funds_expiry_days` | A claim waiting for funds expires after | 60 days | 1 to 365 days | | |
| `unconfirmed_alert_days` | Alert when a payment is unconfirmed this long | 3 days | 1 to 30 days | | |
| `unmatched_line_alert_days` | Remind sponsors of bank statement lines still unmatched after | 3 days | 1 to 30 days | | |
| `not_received_after_days` | The student 'Not received' button appears after | 3 days | 1 to 30 days | | |
| `not_received_window_days` | Once a paid claim has moved on (settled, waiting for a course certificate, bill overdue), the 'Not received' button stays this long after the payment | 30 days | 7 to 365 days | | |
| `inactive_approver_pause_days` | An approver with no activity and an empty queue is paused after | 14 days | 1 to 180 days | | |
| `approver_term_months` | Approver term | 12 months | 1 to 60 months | | |
| `statement_upload_frequency` | How often the bank statement is uploaded | weekly | weekly or daily | | |
| `bank_details_extra_years_after_graduation` | Bank details kept this long after graduation | 1 year | 0 to 10 years | | |
| `claim_documents_years` | Claim documents and bills | 8 years | 1 to 30 years | | |
| `payment_records_years` | Payment proofs and bank statements | 8 years | 1 to 30 years | | |
| `ledger_audit_years` | Ledger and audit log | 8 years | 1 to 30 years | | |
| `fallback_proof_days` | Sign-up proof images are kept this long after the decision | 90 days | 1 to 365 days | | |
| `wellbeing_open_per_student` | Well-being requests one student can have open at a time | 3 requests | 1 to 10 requests | | |
| `incident_open_per_reporter` | Incident reports one person can have open at a time | 3 reports | 1 to 20 reports | | |

## Items that are not app settings

| Item | Plan value | Confirmed | Date |
|---|---|---|---|
| Size assumption (used to size the servers, not enforced) | 5,000 students, 500 claims a month, 10-20 approvers | | |
| Pilot: most per claim | ₹2,000 | | |
| Pilot: most paid in a day | ₹20,000 | | |

**The pilot limits cannot both be set with what the app has today.** The daily limit can: change the `daily_payment_limit_paise` rule above to ₹20,000 (and raise it when the pilot ends). A limit **per claim** cannot: a category's **Max** is a total over its support period (monthly, per semester, per year, one time) and only "per incident" categories apply it to each claim. Also, **Min** can never be above Max, and several starting categories have a Min above ₹2,000 (Academic Fees ₹5,000, Tools ₹3,000, Digital Access ₹10,000). So a ₹2,000-per-claim pilot would mean either lowering those categories' Min, Typical and Max (which also caps what a student can get in a whole period, not per claim), or asking for a per-claim cap to be built. Decide which before the pilot.

## Decisions already made (for reference)
- Sign-up is automatic with an ID card photo and an email code (8d). No college list, no admin approval, no program, no year of study.
- No payments to institutions. Every payment goes to the student's own verified bank account.
- No yearly cap per student. Each category's Max applies per support period.
- Courses are never auto-approved, approved by a sponsor, and paid in two parts.
- Small advances (up to the category Min) can be auto-approved.
