# Phase 0: Prerequisites and decisions

Epic: [#3](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/3). Nothing here is code. The app depends on all of it. The cost survey must finish **before Phase 2**; DLT and the college MoU have long lead times, so start those first.

## Tracker

Fill in **Owner**, **Status** and **Date** as work happens. Statuses: Not started / In progress / Waiting on others / Done.

| Issue | Item | Lead time | Needs | Owner | Status | Date |
|---|---|---|---|---|---|---|
| [#4](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/4) | Legal entity + PAN | weeks | Lawyer / CA | | Not started | |
| [#5](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/5) | Current account + corporate net banking | 2-4 weeks, after #4 | Entity docs | | Not started | |
| [#6](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/6) | 2 owners, 2 sponsors, grievance officer | days | Founders | | Not started | |
| [#7](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/7) | 12A / 80G and FCRA | months, after #4 | CA | | Not started | |
| [#8](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/8) | TRAI DLT (SMS) | 2-4 weeks, after #4 | Entity docs | | Not started | |
| [#9](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/9) | College MoU + roll-list contents | weeks | College contact | | Not started | |
| [#10](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/10) | Fund Rules policy | 1-2 weeks | Sponsors | | Not started | |
| [#11](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/11) | Privacy notice, terms, DPAs | 2-3 weeks | Legal | | Not started | |
| [#12](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/12) | Cost survey | 2-3 weeks | Forms + class groups | | Not started | |
| [#13](https://github.com/SSDF-PROVIDER/helpfull-for-dreams/issues/13) | Confirm defaults + open decisions | after #12 | Sponsors | | Not started | |

## Suggested order

0. **First week:** find a CA and a lawyer ([advisers.md](advisers.md)). Several items below need them.
1. **This week:** name the people (#6), pick the college contact (#9), and start the survey (#12). None of these wait on anything.
2. **In parallel:** start the legal entity (#4). Everything marked "after #4" needs it.
3. **After the entity exists:** bank account (#5), DLT (#8), tax registrations (#7).
4. **Before Phase 2 starts:** survey results in and defaults confirmed (#12, #13).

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
