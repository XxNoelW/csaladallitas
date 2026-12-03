#!/usr/bin/env bash
# Promote (or demote) a username to admin.   Usage:
#   scripts/make-admin.sh <username>            # live (remote) database
#   scripts/make-admin.sh <username> --demote   # back to a normal user
#   scripts/make-admin.sh <username> --local    # local dev database
# The user must already have registered. Takes effect immediately (no redeploy).
# Alternative without the DB: set ADMIN_USERNAMES="name1,name2" in worker/wrangler.jsonc and redeploy.
set -euo pipefail
user="${1:-}"; shift || true
[[ "$user" =~ ^[A-Za-z0-9_.-]{3,24}$ ]] || { echo "usage: $0 <username> [--demote] [--local]" >&2; exit 2; }
role=admin; where=--remote
for a in "$@"; do case "$a" in --demote) role=user;; --local) where=--local;; *) echo "unknown option $a" >&2; exit 2;; esac; done
key="$(printf '%s' "$user" | tr 'A-Z' 'a-z')"
cd "$(dirname "$0")/../worker"
extra=(); [ "$where" = "--local" ] && extra=(--persist-to .wrangler-state)
npx wrangler d1 execute csaladallitas-db "$where" "${extra[@]}" --command "UPDATE users SET role='${role}' WHERE username_key='${key}'" >/dev/null
npx wrangler d1 execute csaladallitas-db "$where" "${extra[@]}" --json --command "SELECT username, role FROM users WHERE username_key='${key}'" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=(JSON.parse(s)[0]||{}).results||[];if(!r.length){console.error("No such user - they must register first.");process.exit(1)}console.log(r[0].username+" is now: "+r[0].role)})'
