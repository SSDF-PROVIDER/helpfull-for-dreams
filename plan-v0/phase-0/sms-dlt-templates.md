# SMS sender and templates for TRAI DLT (issue #8)

DLT registration takes **2-4 weeks** and needs the registered entity (#4). SMS is used only for OTPs, payments, blocks and Emergency alerts (plan section 10). Everything else goes in-app or by email.

## Steps
1. Register the entity on a telecom operator's DLT portal (needs entity documents and PAN).
2. Register the **sender ID (header)**: a short 6-letter name for SSDF.
3. Register each **template** below, with its category and variables.
4. Record the **template id** the portal gives each one. The developers need the ids (Notification framework issue).
5. Re-register a template whenever the wording changes.

> Check the portal's exact variable format and category names when registering. Placeholders below use `{#var#}`.

## Templates to register

| # | Use | Category | Message (English) |
|---|---|---|---|
| 1 | Sign-up or login OTP (student) | OTP | `{#var#} is your SSDF verification code. Do not share it.` |
| 2 | Contact or bank change OTP | OTP | `{#var#} is your code to confirm a change on your SSDF account. Do not share it.` |
| 3 | Payment sent (with UTR) | Service / transactional | `SSDF: Rs {#var#} sent for claim {#var#}. Bank ref {#var#}. Reply on the app if not received in 3 days.` |
| 4 | Payment returned by the bank | Service | `SSDF: your payment for claim {#var#} was returned by the bank. Please update your bank details in the app.` |
| 5 | Bill due soon (day 12) | Service | `SSDF: bill for claim {#var#} is due in 2 days. Upload it in the app to avoid blocking new claims.` |
| 6 | New claims blocked | Service | `SSDF: new claims are blocked until you upload the bill for {#var#}. Open the app to upload.` |
| 7 | Bank or mobile changed (to the old number) | Service | `SSDF: your bank or mobile details were changed. If this was not you, report it in the app now.` |
| 8 | Emergency claim to approvers | Service | `SSDF: Emergency claim {#var#} needs a decision within 8 working hours. Open the app.` |
| 9 | Emergency ready to pay (sponsors) | Service | `SSDF: Emergency claim {#var#} is ready to pay. Open the app.` |
| 10 | Payments paused / resumed (sponsors) | Service | `SSDF: payments have been {#var#}. Open the app for details.` |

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
