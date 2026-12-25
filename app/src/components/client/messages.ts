import { t, tr } from "@/i18n";

/** Plain-language text for the error codes the API returns. Unknown codes fall back to the server's own message. */
const BY_CODE: Record<string, string> = {
  unauthenticated: tr("Please sign in again."),
  forbidden: tr("You are not allowed to do that."),
  invalid: tr("Some details are missing or not valid. Please check and try again."),
  step_up_required: tr("Please confirm with a fresh authenticator code."),
  same_person: tr("A second, different person has to approve this."),
  not_authorized_to_approve: tr("Your role cannot approve this kind of request."),
  not_authorized_to_initiate: tr("Your role cannot ask for this."),
  expired: tr("This request expired. Please ask again."),
  not_pending: tr("This request has already been dealt with."),
  reason_required: tr("Please say why."),
  contact_not_editable: tr("Contact and bank details can only be changed by the student, with a code and a 48 hour wait."),
  id_taken: tr("Another student already has that ID."),
  status_not_allowed: tr("That status cannot be set by hand."),
  nothing_to_change: tr("Nothing was different."),
  last_sponsors: tr("At least two sponsors must stay active, or payments cannot be confirmed."),
  self: tr("You cannot do this to yourself."),
  weak_password: tr("That password is not strong enough."),
  invalid_invite: tr("This invite link is not valid or has expired."),
  invalid_code: tr("That code is not correct."),
  not_matched: tr("We could not match those details."),
  rate_limited: tr("Too many tries. Please wait a while and try again."),
  delivery_failed: tr("We could not send the code. Please try again later."),
  not_in_list: tr("Some students are not on this year's list."),
  file_too_large: tr("That file is too large."),
  bad_csv: tr("That file could not be read as a roll list."),
  unknown_application: tr("We could not find that application."),
  not_viewable: tr("This image can only be seen while the application is waiting for review."),
  name_taken: tr("There is already a category with that name."),
  unknown_category: tr("We could not find that category."),
  retired: tr("This category is closed to new claims."),
  type_not_allowed: tr("This category does not allow that kind of claim."),
  reopen_first: tr("This category is retired. Reopen it first, then change it."),
  already_retired: tr("This category is already retired."),
  not_retired: tr("This category is not retired."),
  no_effect: tr("Nothing is different from what is in force."),
  agreement_required: tr("Please read and accept the confidentiality agreement first."),
  not_approver: tr("Only approvers accept this agreement."),
  not_accepted: tr("Please read the agreement and tick that you accept it."),
  stale_version: tr("The agreement has changed. Please read the new one and accept it."),
  no_text: tr("Please write a message."),
  message_too_long: tr("That message is too long."),
  erased: tr("This student's details have been erased, so nothing more can be added."),
  ticket_closed: tr("This request is closed. Please open a new one if you still need help."),
  already_open: tr("You already have an open request on this claim. Add to it instead."),
  window_closed: tr("The time to send proof has passed. Please contact the fund."),
  claim_closed: tr("This claim is no longer open, so proof cannot be added."),
  not_emergency: tr("This is not an emergency claim."),
  empty: tr("That file is empty."),
  too_large: tr("That file is too large."),
  bad_type: tr("The file must be a JPEG, PNG or PDF."),
  infected: tr("This file was blocked by the virus check."),
  not_scanned: tr("This file is still being checked. Please try again in a few minutes."),
  corrupt: tr("This file does not match its fingerprint and cannot be shown."),
  unknown_document: tr("We could not find that document."),
  not_allowed: tr("You are not allowed to open that."),
  // Each sign-in page has its own code, so the message names the boxes on that page (#153).
  staff_sign_in_failed: tr("Sign-in failed. Check your email, password and code, then try again."),
  student_sign_in_failed: tr("Sign-in failed. Check your student ID and password, then try again."),
};

export function errorText(code: string | undefined, serverMessage?: string): string {
  if (code && BY_CODE[code]) return t(BY_CODE[code]!);
  return serverMessage ?? t("Something went wrong. Please try again.");
}

/** The sign-up details the server refused (validateSignup in src/lib/fallback.ts), said so that the student knows which box to change. */
const DETAIL_TO_FIX: Record<string, string> = {
  "must be at least 12 characters": tr("Password: use at least 12 characters."),
  "is too repetitive": tr("Password: it repeats the same few characters. Choose a more varied one."),
  "is too common": tr("Password: it is too easy to guess. Choose another one."),
  "mobile number is not a valid Indian mobile number": tr("Mobile number: 10 digits, starting with 6, 7, 8 or 9."),
  "email is required": tr("Email: please enter it."),
  "email is not valid": tr("Email: it does not look right, please check it."),
  "name is required": tr("Full name: please enter it."),
  "the file must be a JPEG, PNG or PDF": tr("ID card front: that photo is not a JPEG or PNG. Photos named .jpg can still be of another kind (HEIC, WEBP). Take it again, or save it as JPG."),
};
/** The passing year outside the years a sign-up accepts (`yearProblem` in src/lib/fallback.ts). */
const YEAR_RANGE = /^passing year must be from (\d{4}) to (\d{4})$/;
export function detailToFix(detail: string): string {
  const years = YEAR_RANGE.exec(detail);
  if (years) return t("Passing year: the full year you finish, from {min} to {max}.", { min: years[1]!, max: years[2]! });
  return t(DETAIL_TO_FIX[detail] ?? detail);
}

/** What was wrong with an ID card (the codes are CARD_PROBLEMS in src/lib/id-card.ts), and what to do about it. */
export const CARD_PROBLEM: Record<string, string> = {
  not_photo: tr("Each side must be a JPEG or PNG photo that opens."),
  front: tr("The front does not look like a Government College of Engineering, Erode ID card. Take a sharp photo of the whole card."),
  back: tr("The back does not look like the back of the college ID card. Take a sharp photo of the whole card."),
  barcode: tr("The barcode could not be read. Take the photo closer, without glare."),
};
export const cardProblemText = (code: string): string => t(CARD_PROBLEM[code] ?? code);

/** Warnings about a student's ID card (CardWarning in src/lib/fallback.ts), for the staff who look at it. */
export const CARD_WARNING: Record<string, string> = {
  typed_id: tr("The student ID they typed is not the one in the card's barcode."),
  typed_name: tr("The name they typed was not found on the card."),
  typed_year: tr("The passing year they typed is not the last year of the batch on the card."),
  printed_roll: tr("The roll number printed on the card is not the one in its barcode."),
  roll_batch: tr("The roll number does not fit the batch on the card."),
  roll_course: tr("The roll number does not fit the course on the card."),
  editor: tr("The photo was saved by a picture editing program."),
  same_picture: tr("Another student signed up with the same, or nearly the same, picture."),
};
export const cardWarningText = (code: string): string => t(CARD_WARNING[code] ?? code);
