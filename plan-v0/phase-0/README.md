# Phase 0: Prerequisites and decisions

Epic: [#3](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/3). Nothing here is code. The app depends on all of it. The cost survey must finish **before Phase 2**; DLT and the college MoU have long lead times, so start those first.

## Tracker

Fill in **Owner**, **Status** and **Date** as work happens. Statuses: Not started / In progress / Waiting on others / Done.

| Issue | Item | Lead time | Needs | Owner | Status | Date |
|---|---|---|---|---|---|---|
| [#4](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/4) | Legal entity + PAN | weeks | Lawyer / CA | | **Not needed** (decided) | |
| [#5](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/5) | Current account + corporate net banking | 2-4 weeks | Founders + bank | | **Later** (to be raised again) | |
| [#6](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/6) | 2 owners, 2 sponsors, grievance officer | days | Founders | | In progress (placeholders; real names to come) | |
| [#7](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/7) | 12A / 80G and FCRA | months, after #4 | CA | | **Not planned** (no entity, no CA) | |
| [#8](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/8) | TRAI DLT (SMS) | 2-4 weeks, after #4 | Entity docs | | **Not planned** (needs the entity; SMS is optional, codes go by email) | |
| [#9](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/9) | College MoU + roll-list contents | weeks | College contact | | **College will not provide an agreement or a roll list**: see "Without a college roll list" below | |
| [#10](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/10) | Fund Rules policy | 1-2 weeks | Sponsors | | Not started | |
| [#11](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/11) | Privacy notice, terms, DPAs | 2-3 weeks | Legal | | Not started | |
| [#12](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/12) | Cost survey | 2-3 weeks | Forms + class groups | | In progress: starting categories from the May 2026 sheet are in cost-survey.md; one student answer so far | |
| [#13](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/13) | Confirm defaults + open decisions | after #12 | Sponsors | | Not started | |

## Decisions made (by the founders)

| Item | Decision |
|---|---|
| [#94](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/94) Find a CA and a lawyer | **Not needed.** No adviser is engaged. The legal and tax drafts in this folder are used as they are, without professional review. |
| #4 Register the legal entity and PAN | **Not needed.** Consequences to be aware of: there is no registered organisation to hold the money or to apply for SMS registration (#8) or tax registrations (#7), so SMS stays off (codes go by email) and no tax receipts are issued. |
| #5 Bank account | **Later.** To be raised again by the founders. Payments and the bank statement import (Phase 4) need the bank's file formats, so ask again before that work is finished against a real bank. |
| #6 People | **Owner 1 kept** as a placeholder; the other names are placeholders to be filled in. |
| #9 College agreement and roll list | **The college will not provide an agreement or a roll list.** See the next section. |

## Without a college roll list
The app lets a student sign up automatically only if their student ID, name, passing year and a second secret (date of birth or admission number) match a roll list that an admin has imported. With no roll list from the college there are two ways, and they can be combined:
1. **The team builds its own list** (a CSV with the same columns) from what it can get, for example class lists collected through class representatives or alumni, or only the students taking part in the pilot, and the admin imports it as usual. The app does not care who produced the file; what matters is that each row is a real student.
2. **Every student uses the fallback sign-up**: they upload a photo of their ID card, marksheet, fee receipt or bonafide, confirm their mobile number, and an admin reviews each one before the account is activated. It works with no list at all, but an admin has to look at every student, so it suits a pilot, not 5,000 students.

Without the college's agreement there is also no written permission to use the college's name or its students' data; keep the fund's own wording about the college accurate (for example "students of" and not "in partnership with") and keep the notice on the sign-up page honest about where the details come from.

## Suggested order

1. **Now:** name the people (#6) and run the cost survey (#12) with the starting categories in cost-survey.md. Neither waits on anything.
2. **Sponsors:** read the starting categories and the Fund Rules draft, then confirm the rule values in the decisions register (#10, #13).
3. **Decide how students get on a list** (the section above), before the pilot opens.
4. **Later:** the bank account (#5) before Phase 4 is finished against a real bank.
5. **Not planned:** the legal entity (#4), advisers (#94), tax registrations (#7) and SMS registration (#8), and the college agreement (#9) unless the college changes its mind.

## Documents in this folder

| File | For issue | What it is |
|---|---|---|
| [advisers.md](advisers.md) | new issue | How to find and check a CA and a lawyer (nobody on the team yet) |
| [entity-registration.md](entity-registration.md) | #4 | Trust vs society vs Section 8 company, what the app needs, the steps and papers |
| [college-and-bank-checklists.md](college-and-bank-checklists.md) | #5, #9 | What to ask the bank and the college; notes for #7 and #8 point to the files below |
| [people.md](people.md) | #6 | Sheet to name owners, sponsors, grievance officer and tech volunteers |
| [tax-and-fcra.md](tax-and-fcra.md) | #7 | Questions for the CA and the suggested decision on 12A / 80G / FCRA |
| [sms-dlt-templates.md](sms-dlt-templates.md) | #8 | DLT steps and 12 ready-to-register SMS templates (kept in step with the code by a test) |
| [fund-rules-policy-draft.md](fund-rules-policy-draft.md) | #10 | A first draft of the policy for the sponsors to edit |
| [privacy-notice-and-terms-draft.md](privacy-notice-and-terms-draft.md) | #11 | Privacy notice, terms outline and data processing agreement checklist |
| [cost-survey.md](cost-survey.md) | #12 | Questions and the method for Min / Typical / Max |
| [decisions-register.md](decisions-register.md) | #13 | Every open decision, and every rule value the app has with its starting value (kept in step with the code by a test) |

The SMS list and the rule values are generated from the code and checked by tests, so what you register or confirm is exactly what the app does. The rest are drafts for your team. Anything legal or tax-related needs a lawyer or CA to review before use.
