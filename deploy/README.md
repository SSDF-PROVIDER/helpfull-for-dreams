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
4. **Settings:** `./setup.sh` asks for the address, the email account that sends the codes, and the support email students write to (it is shown on the sign-in and help screens). It makes the secret keys, and asks where the backups go; leave that empty if you have no storage account yet. **Copy `deploy/.env` and `deploy/backup.env` into a password manager the owner can open** (and give a second owner access when there is one). If the keys are lost, nobody can read the data or the backups again.
5. **Start:** `docker compose up -d --build && ./backup.sh` (10 to 20 minutes the first time). The second part makes the first backup. Then open `https://<your address>`. The virus scanner needs a few minutes more.
6. **First owner:** this prints a link. Open it and scan the QR code with an authenticator app.
   ```
   docker compose run --rm worker npx tsx scripts/bootstrap-owner.ts "Full Name" email@example.org
   ```
   The owner is a sponsor too. **One owner is enough to start** (one-owner mode, below). A second owner, later, is invited the same way: run the command again with `--force` at the end.
   **One-owner mode:** while the owner is the only owner and the only sponsor, every step that normally needs a second person (approving a category, a rule change, a write-off, confirming a payment, signing off a reconciliation, resuming payments) the owner gives themselves. Each one is recorded in the audit log as done alone. Nothing needs to be switched on or off: it ends by itself the moment a second sponsor (or owner) finishes setting up their account, and from then on every such step needs two different people again.
   **Team** (owner's menu): invite sponsors, admins and volunteers (each needs a second owner's approval, which in one-owner mode the owner gives under "Waiting for you"), and **reviewers**, whom the owner invites or removes alone. Volunteers only pay amounts already approved, and a sponsor confirms each payment; reviewers only advise on claims a sponsor gives them. **Approvers** are invited by a sponsor, from Approvers.
   **Claim categories:** once an owner has set up their account, propose the 15 starting categories (11 from the cost survey, 4 from requirements v1.1). Approve each one under "Waiting for you" within 7 days (in one-owner mode the owner does this themselves; with a second sponsor, they do):
   ```
   docker compose run --rm worker npx tsx scripts/load-categories.ts owner@example.org
   ```
7. **Backups elsewhere**, if you skipped it in step 4: run `./backup-storage.sh`, then `docker compose up -d && ./backup.sh`.
8. **Watching:** add `https://<your address>/api/health` and `/api/health/worker` to a free uptime monitor.

## Day to day
- **New version:** `./update.sh` backs up first, then updates the code, the database and the site.
- **Backups run by themselves:** a full one every night at 2 AM India time (14 kept) and every change within 5 minutes, all encrypted. The owners are alerted in the app and by email when one is late. Details: `../ops/backup/README.md`.
- **Restore test:** every month, on another machine: `ops/backup/restore-test.sh backup.env`. The owners are reminded after 35 days.
- **Restore:** `./restore.sh` brings back the newest state, or the state at a given time. It pauses payments until the sponsors have compared them with the bank statement (two sponsors, or the owner alone in one-owner mode).
- **Looking for a problem:** `docker compose ps`, `docker compose logs --tail 100 app`.

## Before real students sign up
- [ ] Try 5 to 10 real ID cards from several departments.
- [ ] Privacy notice and terms agreed (`plan-v0/phase-0/privacy-notice-and-terms-draft.md` is a draft).
- [ ] The owner signed in, set up with their authenticator app, and able to open "Waiting for you". One owner is enough (one-owner mode); add a second sponsor when you can, so that money steps are checked by two people again.
- [ ] At least one approver invited, or the owner decides the claims themselves as a sponsor.
- [ ] A backup restored once on another machine.

## Visitors' addresses
The rate limits and the audit log use the visitor's address, which Caddy passes to the app.
- **Never open port 3000 to the internet.** Anyone who reaches the app without going through Caddy can claim any address.
- **Behind a CDN** (for example Cloudflare's proxy), Caddy sees the CDN's address for everybody, so all visitors would share the same limits. Add this at the top of `Caddyfile`, with the CDN's published address ranges. **Both lines are needed:** without `trusted_proxies_strict` a visitor can choose the address the app sees.
  ```
  {
  	servers {
  		trusted_proxies static <the CDN's address ranges>
  		trusted_proxies_strict
  	}
  }
  ```
  Then run `docker compose up -d --no-deps --force-recreate caddy`: Caddy does not notice the change by itself.
  In the cloud's firewall, also open ports 80 and 443 only to those ranges.

## Known limits
- Without a storage account the backups are on the same server, and are lost with it.
- One server: if it stops, the site stops until it is back.
