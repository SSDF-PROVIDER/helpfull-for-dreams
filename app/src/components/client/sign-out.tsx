"use client";
import { useRouter } from "next/navigation";
import { t } from "@/i18n";
import { Button } from "@/components/ui";

export function SignOut({ to = "/" }: { to?: string }) {
  const router = useRouter();
  return (
    <Button variant="secondary" onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.push(to); router.refresh(); }}>
      {t("Sign out")}
    </Button>
  );
}
