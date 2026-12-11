# Notifications audit (Phase 6, issue #79)

## 1. Every event in plan section 10 is sent

The section 10 table is written down in `app/src/lib/notification-events.ts`. A test (`notification-events.test.ts`) checks that
each event has a template, that each template is really sent from the code, that events the plan wants by SMS have SMS text, and
that no template is defined without being sent. The templates test keeps SMS to codes, payments, blocks, Emergencies and account
security.

The audit found these events with no message, and they are now sent:

| To | Event | Now |
|---|---|---|
| Student | Claim submitted | `claim.submitted`, when it goes to a person |
| Student | Flagged for review | `claim.flagged` ("needs a closer look", without saying why) |
| Student | Automatic approval | `claim.approved` (a person's decision already told them; an automatic one did not) |
| Student | Account approved after a sign-up proof | `account.activated` (the template existed but was never sent) |
| Sponsor | Emergency ready to pay, at once by SMS | `emergency.ready_to_pay` (existed, never sent) |
| Sponsor | Ready to pay (daily digest); waiting for funds; payments waiting for your confirmation | `sponsor.daily_digest` at 08:15, one message with all three counts (donations and returns were already told one by one; the unused `sponsor.waiting_confirmation` is folded into it) |
| Admin | Sign-up proofs to review | `admin.signup_proof` |

Not messages, on purpose: roll-list import mismatches are shown on the import screen to the admin who imports. The weekly
approver report and the monthly impact report are sent since the reports (#77).

Open: a rejected sign-up proof is not told by message (the applicant's contact details are still the temporary sign-up copies);
they see the reason on the status page with their application link.

## 2. Plain language and DLT

Templates are short, plain English, and say what to do next. The SMS ones are listed in `plan-v0/phase-0/sms-dlt-templates.md`,
which a test keeps identical to the code (`npm run dlt-templates -- --md`). Registering them on TRAI DLT needs a registered
entity (Phase 0: none for now, #4 and #8), so SMS stays off and one-time codes go by email.

**Decided 2026-12-10 (decisions register 8c): in the app and by email only, no SMS and no WhatsApp.** Production queues and
tries no SMS at all (`smsInUse` in `delivery.ts`); every message already has its email and in-app text. Email is required at
sign-up, so a code always reaches the student. The SMS texts stay in the code, still tested with the fake provider, in case
the decision is ever reopened.

## 3. Languages

Decisions register, item 3: English first; Tamil after the pilot. The app's text is written for translation already (`t()`,
English text is the key; `src/i18n`). Adding Tamil later means a catalogue `src/i18n/ta.ts` and Tamil versions of the message
templates (and, for SMS, registering them on DLT as separate templates).

## 4. WhatsApp Business as an alternative to SMS

Facts below are as generally documented by Meta at the time of writing; confirm on Meta's current pages before deciding, as terms
and prices change.

- **What it is:** the WhatsApp Business Platform (Cloud API, hosted by Meta, or through a provider). Messages the business starts
  must use templates Meta approves in advance, in categories such as authentication (codes), utility (payments, reminders) and
  marketing. Charges are per message or conversation, by category and country.
- **Needs:** a Meta Business account, business verification (documents of a legal entity), a phone number not used on the
  WhatsApp app, and each person's opt-in to receive WhatsApp messages.
- **For SSDF:**
  - For: students use WhatsApp more than SMS; messages can be longer and include the claim reference and UTR in full; delivery and
    read receipts; no TRAI DLT registration.
  - Against: business verification needs an entity, the same blocker as DLT; every template needs Meta's approval; opt-in must be
    collected and kept (the consent records, `recordConsent`, can hold it); a second provider to run and pay; students without
    WhatsApp still need SMS or email.
- **Decision (8c):** no. In the app and by email only; revisit only if the founders reopen 8c.
