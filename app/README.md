# SSDF app (plan v0)

Next.js (App Router, TypeScript) on a normal Node server, with PostgreSQL. See `plan-v0/ssdf-plan-v0.md` section 15.

## Run locally
```bash
docker compose up --build        # app on :3000, PostgreSQL on :5432 (podman compose works too)
docker compose exec app node scripts/migrate.mjs
curl localhost:3000/api/health   # {"status":"ok"}
```
Or without Docker: copy `.env.example` to `.env`, start a PostgreSQL, then `npm install && npm run migrate && npm run dev`.

## Commands (in `app/`)
| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests (Vitest) |
| `npm run migrate` | Applies `db/migrations/*.sql` in order, once each, in a transaction |
| `npm run build` | Production build (standalone server) |

## Foundations built so far (Phase 1)
| Area | Where | Issue |
|---|---|---|
| Encrypted personal-data store, one key per person, blind lookup | `src/lib/crypto.ts`, `src/lib/personal-data.ts`, migration 0002 | #17 |
| Roles, permission matrix, route guard | `src/lib/permissions.ts`, `src/lib/authz.ts`, `src/lib/users.ts`, migration 0003 | #18 |
| Write-once hash-chained audit log | `src/lib/audit.ts`, migration 0004 | #24 |
| Staff sign-in: invite, password, authenticator (TOTP), sessions, lockout, rate limit, step-up | `src/lib/staff-auth.ts`, `sessions.ts`, `password.ts`, `totp.ts`, `src/app/api/auth/*`, migration 0005 | #19 |

Rules for new code: wrap every API route in `withPermission(...)` (a test fails otherwise); call `appendAudit` inside the same transaction as the write it describes; never put personal values in logs or audit rows in clear (pass them as `changes` so they are encrypted).

Tests that touch the database need `APP_ENV=test` and a migrated database (`npm run migrate` first); they are skipped otherwise.

## Staff sign-in (issue #19)
- **Invite-only.** Setup: `invite/accept` (choose a password, get the authenticator secret) then `invite/confirm` (enter a code). Roles are granted only after the code is confirmed.
- **Sign in needs password AND authenticator code.** Every failure gets the same answer. 5 failures lock the account for 15 minutes; 20 failures from one address in 15 minutes blocks that address. A code cannot be used twice.
- **Sessions:** HttpOnly, SameSite=Lax, Secure in production; 30 minutes idle, 12 hours absolute.
- **Step-up:** signing in counts as a fresh check; after 10 minutes sensitive routes answer 403 `step_up_required` until `POST /api/auth/step-up` with a new code. Use `withPermission(action, handler, { stepUp: true })`.
- **First owner:** run once from a shell with the app's settings: `npm run bootstrap-owner -- "Full Name" email owner,sponsor`. It prints a one-time token (needs the dev tools, so run it from a checkout or the build stage, not the slim runtime image).
- Not built yet: the sign-in screens and the owner's screen for inviting staff (#29), sending the invite by email, and student sign-in (#20).

## Environment safety
`APP_ENV` is one of `development`, `test`, `staging`, `production`. At start the app **refuses to run** when:
- required settings are missing or invalid;
- staging or development use real SMS, or production uses fake SMS, a localhost database or a non-https base URL;
- production uses the development encryption keys (`MASTER_KEY` / `INDEX_KEY`; generate real ones with `openssl rand -base64 32`);
- the database was created for a different `APP_ENV` (the migrate script tags the database on first run).

Secrets belong in an encrypted env file on the server, never in git.

## Conventions (from the plan)
Money in whole paise (integers) · deadlines in Asia/Kolkata · every write creates an audit row · each feature adds its own migration.
