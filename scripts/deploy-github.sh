#!/usr/bin/env bash
# Publish the full project to XxNoelW/csaladallitas and serve the frontend on GitHub Pages
# at https://xxnoelw.github.io/csaladallitas/.
#
#   GITHUB_TOKEN=... scripts/deploy-github.sh
#
# API_URL is optional. If set (or .api-url exists from scripts/deploy.sh), it is written
# into docs/config.js and web/config.js. If unset, the site still deploys and degrades
# gracefully until the Worker is live.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"
OWNER="${GH_OWNER:-XxNoelW}"
REPO="${GH_REPO:-csaladallitas}"
API_URL="${API_URL:-$(cat "$ROOT/.api-url" 2>/dev/null || true)}"

# Sync the published site into docs/ (GitHub Pages source).
rm -rf "$ROOT/docs"
mkdir -p "$ROOT/docs"
cp -r "$ROOT/web/." "$ROOT/docs/"
touch "$ROOT/docs/.nojekyll"
if [ -n "${API_URL:-}" ]; then
  sed -i "s#apiBase: \"[^\"]*\"#apiBase: \"${API_URL}\"#" "$ROOT/docs/config.js"
  sed -i "s#apiBase: \"[^\"]*\"#apiBase: \"${API_URL}\"#" "$ROOT/web/config.js"
fi

# Create the public repo if it does not exist yet.
# Use a header file so the token never appears in argv/process lists or error traces.
HDR="$(mktemp)"
trap 'rm -f "$HDR"' EXIT
umask 077
printf 'Authorization: Bearer %s\nAccept: application/vnd.github+json\nX-GitHub-Api-Version: 2022-11-28\n' "$GITHUB_TOKEN" > "$HDR"
code="$(curl -sS -o /tmp/gh-csal-repo.json -w '%{http_code}' -H @"$HDR" "https://api.github.com/repos/$OWNER/$REPO")"
if [ "$code" = "404" ]; then
  curl -sS -o /tmp/gh-csal-create.json -w '%{http_code}' -H @"$HDR" -X POST https://api.github.com/user/repos \
    -d "{\"name\":\"$REPO\",\"private\":false,\"description\":\"Terápia és családállítás – időpontfoglaló\"}" > /tmp/gh-csal-create.code
  ccode="$(cat /tmp/gh-csal-create.code)"
  if [ "$ccode" != "201" ]; then
    echo "Failed to create repo (HTTP $ccode)" >&2
    python3 -c 'import json,sys;print(json.load(open("/tmp/gh-csal-create.json")).get("message","?"))' >&2 || true
    exit 4
  fi
  echo "Created public repo $OWNER/$REPO"
elif [ "$code" != "200" ]; then
  echo "GitHub API error checking repo (HTTP $code)" >&2
  python3 -c 'import json;print(json.load(open("/tmp/gh-csal-repo.json")).get("message","?"))' >&2 || true
  exit 4
fi

cd "$ROOT"
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git init -q -b main
fi
# Point origin at the new repo (no token in the URL).
if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "https://github.com/$OWNER/$REPO.git"
else
  git remote add origin "https://github.com/$OWNER/$REPO.git"
fi

git add -A
if git diff --cached --quiet; then
  echo "No new changes to commit"
else
  git -c user.name="$OWNER" -c user.email="$OWNER@users.noreply.github.com" commit -m "Publish Családállítás site"
fi

git -c credential.helper= -c "credential.helper=!f(){ echo username=x-access-token; echo password=\$GITHUB_TOKEN; };f" push -q origin HEAD:main

# Enable GitHub Pages from /docs on main (create or update).
pages_body='{"source":{"branch":"main","path":"/docs"}}'
pcode="$(curl -sS -o /tmp/gh-csal-pages.json -w '%{http_code}' -H @"$HDR" -X POST "https://api.github.com/repos/$OWNER/$REPO/pages" -d "$pages_body")"
if [ "$pcode" = "409" ] || [ "$pcode" = "422" ]; then
  pcode="$(curl -sS -o /tmp/gh-csal-pages.json -w '%{http_code}' -H @"$HDR" -X PUT "https://api.github.com/repos/$OWNER/$REPO/pages" -d "$pages_body")"
fi
if [ "$pcode" != "201" ] && [ "$pcode" != "204" ] && [ "$pcode" != "200" ]; then
  echo "Warning: Pages API returned HTTP $pcode" >&2
  python3 -c 'import json;d=json.load(open("/tmp/gh-csal-pages.json"));print(d.get("message",""), d.get("errors",""))' >&2 || true
fi

echo "REPO: https://github.com/$OWNER/$REPO"
echo "SITE: https://$(echo "$OWNER" | tr 'A-Z' 'a-z').github.io/$REPO/"
