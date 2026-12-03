#!/usr/bin/env bash
# Full local end-to-end test: local Worker (wrangler dev, local D1) + static site + headless chromium.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/worker"
pkill -f "wrangler dev --local --persist-to .wrangler-state" 2>/dev/null || true
pkill -f "http.server 8788" 2>/dev/null || true
sleep 1
rm -rf .wrangler-state
npx wrangler d1 execute csaladallitas-db --local --persist-to .wrangler-state --file schema.sql >/dev/null 2>&1
TMP="$(mktemp -d)"; cp -r "$ROOT/web/." "$TMP/"
sed -i 's#REPLACE_WITH_API_URL#http://127.0.0.1:8787#' "$TMP/config.js"
(cd "$TMP" && python3 -m http.server 8788 --bind 127.0.0.1 >/dev/null 2>&1 &)
export ROOT
start_worker(){ (cd "$ROOT/worker" && nohup npx wrangler dev --local --persist-to .wrangler-state --port 8787 >"$ROOT/wrangler-dev.log" 2>&1 &); for i in $(seq 40); do curl -sf localhost:8787/api/health >/dev/null && return 0; sleep 1; done; echo "worker did not start"; exit 1; }
stop_worker(){ pkill -f "wrangler dev --local --persist-to .wrangler-state" || true; pkill -f workerd || true; sleep 2; }
export -f start_worker stop_worker
start_worker
set +e
python3 "$ROOT/tests/e2e.py"; rc=$?
stop_worker; pkill -f "http.server 8788" || true
exit $rc
