import type { Pool } from "pg";
import type { Db } from "./db-types";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { getDelivery, smsInUse } from "./delivery";
import type { Delivery } from "./delivery";
import { SMS_CATEGORIES, TEMPLATES, dltTemplateId, renderEmail, renderSms, requiredVars } from "./notification-templates";
import type { Template, TemplateKey } from "./notification-templates";
import { getFields } from "./personal-data";
import type { Role } from "./permissions";
import { MINUTE_MS, isQuietHours, nextQuietEnd } from "./time";

/**
 * Notifications (issue #28). Channel order is in-app, then email, then SMS. SMS is only for the
 * categories the plan allows. Reminders wait out quiet hours (9 PM to 8 AM India time).
 * notify() writes rows inside the CALLER'S transaction, so nothing is sent for work that rolled back
 * (a money notification can only exist after its commit). A dispatcher job then sends the queued
 * deliveries. Contact details are looked up at sending time and never stored with the notification.
 */
export type Vars = Record<string, string | number>;
export const CHANNEL_ORDER = { email: 2, sms: 3 } as const;
export const RETRY = { maxAttempts: 5, baseDelayMs: 5 * MINUTE_MS } as const;

export class NotificationError extends Error {
  constructor(message: string) { super(message); this.name = "NotificationError"; }
}

/** Queues a notification for one person. Returns its id, or null if the dedupe key was already used. */
export async function notify(db: Db, p: { personId: string; template: TemplateKey; vars?: Vars; dedupeKey?: string }, now = new Date()): Promise<string | null> {
  const tpl = TEMPLATES[p.template] as Template | undefined;
  if (!tpl) throw new NotificationError(`Unknown template ${p.template}`);
  const vars = p.vars ?? {};
  const missing = requiredVars(p.template).filter((v) => !(v in vars));
  if (missing.length > 0) throw new NotificationError(`Template ${p.template} needs: ${missing.join(", ")}`);

  const r = await db.query<{ id: string }>(
    `INSERT INTO notifications (person_id, template, category, vars, created_at, dedupe_key) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (person_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id`,
    [p.personId, p.template, tpl.category, JSON.stringify(vars), now, p.dedupeKey ?? null],
  );
  const id = r.rows[0]?.id;
  if (!id) return null;
  // SMS only where it is in use at all (not in production, decisions register 8c), for the allowed categories, and only when the template has an SMS text.
  const channels: ("email" | "sms")[] = [];
  if (tpl.email) channels.push("email");
  if (tpl.sms && SMS_CATEGORIES.includes(tpl.category) && smsInUse()) channels.push("sms");
  for (const ch of channels) {
    await db.query(
      "INSERT INTO notification_deliveries (notification_id, channel, channel_order, scheduled_for, dlt_template_id) VALUES ($1,$2,$3,$4,$5)",
      [id, ch, CHANNEL_ORDER[ch], now, ch === "sms" ? dltTemplateId(p.template) : null],
    );
  }
  return id;
}

/** Everyone who holds this role and is active: the people a role-wide notice goes to. */
export async function activeWithRole(db: Db, role: Role): Promise<string[]> {
  return (await db.query<{ person_id: string }>("SELECT DISTINCT person_id FROM users WHERE role = $1 AND status = 'active'", [role])).rows.map((r) => r.person_id);
}

/** Tells everyone who currently holds a role (for example all sponsors), except those named (for example the sponsor who has just acted). */
export async function notifyRole(db: Db, role: Role, p: { template: TemplateKey; vars?: Vars; dedupeKey?: string; except?: readonly string[] }, now = new Date()): Promise<number> {
  const { except = [], ...message } = p;
  let n = 0;
  for (const id of await activeWithRole(db, role)) if (!except.includes(id) && (await notify(db, { personId: id, ...message }, now))) n++;
  return n;
}

export interface DispatchReport { sent: number; failed: number; skipped: number; deferred: number; retried: number }

/**
 * Sends queued deliveries that are due: email before SMS for the same notification; reminders held until
 * 8 AM; contact details looked up now; a failed delivery is retried with a growing delay, up to 5 times.
 * Safe to run repeatedly and by several workers at once.
 */
