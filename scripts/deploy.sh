#!/usr/bin/env bash
# One-command deploy of BOTH parts to Cloudflare (new Worker + new D1 + Cloudflare Pages site).
#
#   export CLOUDFLARE_API_TOKEN=...   (permissions: Workers Scripts:Edit, D1:Edit, Cloudflare Pages:Edit, Account Settings:Read)
#   export CLOUDFLARE_ACCOUNT_ID=...
#   scripts/deploy.sh
#
# Optional env:  PAGES_PROJECT (default csaladallitas)   EXTRA_ORIGINS="https://my-domain.hu,https://xxnoelw.github.io"
#                ADMIN_USERNAMES="mama,noel" (always-admin list; the DB role set by make-admin.sh also works)
# It only ever touches resources named csaladallitas-* – never the pixelish-launcher-accounts worker.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
missing=()
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || missing+=(CLOUDFLARE_API_TOKEN)
[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || missing+=(CLOUDFLARE_ACCOUNT_ID)
if [ ${#missing[@]} -gt 0 ]; then echo "Missing env: ${missing[*]}  (see header of this script)" >&2; exit 3; fi

PROJECT="${PAGES_PROJECT:-csaladallitas}"
SITE_ORIGIN="https://${PROJECT}.pages.dev"
ORIGINS="${SITE_ORIGIN},https://xxnoelw.github.io${EXTRA_ORIGINS:+,${EXTRA_ORIGINS}}"
cd "$ROOT/worker"
[ -d node_modules ] || npm install --no-audit --no-fund

d1_id() { npx wrangler d1 list --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const r=JSON.parse(s).find(x=>x.name==="csaladallitas-db");if(r)console.log(r.uuid||r.id)}catch(e){}})'; }
ID="$(d1_id)"
if [ -z "$ID" ]; then npx wrangler d1 create csaladallitas-db >/dev/null; ID="$(d1_id)"; fi
[ -n "$ID" ] || { echo "Could not create/find D1 database csaladallitas-db" >&2; exit 4; }

# write real database id + origins (+ admins) into wrangler.jsonc
ORIGINS="$ORIGINS" ID="$ID" ADMINS="${ADMIN_USERNAMES:-}" node -e '
const fs=require("fs");const f="wrangler.jsonc";const c=JSON.parse(fs.readFileSync(f,"utf8"));
c.d1_databases[0].database_id=process.env.ID;c.vars.ALLOWED_ORIGINS=process.env.ORIGINS;
if(process.env.ADMINS)c.vars.ADMIN_USERNAMES=process.env.ADMINS;
fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'

npx wrangler d1 execute csaladallitas-db --remote --file schema.sql >/dev/null
OUT="$(npx wrangler deploy 2>&1)"; echo "$OUT" | tail -5
API_URL="$(echo "$OUT" | grep -o 'https://csaladallitas-api[A-Za-z0-9.-]*workers\.dev' | head -1)"
[ -n "$API_URL" ] || { echo "Could not read the Worker URL from the deploy output" >&2; exit 5; }
echo "$API_URL" > "$ROOT/.api-url"

# session secret: create once (rotating it logs everyone out)
if ! npx wrangler secret list 2>/dev/null | grep -q SESSION_SECRET; then
  openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET >/dev/null
fi

# frontend -> Cloudflare Pages
# Cloudflare Pages is optional; GitHub Pages is the main site. Do not fail the deploy if this part errors.
STAGE="$(mktemp -d)"; cp -r "$ROOT/web/." "$STAGE/"
sed -i "s#apiBase: \"[^\"]*\"#apiBase: \"${API_URL}\"#" "$STAGE/config.js"
if npx wrangler pages project create "$PROJECT" --production-branch main >/dev/null 2>&1 || true; then
  if ! npx wrangler pages deploy "$STAGE" --project-name "$PROJECT" --branch main --commit-dirty=true 2>&1 | tail -3; then
    echo "Cloudflare Pages deploy skipped or failed (optional). GitHub Pages remains the main site."
  fi
fi
echo
echo "SITE: $SITE_ORIGIN  (optional Cloudflare Pages copy)"
echo "API:  $API_URL"
curl -fsS "$API_URL/api/health" && echo
echo "Make someone admin:  scripts/make-admin.sh <username>"
