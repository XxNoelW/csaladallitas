# Családállítás – időpontfoglaló oldal

Hungarian site about therapy and Family Constellation (családállítás) with accounts, a 2026 calendar and server-stored bookings.

    web/      static frontend (plain HTML/CSS/JS, no build step) – galaxy background, copy, calendar, booking, admin UI
    worker/   NEW Cloudflare Worker + D1 (csaladallitas-api / csaladallitas-db) – accounts, roles, slots, bookings
    scripts/  deploy.sh, deploy-github.sh, make-admin.sh
    tests/    run-e2e.sh  (local Worker + headless Chromium end-to-end test, 49 checks)

## Deploy

Frontend (GitHub Pages, no Cloudflare needed):

    GITHUB_TOKEN=... scripts/deploy-github.sh
    # -> https://xxnoelw.github.io/csaladallitas/
    #    https://github.com/XxNoelW/csaladallitas
    # Pages is served from /docs (a copy of web/). The rest of the repo is the full source.
    # If the API is not deployed yet, the page and calendar still render; account and
    # booking actions show "Hamarosan elérhető".

Backend (Cloudflare Worker + D1 + optional Pages project):

    export CLOUDFLARE_API_TOKEN=...  CLOUDFLARE_ACCOUNT_ID=...
    scripts/deploy.sh                 # D1 + Worker + Cloudflare Pages -> https://csaladallitas.pages.dev
    API_URL=https://....workers.dev scripts/deploy-github.sh   # point the GitHub Pages site at the API

Token permissions: Workers Scripts:Edit, D1:Edit, Cloudflare Pages:Edit (+ Account Settings:Read).
It never touches `pixelish-launcher-accounts`.

## Making someone admin
The person registers on the site first, then:

    scripts/make-admin.sh <username>            # live DB, instant, no redeploy
    scripts/make-admin.sh <username> --demote
or set `ADMIN_USERNAMES="name1,name2"` (env var for deploy.sh, or `vars` in worker/wrangler.jsonc) and redeploy.
Admin = may create/delete slots, create group dates, see names of all bookings, delete any booking. Enforced in the Worker (HTTP 403 for others).

## Placeholders to fill in
`[Név]` and `[Elérhetőség]` in `web/index.html` (title, top bar, footer). No address, prices or credentials are shown.

## Local dev / test
    cd worker && npm install && npx wrangler d1 execute csaladallitas-db --local --persist-to .wrangler-state --file schema.sql
    tests/run-e2e.sh      # needs: python3 playwright (+ chromium)

## Security notes
PBKDF2-SHA256 (60k iterations, per-user salt; the Workers cap is 100k), HMAC-signed 30-day session tokens (logout invalidates), CORS limited to `ALLOWED_ORIGINS`, login/signup/booking rate limits, public API never returns names/contacts.

## Admin page
https://xxnoelw.github.io/csaladallitas/admin/  (noindex). Only accounts with the admin role can load data; every `/api/admin/*` endpoint returns 403 otherwise. Admins see every date, who created it, who booked, and can set a booking to függőben / megerősítve / elutasítva. Existing bookings default to függőben.
