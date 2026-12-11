# Backups and restoring (issue #81)

The database holds everything, uploaded files included, so one backup covers it all. [pgBackRest](https://pgbackrest.org) makes a
full backup every night and sends each change (WAL) within 5 minutes, encrypted, to storage outside the server.
**Targets:** lose at most 15 minutes of data (RPO); be running again within 4 hours (RTO).

Commands below are run in the repository folder on the server, with
`alias dc='docker compose -f docker-compose.yml -f docker-compose.backup.yml'`.

## Keep these off the server
A backup is useless without them, and they are **not in it**. Two people keep copies (a password manager or a sealed envelope):
- `MASTER_KEY` and `INDEX_KEY` (without them every personal detail and file is unreadable for good)
- `PGBACKREST_REPO1_CIPHER_PASS` and the storage account's login

## Set up (once)
1. Make a private storage bucket. Copy `backup.env.example` to `backup.env`, fill it in, `chmod 600`.
2. `dc up -d --build`, apply the migrations, then `dc exec -T -u postgres db ssdf-backup`. Do this at once: until the first backup the WAL has nowhere to go and builds up on the disk.
3. Every night (`crontab -e`; this is 01:30 India time on a server in UTC):
   `0 20 * * * cd /srv/ssdf && docker compose -f docker-compose.yml -f docker-compose.backup.yml exec -T -u postgres db ssdf-backup >> /var/log/ssdf-backup.log 2>&1`

## Alerts
The owners are alerted (production only, at most once a day each) when no full backup finished in 26 hours, when the WAL has not reached
the storage for 15 minutes, or when no restore test was recorded for 35 days. If the WAL stays stuck, the disk fills up: fix it first.
14 nightly backups are kept, so data erased from the app is gone from the backups 14 days later.

## Monthly restore test (on staging)
1. Build the images once: `docker build -t ssdf-db ops/backup` and `docker build -t ssdf-worker --target worker app`. Put a `backup.env` there with a **read-only** storage key.
2. `ops/backup/restore-test.sh ops/backup/backup.env`. It restores into a throwaway database, checks it and destroys it.
3. Passed: run the command it prints, on production. Failed: the backups cannot be trusted; treat it as urgent.

## Restoring for real
1. **Stop everything:** `dc stop app worker db`. Nobody pays anything until step 6.
2. If the old data volume still exists, keep a copy before replacing it. On a new server: install Docker, the repository, the env file and `backup.env`.
3. Restore (this overwrites the database volume):
   `dc run --rm -T -u postgres db pgbackrest --delta --type=default restore`
   To go back to just before a mistake instead: `--type=time --target="2026-12-11 10:30:00+05:30" --target-action=promote`.
4. `dc up -d db`, wait until `dc exec -T db psql -U ssdf -d ssdf -c 'SELECT pg_is_in_recovery()'` says `f`.
5. **Before anyone can use the app**, check the data and pause payments:
   `dc run --rm -T worker npx tsx scripts/restore-check.ts` then `dc run --rm -T worker npx tsx scripts/after-restore.ts`
6. `dc up -d`, then `dc exec -T -u postgres db ssdf-backup`.
7. **Compare with the bank.** A backup can forget payments that really happened. A sponsor downloads a statement from the bank up to now and imports it; every payment it shows that the app does not know is recorded (an unmatched debit). Only then do two sponsors sign off and payments resume.
