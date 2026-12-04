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

## Environment safety
`APP_ENV` is one of `development`, `test`, `staging`, `production`. At start the app **refuses to run** when:
- required settings are missing or invalid;
- staging or development use real SMS, or production uses fake SMS, a localhost database or a non-https base URL;
- the database was created for a different `APP_ENV` (the migrate script tags the database on first run).

Secrets belong in an encrypted env file on the server, never in git.

## Conventions (from the plan)
Money in whole paise (integers) · deadlines in Asia/Kolkata · every write creates an audit row · each feature adds its own migration.
