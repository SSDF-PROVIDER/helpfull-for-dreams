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

Rules for new code: wrap every API route in `withPermission(...)` (a test fails otherwise); call `appendAudit` inside the same transaction as the write it describes; never put personal values in logs or audit rows in clear (pass them as `changes` so they are encrypted).

Tests that touch the database need `APP_ENV=test` and a migrated database (`npm run migrate` first); they are skipped otherwise.

## Environment safety
`APP_ENV` is one of `development`, `test`, `staging`, `production`. At start the app **refuses to run** when:
- required settings are missing or invalid;
- staging or development use real SMS, or production uses fake SMS, a localhost database or a non-https base URL;
- production uses the development encryption keys (`MASTER_KEY` / `INDEX_KEY`; generate real ones with `openssl rand -base64 32`);
- the database was created for a different `APP_ENV` (the migrate script tags the database on first run).

Secrets belong in an encrypted env file on the server, never in git.

## Conventions (from the plan)
Money in whole paise (integers) · deadlines in Asia/Kolkata · every write creates an audit row · each feature adds its own migration.
