#!/usr/bin/env bash
# Optional: publish the frontend on GitHub Pages as XxNoelW/csaladallitas
# (https://xxnoelw.github.io/csaladallitas/). Needs GITHUB_TOKEN (repo scope) and the API URL
# (written to .api-url by scripts/deploy.sh, or pass API_URL=https://...workers.dev).
# https://xxnoelw.github.io is already in the Worker's ALLOWED_ORIGINS.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"
OWNER="${GH_OWNER:-XxNoelW}"; REPO="${GH_REPO:-csaladallitas}"
API_URL="${API_URL:-$(cat "$ROOT/.api-url" 2>/dev/null || true)}"
[ -n "$API_URL" ] || { echo "Set API_URL or run scripts/deploy.sh first" >&2; exit 3; }
gh() { curl -fsS -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" "$@"; }
gh "https://api.github.com/repos/$OWNER/$REPO" >/dev/null 2>&1 || \
  gh -X POST https://api.github.com/user/repos -d "{\"name\":\"$REPO\",\"private\":false,\"description\":\"Terápia és családállítás – időpontfoglaló\"}" >/dev/null
STAGE="$(mktemp -d)"; cp -r "$ROOT/web/." "$STAGE/"; sed -i "s#REPLACE_WITH_API_URL#${API_URL}#" "$STAGE/config.js"
cd "$STAGE"; git init -q -b main; git add -A
git -c user.name="$OWNER" -c user.email="$OWNER@users.noreply.github.com" commit -qm "Deploy site"
git -c credential.helper= -c "credential.helper=!f(){ echo username=x-access-token; echo password=$GITHUB_TOKEN; };f" push -q -f "https://github.com/$OWNER/$REPO.git" HEAD:main
gh -X POST "https://api.github.com/repos/$OWNER/$REPO/pages" -d '{"source":{"branch":"main","path":"/"}}' >/dev/null 2>&1 || true
echo "SITE: https://$(echo "$OWNER" | tr 'A-Z' 'a-z').github.io/$REPO/  (live in ~1 minute)"
