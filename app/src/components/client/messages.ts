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
  empty: tr("That file is empty."),
  too_large: tr("That file is too large."),
  bad_type: tr("The file must be a JPEG, PNG or PDF."),
  infected: tr("This file was blocked by the virus check."),
  not_scanned: tr("This file is still being checked. Please try again in a few minutes."),
  corrupt: tr("This file does not match its fingerprint and cannot be shown."),
  unknown_document: tr("We could not find that document."),
  not_allowed: tr("You are not allowed to open that."),
  "Sign-in failed": tr("Sign-in failed. Check your email, password and code, then try again."),
};

export function errorText(code: string | undefined, serverMessage?: string): string {
  if (code && BY_CODE[code]) return t(BY_CODE[code]!);
  return serverMessage ?? t("Something went wrong. Please try again.");
}
