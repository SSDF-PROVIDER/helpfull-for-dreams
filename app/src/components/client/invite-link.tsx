"use client";
import { t } from "@/i18n";
import { Button } from "@/components/ui";

/** A new team member's invite link: emailed when email is set up, and always shown for the owner to copy. */
export function InviteLink({ link, emailed }: { link: string; emailed: boolean }) {
  return (
    <div className="stack">
      <p>{emailed ? t("The invite was also emailed to them.") : t("The invite could not be emailed. Give them this link yourself (it works once and expires in 3 days):")}</p>
      <p className="mono">{link}</p>
      <Button variant="secondary" onClick={() => { void navigator.clipboard?.writeText(link); }}>{t("Copy the link")}</Button>
    </div>
  );
}
