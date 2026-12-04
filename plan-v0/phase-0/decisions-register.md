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
| 8 | Sign-up identity check | **Agreed:** roll list + a second secret (date of birth or admission number) + fallback upload (ID card, marksheet, fee receipt or bonafide) reviewed by admin for exceptions. Ask the college which secret it can supply, and for mobile numbers. | College | Partly agreed |
| 8b | Under-18 students | **Agreed:** rare; handled on paper by a sponsor outside the app. Lawyer to confirm. | Lawyer | Agreed |

## Default values to confirm (plan section 18, item 9)

| Setting | Default | Confirmed value | Date |
|---|---|---|---|
| Two-approver threshold | ₹10,000 | | |
| Approver daily cap | ₹50,000 | | |
| Bill grace period (advance) | 14 days | | |
| Unbilled advances per student | 1 | | |
| Auto-approvals per student per month | 2 | | |
| Advance auto-approved up to | the category Min | | |
| Refund two-person threshold | ₹5,000 | | |
| Low-pool alert | ₹25,000 | | |
| Daily payment limit | ₹1,00,000 | | |
| Manual payment limit | 15 a day | | |
| Course first payment | 60% (option: 40%) | | |
| Course proof due | 30 days after the course ends | | |
| Unfinished courses per student | 1 | | |
| Claim window after graduation | 3 years | | |
| Retention: bank details | graduation + 1 year | | |
| Retention: claim documents, payment proofs, ledger, audit log | 8 years | | |
| Size assumption | 5,000 students, 500 claims a month, 10-20 approvers | | |
| Pilot limits | ≤ ₹2,000 per claim, ₹20,000 a day | | |

## Decisions already made (for reference)
- Sign-up is automatic from the college roll list. No admin approval, no program, no year of study.
- No payments to institutions. Every payment goes to the student's own verified bank account.
- No yearly cap per student. Each category's Max applies per support period.
- Courses are never auto-approved, approved by a sponsor, and paid in two parts.
- Small advances (up to the category Min) can be auto-approved.
