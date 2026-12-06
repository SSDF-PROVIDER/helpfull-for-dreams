# Cost survey (issue #12)

**Purpose:** set Min / Typical / Max amounts per category, and decide which categories exist. Runs before Phase 2.
**Tool:** Google Forms or Tally. Anonymous: collect department and year only. No names, no phone numbers.

## How to run it
1. **Students:** share through class groups or with a class code, so only current students answer. Aim for at least 30 answers per major department.
2. **Alumni:** graduated in the last 1-2 years, same questions.
3. **Official amounts:** tuition, exam, hostel and mess come from college documents, not the survey.
4. **Sponsors:** a separate short form (below).
5. **Close after 2 weeks.** Remove obvious errors (zero, or 10 times the normal amount).

## Student and alumni form
Intro text: *"This survey helps a welfare fund decide how much to offer. It is anonymous. Answer for a typical month or semester."*

Common questions:
1. Department (list) · 2. Year of study (1-5, or "graduated in the last 2 years") · 3. Do you live in the hostel, at home or in a rented room?

For each category below ask: **"In a typical period, how much do you spend? Give the lowest, the usual and the highest."** (three numbers, rupees), plus **"Would you have needed help paying for this? Yes / No"**.

| Group | Categories to ask about | Suggested period (one of the five the app accepts, see below) |
|---|---|---|
| Academic | Books and notes · exam and lab fees (extra to the college fee) · project materials | per semester |
| Travel | Daily commute · trips home · interview or exam travel | monthly · per incident · per incident |
| Living | Mess or food outside the college · rent or hostel extras · phone recharge and internet | monthly |
| Digital | Laptop or repair · phone repair · software or online tools | one time · per incident · per year |
| Health | Doctor visits · medicines · tests | per incident |
| Career | Certificate courses · coaching · training | per incident (a course is paid in two parts) |
| Emergency | Last emergency cost, if any (medical, accident, death in the family, disaster) | per incident |

Closing questions: 4. Which expense is hardest to pay? (pick up to 3) · 5. Anything we missed? (free text)

## Sponsor form (separate, short)
1. Yearly budget you can commit (range). 2. Priority categories (rank). 3. Comfort with automatic approval of small claims (1-5). 4. Comfort with auto-approving small advances (1-5). 5. How many volunteer approvers could you recruit?

## Turning answers into amounts
- **Typical** = the **median** of the "usual" answers for that category.
- **Min** = the median of the "lowest" answers. **Max** = the median of the "highest" answers (cap at the 90th percentile to ignore outliers).
- Cross-check against alumni answers and official data. If they differ by more than 30%, ask the sponsors.
- **Remember how the numbers are used:** auto-approval limits depend on them. Reimbursements up to Typical (and ₹10,000) are auto-approved, and advances up to **Min** are auto-approved. A high Min means more advances are paid without a person looking.
- Sponsors confirm the final table below. Then enter it in the app (Phase 2, Categories issue).

## What the app accepts for each category
So that the sponsors' table can be typed into the app as it is (the Categories screen refuses anything else, in plain words):
- **Name** 2 to 80 characters, **group** 2 to 60, **what it covers** up to 300.
- **Support period** is exactly one of these, and it decides what the **Max** means:
  - **monthly:** Max is the total in one calendar month.
  - **per semester:** the total in one half of the academic year (the year starts in June by default).
  - **per year:** the total in one academic year.
  - **one time:** the total ever, once.
  - **per incident:** each claim has its own Max (nothing is added up across claims).
- **Min, Typical and Max** go up in that order (Min ≤ Typical ≤ Max); Min is at least ₹1 and Max at most ₹10,00,000. They are in rupees and may have paise.
- **Claim types the category offers:** reimbursement is allowed in **every** category; advance and course (paid in two parts) are optional. An Emergency category cannot be a course.
- **Health** and **Emergency** are yes/no flags. An Emergency claim is never approved automatically and is never blocked by an unpaid bill.

## Starting categories (from the May 2026 "Expense Calibration" sheet)
These categories and their amounts come from the sponsors' calibration sheet (`SSDF Expense Categories — Student Feedback Form`). **They are a proposal, not yet approved.** Sponsors review them below, change anything in the table, and mark "Sponsors approved". A test checks every row here against the app's own category rules, so whatever is in this table can be typed into the Categories screen as it is.

