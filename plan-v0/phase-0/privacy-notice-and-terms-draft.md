# Privacy notice, terms and data processing agreements: draft (issue #11)

> **Draft for a lawyer to review. Do not publish as is.** India's Digital Personal Data Protection Act, 2023 and its Rules apply. Check the current Rules before finalising.

## 1. Privacy notice (plain-language draft)

**Who we are.** SSDF, run by [entity name]. Contact for questions and complaints: our grievance officer, [name, email], who replies within 30 days.

**What we collect and why**
| Data | Why |
|---|---|
| Name, student ID, passing year, date of birth or admission number | To confirm you are a student of Government College of Engineering, Erode |
| Mobile number and email | To send one-time codes and notices |
| Bank details (holder name, account number, IFSC, UPI) and a passbook or cheque photo | To pay approved claims to you |
| Claim details, bills and documents | To decide claims and check them |
| Photo of your college ID card | To confirm you are a student. Read automatically on our own server. A sponsor compares the front with your bank account before the first payment. The front is deleted 90 days after you join, once your bank account has been checked, and after a year at the latest; a tiny 16 x 16 dot version, in which no face or text can be made out, is kept to find copies. The back is checked and not kept. |
| Activity records | To keep the fund safe and traceable |

**Who sees it.** Approvers see your name, student ID, claim and documents in a watermarked viewer. They never see your phone, email or full bank number. Sponsors see what they need to pay you. Admins see student records only. Health documents are shown only to a few cleared approvers. The college does not see your claims.

**Where and how long.** Stored in India, encrypted. Bank details are kept until graduation plus one year, or until open claims close. Claim documents, payments and the audit log are kept 8 years for accounts and audit. Your student record (ID, name, passing year) is kept after graduation for the fund's history.

**Your rights.** You can download your data (within 7 days), ask for corrections, withdraw consent, and ask for erasure. Erasure happens once your claims are closed and the retention periods have passed. Some records must stay for accounting. We then remove your personal details and keep only an anonymous reference.

**Students under 18.** Not handled in the app. A guardian's written consent is collected by a sponsor. [Lawyer to confirm.]

**Security.** Encryption, role checks, authenticator apps for staff, virus-scanned uploads, an audit trail and an external security test before launch. If personal data is ever leaked we will tell the Data Protection Board and affected people promptly.

**Complaints.** Write to the grievance officer. If unresolved, you may complain to the Data Protection Board of India.

## 2. Terms of use (outline for the lawyer)
- Who may use SSDF: current students and graduates inside the claim window.
- Eligibility and categories follow the **Fund Rules**; the fund may refuse or reverse a claim.
- The student must give true information and genuine bills. False or duplicate documents can lead to rejection, recovery of money, blocking and, where appropriate, referral to the college.
- Advances must be accounted for with a bill within the stated time, or the money may be recovered or written off and the account flagged.
- Payments go only to the student's own verified bank account. The fund is not liable for wrong details entered by the student.
- The fund's decisions are final after one appeal.
- Gifts are voluntary; the fund does not guarantee payment (it depends on available funds).
- Changes to terms; governing law and jurisdiction: India, courts at Erode, Tamil Nadu [lawyer to confirm].

## 3. Data processing agreements checklist
For each vendor, sign a data processing agreement that covers: purpose limits, security measures, sub-processors, breach notice to us, data location (India), return or deletion at the end, and audit rights.

| Vendor | Needed | Signed |
|---|---|---|
| Cloud host / VPS (production and staging) | Yes | |
| File storage (R2 or B2) and backups | Yes | |
| SMS provider | Yes | |
| Email provider | Yes | |
| Monitoring (Sentry, uptime) | Yes, with no personal data in reports | |
| Penetration testing firm | Yes (confidentiality) | |

## Done when
- [ ] Lawyer-reviewed privacy notice and terms
- [ ] Grievance officer named in the notice (#6)
- [ ] Data processing agreements signed (table above)
- [ ] Hosting in India confirmed