export async function dispatchQueued(
  pool: Pool, now = new Date(), deps: { delivery: Delivery } = { delivery: getDelivery() }, keys: Keys = getKeys(), limit = 100,
): Promise<DispatchReport> {
  const report: DispatchReport = { sent: 0, failed: 0, skipped: 0, deferred: 0, retried: 0 };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string; channel: "email" | "sms"; attempts: number; notification_id: string; person_id: string; template: TemplateKey; vars: Vars; dlt_template_id: string | null }>(
      `SELECT d.id, d.channel, d.attempts, d.notification_id, n.person_id, n.template, n.vars, d.dlt_template_id
         FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE d.status = 'queued' AND d.scheduled_for <= $1
          AND NOT EXISTS (SELECT 1 FROM notification_deliveries e WHERE e.notification_id = d.notification_id AND e.channel_order < d.channel_order AND e.status = 'queued' AND e.scheduled_for <= $1)
        ORDER BY n.created_at, d.channel_order LIMIT $2 FOR UPDATE OF d SKIP LOCKED`,
      [now, limit],
    );
    for (const d of rows) {
      const tpl = TEMPLATES[d.template] as Template | undefined;
      if (!tpl) { await client.query("UPDATE notification_deliveries SET status = 'skipped', error = 'unknown template' WHERE id = $1", [d.id]); report.skipped++; continue; }
      if (tpl.quietHours && isQuietHours(now)) {
        await client.query("UPDATE notification_deliveries SET scheduled_for = $2 WHERE id = $1", [d.id, nextQuietEnd(now)]);
        report.deferred++;
        continue;
      }
      const contact = await getFields(client, d.person_id, ["mobile", "email"], keys).catch(() => ({ mobile: null, email: null }));
      const to = d.channel === "sms" ? contact.mobile : contact.email;
      if (!to) { await client.query("UPDATE notification_deliveries SET status = 'skipped', error = $2 WHERE id = $1", [d.id, `no ${d.channel === "sms" ? "mobile" : "email"} on file`]); report.skipped++; continue; }
      try {
        if (d.channel === "sms") await deps.delivery.send({ channel: "sms", to, body: renderSms(d.template, d.vars), dltTemplateId: d.dlt_template_id });
        else { const e = renderEmail(d.template, d.vars); await deps.delivery.send({ channel: "email", to, subject: e.subject, body: e.body }); }
        await client.query("UPDATE notification_deliveries SET status = 'sent', sent_at = $2, attempts = attempts + 1, error = NULL WHERE id = $1", [d.id, now]);
        report.sent++;
      } catch (e) {
        const attempts = d.attempts + 1;
        const msg = String(e instanceof Error ? e.message : e).slice(0, 300);
        if (attempts >= RETRY.maxAttempts) { await client.query("UPDATE notification_deliveries SET status = 'failed', attempts = $2, error = $3 WHERE id = $1", [d.id, attempts, msg]); report.failed++; }
        else { await client.query("UPDATE notification_deliveries SET attempts = $2, error = $3, scheduled_for = $4 WHERE id = $1", [d.id, attempts, msg, new Date(now.getTime() + RETRY.baseDelayMs * 2 ** (attempts - 1))]); report.retried++; }
      }
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  return report;
}

// ---------- in-app inbox ----------
export interface InboxItem { id: string; template: TemplateKey; category: string; title: string; body: string; createdAt: Date; read: boolean }

export async function listInbox(db: Db, personId: string, opts: { unreadOnly?: boolean; limit?: number } = {}): Promise<InboxItem[]> {
  const { rows } = await db.query<{ id: string; template: TemplateKey; category: string; vars: Vars; created_at: Date; read_at: Date | null }>(
    `SELECT id, template, category, vars, created_at, read_at FROM notifications
      WHERE person_id = $1 ${opts.unreadOnly ? "AND read_at IS NULL" : ""} ORDER BY created_at DESC LIMIT $2`,
    [personId, Math.min(opts.limit ?? 50, 200)],
  );
  return rows.map((r) => {
    const tpl = TEMPLATES[r.template] as Template | undefined;
    const fillIn = (s: string) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(r.vars[k] ?? ""));
    return { id: r.id, template: r.template, category: r.category, title: tpl ? fillIn(tpl.inApp.title) : r.template, body: tpl ? fillIn(tpl.inApp.body) : "", createdAt: r.created_at, read: r.read_at !== null };
  });
}

export const unreadCount = async (db: Db, personId: string): Promise<number> =>
  (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE person_id = $1 AND read_at IS NULL", [personId])).rows[0]!.n;

/** Only the recipient can mark their own notification read. */
export async function markRead(db: Db, personId: string, id: string, now = new Date()): Promise<boolean> {
  const r = await db.query("UPDATE notifications SET read_at = COALESCE(read_at, $3) WHERE id = $1 AND person_id = $2 RETURNING id", [id, personId, now]);
  return r.rows.length > 0;
}

// ---------- consents ----------
/** Records that a person agreed to a version of a declaration, the privacy notice or the terms. */
export async function recordConsent(db: Db, p: { personId: string; kind: string; version: string; ip?: string | null }, now = new Date()): Promise<void> {
  await db.query("INSERT INTO consents (person_id, kind, version, accepted_at, ip) VALUES ($1,$2,$3,$4,$5)", [p.personId, p.kind, p.version, now, p.ip ?? null]);
}

export async function latestConsent(db: Db, personId: string, kind: string): Promise<{ version: string; acceptedAt: Date } | null> {
  const r = (await db.query<{ version: string; accepted_at: Date }>("SELECT version, accepted_at FROM consents WHERE person_id = $1 AND kind = $2 ORDER BY accepted_at DESC, id DESC LIMIT 1", [personId, kind])).rows[0];
  return r ? { version: r.version, acceptedAt: r.accepted_at } : null;
}