How the sheet maps to the app (my choices, for the sponsors to change):
- The sheet lists **Min, Max, Typical**; the app and this table use **Min, Typical, Max** (same numbers, reordered).
- **Support type** is the app's support period: Per Semester, One-Time, Monthly, Per Incident.
- **Group** is not in the sheet; I grouped them as Education, Living, Digital, Health and Emergency.
- **Advance allowed?** and **Course?** are not in the sheet. Proposed: an advance for Academic Fees, Hostel & Accommodation and Emergency Relief (fees and deposits are due before the money is there); Skill Development as a course (paid in two parts, proof of completion). All others reimbursement only.
- **Health** is on for Health & Wellness; **Emergency** is on for Emergency Relief.

| Group | Category | What it covers | Period | Min ₹ | Typical ₹ | Max ₹ | Advance allowed? | Course (two parts)? | Health? | Emergency? | Sponsors approved |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Education | Academic Fees | Tuition, exam fees, re-exam fees, enrollment charges | per semester | 5,000 | 12,000 | 25,000 | Yes | No | No | No | Not yet |
| Education | Study Materials | Textbooks, notebooks, lab equipment cost, stationery | per semester | 1,000 | 2,000 | 4,000 | No | No | No | No | Not yet |
| Education | Tools | Calculator, lab coat/shirt & pant, shoes and socks, drafter | one time | 3,000 | 3,500 | 5,000 | No | No | No | No | Not yet |
| Digital | Digital Access | Entry-level laptop or tablet, internet recharge, USB drive | one time | 10,000 | 18,000 | 28,000 | No | No | No | No | Not yet |
| Living | Meals & Nutrition | Canteen subsidies, hostel meal plan, daily meal support | monthly | 1,200 | 2,000 | 3,500 | No | No | No | No | Not yet |
| Living | Transport | Monthly bus pass, fuel reimbursement, commuter fare | monthly | 400 | 900 | 1,800 | No | No | No | No | Not yet |
| Living | Hostel & Accommodation | Hostel fees, PG rent, advance deposit | monthly | 2,000 | 4,000 | 7,000 | Yes | No | No | No | Not yet |
| Health | Health & Wellness | Doctor consultation, pharmacy, counseling co-pay | per incident | 300 | 1,500 | 4,000 | No | No | Yes | No | Not yet |
| Education | Exam-Related Costs | UPSC/CAT/GATE/NEET application fees, exam travel, documentation | per incident | 500 | 1,500 | 3,500 | No | No | No | No | Not yet |
| Education | Skill Development | Online course fees (Coursera, NPTEL, Udemy), certification, workshops | per semester | 500 | 3,000 | 8,000 | No | Yes | No | No | Not yet |
| Emergency | Emergency Relief | Sudden family crisis, medical emergency, urgent travel | per incident | 2,000 | 7,000 | 15,000 | Yes | No | No | Yes | Not yet |

### Things the sponsors should look at before approving
1. **Only one student has answered so far** (on Academic Fees, Study Materials and Digital Access). The method above needs at least 30 answers per department before the medians mean anything, so treat these amounts as a starting point to run the survey against, not a result.
2. **What that student said:**
   - Academic Fees: "Partially" realistic, suggested **₹8,450** (the sheet proposes ₹12,000 typical). Not applied: it is one answer, and the sheet does not say whether it is per semester.
   - Study Materials: there is no lab manual; say "lab equipment cost" and include calculator (one time), lab coat (girls), shirt and pant, shoes. (The sheet's wording already shows this; the calculator and clothing sit in Tools.)
   - Digital Access: a tablet may not be needed and a USB drive is not needed; add an AI subscription. Not applied: sponsors decide the wording.
3. **Emergency Relief is wider than the Fund Rules definition.** The sheet says "sudden family crisis, medical emergency, urgent travel"; the app and the Fund Rules draft define an Emergency as medical, accident, death in the family or disaster, and the student picks one of those four. "Urgent travel" and "sudden family crisis" do not fit them. Decide which is meant (#10).
4. **Max is a total over the period**, not a per-claim limit, except "per incident", where each claim has its own Max. Meals & Nutrition at ₹3,500 a month means that much in total in a calendar month.
5. **How Min and Typical affect automatic approval:** a reimbursement up to its Typical (and ₹10,000) is approved automatically; an advance up to its Min is. Digital Access has Typical ₹18,000, over the ₹10,000 limit, so it is always decided by a person; Emergency is never automatic.
6. **The sheet's own total** is ₹1,55,675 a year at typical amounts, for one student claiming every category. That is a ceiling for planning the budget, not a forecast: actual payments are need-based.
7. The sheet numbers two rows "4" (Digital Access and Meals & Nutrition), so it has **11** rows, not 10. It is only a typing slip; all 11 are in the table.

