# SMS sender and templates for TRAI DLT (issue #8)

DLT registration takes **2-4 weeks** and needs the registered entity (#4). SMS is used only for OTPs, payments, blocks and Emergency alerts (plan section 10). Everything else goes in-app or by email.

## Steps
1. Register the entity on a telecom operator's DLT portal (needs entity documents and PAN).
2. Register the **sender ID (header)**: a short 6-letter name for SSDF.
3. Register each **template** below, with its category and variables.
4. Record the **template id** the portal gives each one and hand it to the developers (`DLT_TEMPLATE_IDS`, see below).
5. Re-register a template whenever the wording changes.

> Check the portal's exact variable format and category names when registering. Placeholders below use `{#var#}`.

## Templates to register

Generated from the app's template store (`app/src/lib/notification-templates.ts`). To refresh it after a change, run `npm run dlt-templates -- --md` in `app/`; a test fails if this list and the code disagree. Each `{#var#}` is a value the app fills in. Register each text exactly as written, with the category your operator's portal calls "service" (OTPs: "OTP").

| # | Template key | Category | Message to register |
|---|---|---|---|
| 1 | `otp.verification` | otp | `{#var#} is your SSDF verification code. Do not share it.` |
| 2 | `otp.contact_change` | otp | `{#var#} is your code to confirm a change on your SSDF account. Do not share it.` |
| 3 | `contact.change_requested` | security | `SSDF: a request was made to change the {#var#} on your account (takes effect in 48 hours). If this was not you, report it now: {#var#}` |
| 4 | `contact.changed` | security | `SSDF: the {#var#} on your account was changed. If this was not you, contact the fund immediately.` |
| 5 | `recovery.complete` | security | `SSDF: your account recovery is complete. Use 'Forgot password' to set a new password.` |
| 6 | `payment.sent` | payment | `SSDF: Rs {#var#} sent for claim {#var#}. Bank ref {#var#}. Reply on the app if not received in 3 days.` |
| 7 | `payment.returned` | payment | `SSDF: your payment for claim {#var#} was returned by the bank. Please update your bank details in the app.` |
| 8 | `payments.state_changed` | payment | `SSDF: payments have been {#var#}. Open the app for details.` |
| 9 | `bill.due_soon` | block | `SSDF: bill for claim {#var#} is due in 2 days. Upload it in the app to avoid blocking new claims.` |
| 10 | `claims.blocked` | block | `SSDF: new claims are blocked until you upload the bill for {#var#}. Open the app to upload.` |
| 11 | `emergency.claim_to_approvers` | emergency | `SSDF: Emergency claim {#var#} needs a decision within 8 working hours. Open the app.` |
| 12 | `emergency.ready_to_pay` | emergency | `SSDF: Emergency claim {#var#} is ready to pay. Open the app.` |

When the operator issues a template id, give it to the developers as the environment setting `DLT_TEMPLATE_IDS`, a JSON object from template key to id, for example `{"otp.verification":"1107..."}`.

Keep each message free of student names and sensitive details. Do not put amounts or reasons for rejections in SMS beyond what is listed.

## Rules to follow in the app
- Quiet hours 9 PM-8 AM apply to reminders (templates 5, 6), not to OTPs or Emergency alerts.
- SMS is sent only **after** the database commit for money messages.
- OTP falls back to email if SMS is down.
- Regional-language templates come after the pilot and each needs its own registration.

## Done when
- [ ] Entity and sender ID approved
- [ ] All templates above approved with their template ids recorded
- [ ] Ids handed to the developers
