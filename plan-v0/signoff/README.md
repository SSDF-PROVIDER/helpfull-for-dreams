# Founder sign-off pack

For the founder to read and sign off (functional requirements v1.1, section 11). Everything except this page is
built from the app itself, so it always matches what was built. To rebuild it after a change:

```
cd app && npm run signoff
```

(The schema needs the database: run it with `DATABASE_URL` set, after `npm run migrate`.)

| File | What it is |
|---|---|
| [traceability.md](traceability.md) | Each requirement (FR-01 to FR-18) and acceptance test (AT-1 to AT-8), and the automated tests that prove it |
| [screens.md](screens.md) | Every screen and who can open it. The test site is the clickable version: sign in with each role to walk through it |
| [schema.md](schema.md) | Every table and column of the database |
| [instalment-example.md](instalment-example.md) | The ₹1,50,000 course at 60%, split over the institute's four dates |

## Milestones

The stages of section 11 and where each stands.

| Stage | Expected | Where it stands |
|---|---|---|
| Design review | User journeys, screens, data model, roles, state transitions, risk list | Done: `plan-v0/` (plan, flows, user flows, risk list), this pack, and the claim status map in `app/src/lib/claim-status.ts` |
| MVP | Registration, categories, requests, review and audit trail | Built and tested |
| Finance | Ledger, provider installments, sponsorship allocations, authorizations, reconciliation | Built and tested |
| Pilot | Tests, privacy review, deployment, backups, documentation and handover | Tests, backups and documentation are done. Still to do: the privacy review (`plan-v0/phase-0/privacy-notice-and-terms-draft.md`), hosting (`deploy/README.md`), and handover |

## Open decisions (section 11)

| Decision | Status |
|---|---|
| Eligible colleges | GCE Erode only |
| Hosting | Free hosting (Oracle Cloud Free), accounts in Sathya's name; own domain, name not chosen yet |
| Retention | Starting values are in the fund rules (`npm run rule-values`); to be confirmed |
| Exception limits | Exceptional decisions need a written rationale and are listed for the sponsors (FR-14); no money limit set |
| Category caps | The 15 starting categories with their amounts (`plan-v0/phase-0/cost-survey.md`), approved by the sponsors |
| Legal structure | No trust for now: the fund pays from an HDFC account that is not a trust account |

Signed off by: ______________________  Date: ______________
