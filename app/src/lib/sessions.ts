import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db-types";
import { AUTH } from "./auth-config";
import type { Role } from "./permissions";

export interface SessionInfo {
  sessionId: string;
  personId: string;
  roles: Role[];
  stepUpAt: Date | null;
}

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
export const newToken = (): string => randomBytes(32).toString("base64url");

export async function createSession(
  db: Db, personId: string, ctx: { ip?: string | null; device?: string | null } = {}, now = new Date(),
): Promise<{ token: string; sessionId: string }> {
  const token = newToken();
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO sessions (person_id, token_hash, created_at, last_seen_at, ip, device)
     VALUES ($1, $2, $3, $3, $4, $5) RETURNING id`,
    [personId, hashToken(token), now, ctx.ip ?? null, ctx.device ?? null],
  );
  return { token, sessionId: rows[0]!.id };
}

/**
 * Finds a live session: not revoked, active within the last 30 minutes, younger
 * than the absolute limit, and the person still holds at least one active role.
 * Each use extends the idle window.
 */
export async function resolveSession(db: Db, token: string, now = new Date()): Promise<SessionInfo | null> {
  const { rows } = await db.query<{ id: string; person_id: string; step_up_at: Date | null }>(
    `UPDATE sessions SET last_seen_at = $2
      WHERE token_hash = $1 AND revoked_at IS NULL
        AND last_seen_at > $2::timestamptz - make_interval(secs => $3)
        AND created_at  > $2::timestamptz - make_interval(secs => $4)
      RETURNING id, person_id, step_up_at`,
    [hashToken(token), now, AUTH.sessionIdleMs / 1000, AUTH.sessionMaxMs / 1000],
  );
  const s = rows[0];
  if (!s) return null;
  const roles = await db.query<{ role: Role }>(
    "SELECT role FROM users WHERE person_id = $1 AND status = 'active' ORDER BY role", [s.person_id],
  );
  if (roles.rows.length === 0) return null;
  return { sessionId: s.id, personId: s.person_id, roles: roles.rows.map((r) => r.role), stepUpAt: s.step_up_at };
}

export const revokeSession = (db: Db, sessionId: string, now = new Date()) =>
  db.query("UPDATE sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL", [sessionId, now]);

export const revokeAllSessions = (db: Db, personId: string, now = new Date()) =>
  db.query("UPDATE sessions SET revoked_at = $2 WHERE person_id = $1 AND revoked_at IS NULL", [personId, now]);

export const markStepUp = (db: Db, sessionId: string, now = new Date()) =>
  db.query("UPDATE sessions SET step_up_at = $2 WHERE id = $1", [sessionId, now]);

export const stepUpValid = (stepUpAt: Date | null, now = new Date()): boolean =>
  stepUpAt !== null && now.getTime() - stepUpAt.getTime() <= AUTH.stepUpMs;
