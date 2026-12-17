# Backups and restoring (issue #81)

The database holds everything, uploaded files included, so one backup covers it all. [pgBackRest](https://pgbackrest.org) makes a
full backup every night and sends each change (WAL) within 5 minutes, encrypted, to storage outside the server.
**Targets:** lose at most 15 minutes of data (RPO); be running again within 4 hours (RTO).

The site set up with `deploy/README.md` uses this from its first start. Commands below are run in the `deploy` folder on the server.

## Keep these off the server
A backup is useless without them, and they are **not in it**. Two people keep copies (a password manager or a sealed envelope):
- `MASTER_KEY` and `INDEX_KEY` (without them every personal detail and file is unreadable for good)
- `PGBACKREST_REPO1_CIPHER_PASS` (in `deploy/backup.env`) and the storage account's login

## Set up (once)
1. Make a private storage bucket (Cloudflare R2 or any S3-compatible storage) and an access key for that bucket only.
2. `./backup-storage.sh` asks for them and writes `backup.env`. Left empty, the backups stay on the server: enough for a trial, not for real payments. Run it again later to switch; the passphrase stays the same.
3. `docker compose up -d && ./backup.sh`. Do this at once: until the first backup the WAL has nowhere to go and builds up on the disk.
4. `prepare-server.sh` has already planned the nightly backup (2 AM India time), logged in `backup.log`.

## Alerts
The owners are alerted (production only, at most once a day each) when no full backup finished in 26 hours, when the WAL has not reached
the storage for 15 minutes, or when no restore test was recorded for 35 days. If the WAL stays stuck, the disk fills up: fix it first.
14 nightly backups are kept, so data erased from the app is gone from the backups 14 days later.

## Monthly restore test (on staging)
1. Build the images once: `docker build -t ssdf-db ops/backup` and `docker build -t ssdf-worker --target worker app`. Copy `backup.env` there, with a **read-only** storage key.
2. `ops/backup/restore-test.sh ops/backup/backup.env`. It restores into a throwaway database, checks it and destroys it.
3. Passed: run the command it prints, on production. Failed: the backups cannot be trusted; treat it as urgent.

## Restoring for real
Nobody pays anything until step 4.
1. On a new server: follow `deploy/README.md`, but copy the saved `.env` and `backup.env` into `deploy/` instead of running `setup.sh`, then `docker compose build`.
2. `./restore.sh` brings back the newest state; `./restore.sh "2026-12-11 10:30:00+05:30"` the state just before a mistake. It closes the site, keeps the present data in the volume `ssdf_db-before-restore`, restores, checks the ledger, the audit log and `MASTER_KEY`, **pauses payments**, opens the site and makes a new backup.
3. If the check fails the site stays closed.
4. **Compare with the bank.** A backup can forget payments that really happened. A sponsor downloads a statement from the bank up to now and imports it; every payment it shows that the app does not know is recorded (an unmatched debit). Only then do two sponsors sign off and payments resume.
