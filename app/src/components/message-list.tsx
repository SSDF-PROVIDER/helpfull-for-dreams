import { t, tr } from "@/i18n";
import { fmtDate } from "@/components/ui";
import type { Message, MessageRole } from "@/lib/messaging";

const WHO: Record<MessageRole, string> = { student: tr("Student"), approver: tr("Approver"), sponsor: tr("Sponsor") };

/** A conversation, oldest first. Words are shown as written; if the student's key was erased they are gone and it says so. */
export function MessageList({ messages, empty }: { messages: Message[]; empty: string }) {
  if (messages.length === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="stack" style={{ listStyle: "none", padding: 0 }} aria-label={t("Messages")}>
      {messages.map((m) => (
        <li key={m.id} className="card" style={m.mine ? { marginLeft: "2rem" } : { marginRight: "2rem" }}>
          <p className="muted"><strong>{m.mine ? t("You") : t(WHO[m.fromRole])}</strong> · {fmtDate(m.sentAt)}</p>
          <p style={{ whiteSpace: "pre-wrap" }}>{m.body ?? <em>{t("This message was removed when the student's details were erased.")}</em>}</p>
        </li>
      ))}
    </ul>
  );
}
