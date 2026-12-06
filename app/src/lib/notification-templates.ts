/**
 * The template store (issue #28). Every message the app sends is defined here: the in-app text, the
 * email, and the SMS exactly as registered with TRAI DLT. SMS is allowed only for OTPs, payments, blocks,
 * Emergency and account-security alerts (plan section 10); a test enforces it. Texts are plain language.
 * Placeholders are {name}; for DLT registration each becomes {#var#} (see dltText and `npm run dlt-templates`).
 */
export type Category = "otp" | "payment" | "block" | "emergency" | "security" | "info";
/** Categories that may use SMS. Everything else is in-app and email only. */
export const SMS_CATEGORIES: readonly Category[] = ["otp", "payment", "block", "emergency", "security"];

export interface Template {
  category: Category;
  /** Reminders wait until 8 AM India time when they would be sent between 9 PM and 8 AM. */
  quietHours: boolean;
  inApp: { title: string; body: string };
  email: { subject: string; body: string } | null;
  /** The exact registered SMS text. */
  sms: string | null;
}

const t = (x: Template): Template => x;

export const TEMPLATES = {
  // ---- codes (sent immediately, never queued behind other messages)
  "otp.verification": t({ category: "otp", quietHours: false, inApp: { title: "Verification code", body: "A verification code was sent." }, email: { subject: "Your SSDF verification code", body: "{code} is your SSDF verification code. Do not share it." }, sms: "{code} is your SSDF verification code. Do not share it." }),
  "otp.contact_change": t({ category: "otp", quietHours: false, inApp: { title: "Confirmation code", body: "A confirmation code was sent." }, email: { subject: "Confirm your SSDF account change", body: "{code} is your code to confirm a change on your SSDF account. Do not share it." }, sms: "{code} is your code to confirm a change on your SSDF account. Do not share it." }),
  // ---- account security (to the OLD contacts too)
  "contact.change_requested": t({ category: "security", quietHours: false, inApp: { title: "Change requested", body: "A request was made to change the {field} on your account. It takes effect in 48 hours." }, email: { subject: "A change was requested on your SSDF account", body: "A request was made to change the {field} on your account (takes effect in 48 hours). If this was not you, report it now: {link}" }, sms: "SSDF: a request was made to change the {field} on your account (takes effect in 48 hours). If this was not you, report it now: {link}" }),
  "contact.changed": t({ category: "security", quietHours: false, inApp: { title: "Account detail changed", body: "The {field} on your account was changed." }, email: { subject: "Your SSDF account was changed", body: "The {field} on your account was changed. If this was not you, contact the fund immediately." }, sms: "SSDF: the {field} on your account was changed. If this was not you, contact the fund immediately." }),
  "recovery.complete": t({ category: "security", quietHours: false, inApp: { title: "Recovery complete", body: "Your account recovery is complete. Use 'Forgot password' to set a new password." }, email: { subject: "Your SSDF account recovery is complete", body: "Your account recovery is complete. Use 'Forgot password' to set a new password." }, sms: "SSDF: your account recovery is complete. Use 'Forgot password' to set a new password." }),
  // ---- money
  "payment.sent": t({ category: "payment", quietHours: false, inApp: { title: "Payment sent", body: "Rs {amount} was sent for claim {claim}. Bank reference {utr}." }, email: { subject: "Payment sent for claim {claim}", body: "Rs {amount} was sent for claim {claim}. Bank reference {utr}. Tell us in the app if you have not received it in 3 days." }, sms: "SSDF: Rs {amount} sent for claim {claim}. Bank ref {utr}. Reply on the app if not received in 3 days." }),
  "payment.returned": t({ category: "payment", quietHours: false, inApp: { title: "Payment returned", body: "The bank returned the payment for claim {claim}. Please update your bank details." }, email: { subject: "Payment returned for claim {claim}", body: "The bank returned the payment for claim {claim}. Please update your bank details in the app." }, sms: "SSDF: your payment for claim {claim} was returned by the bank. Please update your bank details in the app." }),
  "bank.verified": t({ category: "info", quietHours: false, inApp: { title: "Bank details checked", body: "Your bank account ending {last4} was checked. Payments will go to it." }, email: { subject: "Your bank details were checked", body: "Your bank account ending {last4} was checked by the fund. Payments will go to it." }, sms: null }),
  "bank.rejected": t({ category: "info", quietHours: false, inApp: { title: "Bank details not accepted", body: "Your bank details could not be accepted: {reason}. Please enter them again with a clear photo." }, email: { subject: "Your bank details were not accepted", body: "Your bank details could not be accepted: {reason}. Please enter them again in the app with a clear photo of the passbook page or a cancelled cheque." }, sms: null }),
  "donation.to_confirm": t({ category: "info", quietHours: false, inApp: { title: "Donation to confirm", body: "Donation {ref} of Rs {amount} was recorded. A second person must confirm it before it counts in the pool." }, email: { subject: "Donation {ref} needs confirming", body: "Donation {ref} of Rs {amount} was recorded. A second person must confirm it, or the bank statement will, before it counts in the pool. Open the app to confirm it." }, sms: null }),
  "pool.low": t({ category: "info", quietHours: false, inApp: { title: "The fund is running low", body: "Rs {available} is free to pay claims, below the alert level of Rs {threshold}. {waiting} claims are waiting for funds." }, email: { subject: "The SSDF fund is running low", body: "Rs {available} is free to pay claims, below the alert level of Rs {threshold} (the larger of the set level and two weeks of average payments). {waiting} claims are waiting for funds." }, sms: null }),
  "payment.unconfirmed": t({ category: "info", quietHours: false, inApp: { title: "Payment not confirmed", body: "Payment {ref} has been unconfirmed for more than {days} days. Check the bank statement or confirm it." }, email: { subject: "Payment {ref} is not confirmed", body: "Payment {ref} has been unconfirmed for more than {days} days. Check the bank statement, or ask a second person to confirm it in the app." }, sms: null }),
  "payments.limit_reached": t({ category: "info", quietHours: false, inApp: { title: "Daily payment limit reached", body: "Today's payment limit of Rs {limit} is reached. Further payments wait until tomorrow, or until two sponsors raise the limit." }, email: { subject: "The daily payment limit is reached", body: "Today's payment limit of Rs {limit} is reached. Further payments wait until tomorrow, or until two sponsors raise the limit in the rules." }, sms: null }),
  "payments.many_manual": t({ category: "info", quietHours: false, inApp: { title: "Many manual payments today", body: "{count} payments were recorded today, more than {most}. Consider bulk payouts." }, email: { subject: "Many manual payments today", body: "{count} payments were recorded by hand today, more than the {most} a day the fund planned for. Consider moving to bulk payouts." }, sms: null }),
  "return.to_confirm": t({ category: "info", quietHours: false, inApp: { title: "Student return to confirm", body: "Return {ref} of Rs {amount} for claim {claim} was recorded by the student. Confirm it once the money is in the trust account." }, email: { subject: "Return {ref} needs confirming", body: "A student recorded return {ref} of Rs {amount} for claim {claim}. Confirm it in the app once the money is in the trust account; the bank statement import confirms it too." }, sms: null }),
  "return.confirmed": t({ category: "payment", quietHours: false, inApp: { title: "Return received", body: "Your return {ref} of Rs {amount} reached the trust account. Thank you." }, email: { subject: "Return {ref} received", body: "Your return {ref} of Rs {amount} reached the trust account. Thank you." }, sms: null }),
  "statement.unmatched_debit": t({ category: "info", quietHours: false, inApp: { title: "Money left the account with no payment recorded", body: "The bank statement shows Rs {amount} paid on {date} ({reference}) that matches no payment in the app. Record it, or correct a typo in a UTR." }, email: { subject: "Unmatched payment on the bank statement", body: "The bank statement shows Rs {amount} paid out on {date} ({reference}) that matches no payment recorded in the app. If someone paid without recording it, record the payment; if a UTR was typed wrongly, the person who recorded it can correct it." }, sms: null }),
  "payments.state_changed": t({ category: "payment", quietHours: false, inApp: { title: "Payments {state}", body: "Payments have been {state}." }, email: { subject: "Payments {state}", body: "Payments have been {state}. Open the app for details." }, sms: "SSDF: payments have been {state}. Open the app for details." }),
  // ---- bills (reminders respect quiet hours; the day-12 warning also goes by SMS)
  "bill.upload_within": t({ category: "info", quietHours: true, inApp: { title: "Upload your bill", body: "Upload the bill for claim {claim} by the end of {date}." }, email: { subject: "Upload the bill for claim {claim}", body: "Your advance for claim {claim} is paid. Upload the bill in the app by the end of {date}, or new claims will be blocked." }, sms: null }),
  "bills.open_before_graduation": t({ category: "info", quietHours: true, inApp: { title: "Close your bills before graduating", body: "You graduate on {date}. {count} claims still need a bill or completion proof: {claims}." }, email: { subject: "Close your open bills before {date}", body: "You graduate on {date}. {count} claims still need a bill or completion proof: {claims}. Please upload them in the app." }, sms: null }),
  "bills.student_graduating": t({ category: "info", quietHours: true, inApp: { title: "Open bill: student graduating", body: "The student on claim {claim}, which you approved, graduates on {date} and has not closed its bill or proof." }, email: { subject: "Claim {claim}: student graduating with an open bill", body: "The student on claim {claim}, which you approved, graduates on {date} and has not closed its bill or completion proof yet." }, sms: null }),
  // The block SMS for a mismatch is claims.blocked (already registered); this carries the reason in the app and by email.
  "bill.mismatch": t({ category: "info", quietHours: true, inApp: { title: "Bill not accepted", body: "The bill for claim {claim} does not match: {reason}. Upload the right bill. New claims are blocked until then." }, email: { subject: "The bill for claim {claim} was not accepted", body: "The bill for claim {claim} does not match: {reason}. Please upload the right bill in the app. New claims are blocked until then." }, sms: null }),
  "bill.verified": t({ category: "info", quietHours: true, inApp: { title: "Bill verified", body: "The bill for claim {claim} was checked. The claim is settled." }, email: { subject: "Bill verified for claim {claim}", body: "The bill for claim {claim} was checked and matches. The claim is settled." }, sms: null }),
  "bill.spent_more": t({ category: "info", quietHours: true, inApp: { title: "Bill verified", body: "The bill for claim {claim} is Rs {amount} more than you were paid. You can claim the difference as a reimbursement linked to it." }, email: { subject: "Bill verified for claim {claim}", body: "The bill for claim {claim} is Rs {amount} more than you were paid. The claim is settled; you can claim the difference as a reimbursement linked to it." }, sms: null }),
  "bill.spent_less": t({ category: "info", quietHours: true, inApp: { title: "Bill verified: money left over", body: "The bill for claim {claim} is Rs {amount} less than you were paid. The fund will tell you how it comes back." }, email: { subject: "Money left over on claim {claim}", body: "The bill for claim {claim} is Rs {amount} less than you were paid. The fund will tell you whether to return it or have it deducted from your next payment." }, sms: null }),
  "bill.return_requested": t({ category: "info", quietHours: true, inApp: { title: "Please return the unused money", body: "Please return Rs {amount} unused on claim {claim} to the trust account and enter the UTR in the app." }, email: { subject: "Return Rs {amount} unused on claim {claim}", body: "Please return Rs {amount} unused on claim {claim} to the trust account by UPI or NEFT, and enter the UTR in the app." }, sms: null }),
  "bill.deducted": t({ category: "info", quietHours: true, inApp: { title: "Unused money will be deducted", body: "Rs {amount} unused on claim {claim} will be deducted from your next payment." }, email: { subject: "Rs {amount} will be deducted from your next payment", body: "Rs {amount} unused on claim {claim} will be deducted from your next payment from the fund." }, sms: null }),
  "bill.extended": t({ category: "info", quietHours: true, inApp: { title: "More time for your bill", body: "You have until the end of {date} to upload the bill for claim {claim}." }, email: { subject: "More time for the bill of claim {claim}", body: "You have until the end of {date} to upload the bill for claim {claim}. This is the only extension." }, sms: null }),
  // ---- course completion proof (in-app and email; reminders respect quiet hours)
  "proof.reminder": t({ category: "info", quietHours: true, inApp: { title: "Completion proof due soon", body: "The completion proof for claim {claim} is due by the end of {date}." }, email: { subject: "Completion proof due for claim {claim}", body: "Please upload the certificate, result or completion letter for claim {claim} by the end of {date}. The second part is paid after it is checked." }, sms: null }),
  "proof.due_today": t({ category: "info", quietHours: true, inApp: { title: "Completion proof due today", body: "Today is the last day to upload the completion proof for claim {claim}." }, email: { subject: "Last day: completion proof for claim {claim}", body: "Today is the last day to upload the completion proof for claim {claim}. After today new claims are blocked and the second part is not paid." }, sms: null }),
  "proof.overdue": t({ category: "info", quietHours: true, inApp: { title: "Completion proof overdue", body: "The completion proof for claim {claim} was due by the end of {date}. New claims are blocked; the fund will contact you about the part already paid." }, email: { subject: "Completion proof overdue for claim {claim}", body: "The completion proof for claim {claim} was due by the end of {date}. New claims are blocked and the second part will not be paid. The fund will contact you about the part already paid." }, sms: null }),
  "proof.verified": t({ category: "info", quietHours: true, inApp: { title: "Completion proof accepted", body: "Your completion proof for claim {claim} was accepted. The second part will be paid." }, email: { subject: "Completion proof accepted for claim {claim}", body: "Your completion proof for claim {claim} was accepted. The second part will be paid to your bank account." }, sms: null }),
  "proof.rejected": t({ category: "info", quietHours: true, inApp: { title: "Completion proof not accepted", body: "The completion proof for claim {claim} was not accepted: {reason}. Upload it again by the end of {date}." }, email: { subject: "Completion proof not accepted for claim {claim}", body: "The completion proof for claim {claim} was not accepted: {reason}. Please upload it again by the end of {date}." }, sms: null }),
  "proof.rejected_late": t({ category: "info", quietHours: true, inApp: { title: "Completion proof not accepted", body: "The completion proof for claim {claim} was not accepted: {reason}. The due date has passed; the fund will contact you." }, email: { subject: "Completion proof not accepted for claim {claim}", body: "The completion proof for claim {claim} was not accepted: {reason}. The due date has passed, so new claims are blocked; the fund will contact you about the part already paid." }, sms: null }),
  // ---- recurring monthly claims (#75; in-app and email only)
  "recurring.to_confirm": t({ category: "info", quietHours: true, inApp: { title: "Confirm this month's claim", body: "Your monthly claim {claim} (Rs {amount}) repeats. Confirm {month} with this month's receipt to be paid." }, email: { subject: "Confirm {month} for your monthly claim", body: "Your monthly claim {claim} (Rs {amount}) repeats. Open the app and confirm {month} with this month's receipt. Nothing is paid until you confirm." }, sms: null }),
  "recurring.stopped": t({ category: "info", quietHours: true, inApp: { title: "Monthly repeat stopped", body: "The monthly repeat of claim {claim} has stopped: {reason}." }, email: { subject: "Your monthly repeat has stopped", body: "The monthly repeat of claim {claim} has stopped: {reason}. You can still make a new claim if you are eligible." }, sms: null }),
  "bill.due_soon": t({ category: "block", quietHours: true, inApp: { title: "Bill due soon", body: "The bill for claim {claim} is due in 2 days." }, email: { subject: "Bill due for claim {claim}", body: "The bill for claim {claim} is due in 2 days. Upload it to avoid blocking new claims." }, sms: "SSDF: bill for claim {claim} is due in 2 days. Upload it in the app to avoid blocking new claims." }),
  "bill.reminder": t({ category: "info", quietHours: true, inApp: { title: "Bill reminder", body: "Please upload the bill for claim {claim}." }, email: { subject: "Bill reminder for claim {claim}", body: "Please upload the bill for claim {claim} within the time allowed." }, sms: null }),
  // The block itself starts at midnight India time; the message about it waits until 8 AM.
  "claims.blocked": t({ category: "block", quietHours: true, inApp: { title: "New claims blocked", body: "New claims are blocked until you upload the bill for {claim}." }, email: { subject: "New claims are blocked", body: "New claims are blocked until you upload the bill for {claim}. Open the app to upload." }, sms: "SSDF: new claims are blocked until you upload the bill for {claim}. Open the app to upload." }),
  // ---- Emergency (immediate, SMS allowed)
  "emergency.claim_to_approvers": t({ category: "emergency", quietHours: false, inApp: { title: "Emergency claim", body: "Emergency claim {claim} needs a decision within 8 working hours." }, email: { subject: "Emergency claim {claim}", body: "Emergency claim {claim} needs a decision within 8 working hours. Open the app." }, sms: "SSDF: Emergency claim {claim} needs a decision within 8 working hours. Open the app." }),
  "emergency.ready_to_pay": t({ category: "emergency", quietHours: false, inApp: { title: "Emergency claim ready to pay", body: "Emergency claim {claim} is ready to pay." }, email: { subject: "Emergency claim {claim} is ready to pay", body: "Emergency claim {claim} is ready to pay. Open the app." }, sms: "SSDF: Emergency claim {claim} is ready to pay. Open the app." }),
  // ---- in-app and email only
  "account.activated": t({ category: "info", quietHours: false, inApp: { title: "Welcome", body: "Your account is active. You can now make a claim." }, email: { subject: "Your SSDF account is active", body: "Your account is active. You can now make a claim." }, sms: null }),
  // ---- student lifecycle (in-app and email only)
  "student.graduated": t({ category: "info", quietHours: true, inApp: { title: "You have graduated", body: "Your status is now graduated. You can still make claims until the end of the academic year ending {until}." }, email: { subject: "Your SSDF status: graduated", body: "Your status is now graduated. You can still make claims until the end of the academic year ending {until}. Please close any open bills." }, sms: null }),
  "student.expired": t({ category: "info", quietHours: true, inApp: { title: "Claims have closed", body: "Your claim window has ended, so you can no longer make new claims. Open bills must still be closed." }, email: { subject: "Your SSDF claim window has ended", body: "Your claim window has ended, so you can no longer make new claims. Any open bill or course proof must still be closed. Your record is kept." }, sms: null }),
  "student.graduation_warning": t({ category: "info", quietHours: true, inApp: { title: "Graduation coming up", body: "You graduate on {date}. Close any open bills first. You can still claim for {years} years after that." }, email: { subject: "You graduate on {date}", body: "You graduate on {date}. Please close any open bills first. You can still make claims for {years} years after that." }, sms: null }),
  "admin.graduation_review": t({ category: "info", quietHours: true, inApp: { title: "Graduation review list", body: "{count} students are due to graduate on {date}. Review the list and keep anyone with backlogs active." }, email: { subject: "Graduation review: {count} students", body: "{count} students are due to graduate on {date}. Review the list and keep anyone with backlogs active before then." }, sms: null }),
  "allowance.reset": t({ category: "info", quietHours: true, inApp: { title: "New academic year", body: "Your allowances have reset for {year}." }, email: { subject: "Your SSDF allowances have reset", body: "A new academic year ({year}) has started and your allowances have reset." }, sms: null }),
  "sponsor.waiting_confirmation": t({ category: "info", quietHours: true, inApp: { title: "Waiting for your confirmation", body: "{count} payments or donations are waiting for your confirmation." }, email: { subject: "{count} items waiting for your confirmation", body: "{count} payments or donations are waiting for your confirmation. Open the app." }, sms: null }),
} as const satisfies Record<string, Template>;

