# Real-browser checks

These open the real app in a headless Chromium and check what unit tests cannot: how the pages actually render and behave on a phone.

What they check, for every page in its list at phone (360 px), tablet (800 px) and desktop (1280 px) size:
- the automatic WCAG 2.1 A/AA scan (axe), **including colour contrast** on the rendered page
- no sideways scrolling, one heading, a page title, the language set, a main area, no browser errors
- every control at least 44 px tall on a phone

And these flows, as a real person would do them: staff sign in with an authenticator code (wrong code first), an owner approving a request from another owner and getting the invite link, an owner not being offered their own request, an admin viewing a proof and approving it, saving graduation decisions, changing a student's status (refused without a reason, saved with one), a student marking a message read, and the **installable app**: the manifest and its icons, the service worker, and the offline page when the connection drops (and that nothing private is cached).

## Run

You need the app running against a test database (`APP_ENV=test`), and Playwright with a Chromium browser.

```bash
# 1. a migrated test database and the built app (see the app README), serving on http://127.0.0.1:3300
# 2. seed realistic data and ready-made sign-in sessions (writes e2e-out/session.json)
npx tsx e2e/seed.ts
# 3. run the checks (screenshots go to e2e-out/shots)
npm i --no-save playwright axe-core && npx playwright install --with-deps chromium
E2E_BASE=http://127.0.0.1:3300 node e2e/ui-check.mjs
```

The seeded sessions allow 10 minutes for actions that need a fresh authenticator code, so run step 3 straight after step 2.
These checks are not part of CI because they need a browser; `npm test` covers the same rules without one (colour contrast of every pair, component accessibility, page sign-in guards).
