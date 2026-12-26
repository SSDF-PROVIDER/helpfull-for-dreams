# Putting the real site online

One server runs everything: HTTPS (Caddy), the app, the worker, PostgreSQL and the virus scanner. Only Caddy can be reached from the internet.

## What you need
| | Free to start | Paid, when many students depend on it |
|---|---|---|
| Server | Oracle Cloud **Always Free**, shape `VM.Standard.A1.Flex`, 2 OCPU, 12 GB, Ubuntu 24.04, home region Mumbai or Hyderabad | A server in India with 2 CPUs and **8 GB** (4 GB is too little for virus scanning) |
| Web address | a name at duckdns.org | your own domain |
| Email | a Gmail account made for the fund, with 2-Step Verification and an app password | an email service with your own domain |
| Backups kept elsewhere | a free storage account such as Cloudflare R2 (or any S3-compatible storage) | the same |

Oracle asks for a bank card to check who you are, and the home region cannot be changed later. Free servers can be out of stock ("out of host capacity": try again later). **Oracle may take back a free server that is mostly idle for 7 days**, so keep the backups elsewhere from the first day.

## Steps
1. **Server:** create it with your SSH key. Give it a fixed (reserved) public IP. In the cloud's firewall open ports **80 and 443** to everyone, and 22 (SSH) only to your own address if you can.
2. **Web address:** point it at the server's IP.
3. **Code:** sign in to the server over SSH and get the code. The repository is private, so use a read-only deploy key.
   ```
   git clone git@github.com:SSDF-PROVIDER/helpfull-for-dreams.git && cd helpfull-for-dreams/deploy
   sudo ./prepare-server.sh
   ```
   Sign out and in again.
4. **Settings:** `./setup.sh` asks for the address and the email account and makes the secret keys. It also asks where the backups go; leave that empty if you have no storage account yet. **Copy `deploy/.env` and `deploy/backup.env` into a password manager that two owners can open.** If the keys are lost, nobody can read the data or the backups again.
5. **Start:** `docker compose up -d --build && ./backup.sh` (10 to 20 minutes the first time). The second part makes the first backup. Then open `https://<your address>`. The virus scanner needs a few minutes more.
6. **First owner:** this prints a link. Open it and scan the QR code with an authenticator app.
   ```
   docker compose run --rm worker npx tsx scripts/bootstrap-owner.ts "Full Name" email@example.org
   ```
   For the second owner, run it again with `--force` at the end. With only one owner and sponsor the site runs in **one-owner mode**: the owner gives the second step themselves, and it is recorded as done alone. It ends by itself when a second sponsor finishes setting up. Owners can also invite **volunteers** from Team: they only pay amounts already approved, and a sponsor confirms each payment.
   **Claim categories:** once an owner has set up their account, propose the 15 starting categories (11 from the cost survey, 4 from requirements v1.1). A second owner or sponsor approves each one under "Waiting for you", within 7 days; in one-owner mode the owner approves them there themselves:
   ```
   docker compose run --rm worker npx tsx scripts/load-categories.ts owner@example.org
   ```
7. **Backups elsewhere**, if you skipped it in step 4: run `./backup-storage.sh`, then `docker compose up -d && ./backup.sh`.
8. **Watching:** add `https://<your address>/api/health` and `/api/health/worker` to a free uptime monitor.

## Day to day
- **New version:** `./update.sh` backs up first, then updates the code, the database and the site.
- **Backups run by themselves:** a full one every night at 2 AM India time (14 kept) and every change within 5 minutes, all encrypted. The owners are alerted in the app and by email when one is late. Details: `../ops/backup/README.md`.
- **Restore test:** every month, on another machine: `ops/backup/restore-test.sh backup.env`. The owners are reminded after 35 days.
- **Restore:** `./restore.sh` brings back the newest state, or the state at a given time. It pauses payments until two sponsors have compared them with the bank statement.
- **Looking for a problem:** `docker compose ps`, `docker compose logs --tail 100 app`.

## Before real students sign up
- [ ] Try 5 to 10 real ID cards from several departments.
- [ ] Privacy notice and terms agreed (`plan-v0/phase-0/privacy-notice-and-terms-draft.md` is a draft).
- [ ] Two owners and two sponsors signed in, as payments need two people.
- [ ] A backup restored once on another machine.

## Known limits
- Without a storage account the backups are on the same server, and are lost with it.
- One server: if it stops, the site stops until it is back.