export type TemplateKey = keyof typeof TEMPLATES;
export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];

export const placeholders = (text: string): string[] => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))];

/** Fills {name} placeholders. A missing value is a bug, so it throws instead of sending a broken message. */
export function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (_m, name: string) => {
    if (!(name in vars)) throw new Error(`Missing value "${name}" for template text: ${text}`);
    // no line breaks or control characters: values come from elsewhere and end up in an SMS or email header
    return String(vars[name]).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  });
}

/** The variables every channel of a template needs. */
export function requiredVars(key: TemplateKey): string[] {
  const tpl = TEMPLATES[key] as Template;
  return placeholders([tpl.inApp.title, tpl.inApp.body, tpl.email?.subject ?? "", tpl.email?.body ?? "", tpl.sms ?? ""].join(" "));
}

/** The SMS text in the form registered with DLT: every placeholder becomes {#var#}. */
export const dltText = (key: TemplateKey): string | null => {
  const sms = (TEMPLATES[key] as Template).sms;
  return sms === null ? null : sms.replace(/\{\w+\}/g, "{#var#}");
};

/** DLT-registered template ids (issued by the telecom operator's portal), supplied in the environment as JSON {"key":"id"}. */
export function dltTemplateId(key: TemplateKey, env: Record<string, string | undefined> = process.env): string | null {
  if (!env.DLT_TEMPLATE_IDS) return null;
  try { return (JSON.parse(env.DLT_TEMPLATE_IDS) as Record<string, string>)[key] ?? null; } catch { return null; }
}

export const renderSms = (key: TemplateKey, vars: Record<string, string | number>): string => {
  const sms = (TEMPLATES[key] as Template).sms;
  if (sms === null) throw new Error(`Template ${key} has no SMS`);
  return fill(sms, vars);
};
export const renderEmail = (key: TemplateKey, vars: Record<string, string | number>): { subject: string; body: string } => {
  const e = (TEMPLATES[key] as Template).email;
  if (!e) throw new Error(`Template ${key} has no email`);
  return { subject: fill(e.subject, vars), body: fill(e.body, vars) };
};
