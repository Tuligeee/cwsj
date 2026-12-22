#!/bin/bash
# stopDate 提醒/提交回归（隔离副本 + 独立端口；NOTIFY_OFF=1，绝不发钉钉）
set -euo pipefail
APP="${APP:-$(cd "$(dirname "$0")/.." && pwd)}"
NODE="${NODE:-/opt/node-v22.14.0-linux-x64/bin/node}"
BASE_DB="${BASE_DB:-$APP/data/cwsj.db}"
ROOT="${ROOT:-/tmp/cwsj-stopdate}"
PORT="${STOPDATE_PORT:-8802}"
NMOD="$APP/node_modules/better-sqlite3"

rm -rf "$ROOT"
mkdir -p "$ROOT/data-http"

backup_db() {
  "$NODE" -e 'const D=require(process.argv[3]);const s=new D(process.argv[1],{readonly:true});s.backup(process.argv[2]).then(()=>{s.close();process.exit(0)}).catch(e=>{console.error(e);process.exit(1)})' "$1" "$2" "$NMOD"
}

cd "$APP"
echo "===== periods ====="
"$NODE" tests/periods.test.js

echo "===== unit ====="
"$NODE" tests/unit-node.js

echo "===== notify stopDate ====="
backup_db "$BASE_DB" "$ROOT/notify.db"
DB_PATH="$ROOT/notify.db" DATA_DIR="$ROOT/data-notify" "$NODE" tests/stopdate_notify.test.js

echo "===== HTTP submit stopDate ====="
backup_db "$BASE_DB" "$ROOT/http.db"
"$NODE" tests/stopdate_prepare.js "$ROOT/http.db"

NOTIFY_OFF=1 DING_AUTO_SYNC=0 HOST=127.0.0.1 PORT="$PORT" \
  DB_PATH="$ROOT/http.db" DATA_DIR="$ROOT/data-http" WEB_DIR="$APP/web" \
  "$NODE" src/server.js >"$ROOT/http.log" 2>&1 &
PID=$!
cleanup() {
  if kill -0 "$PID" 2>/dev/null; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi
}
trap cleanup EXIT

for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.4
done
curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null
BASE_URL="http://127.0.0.1:$PORT" DB_PATH="$ROOT/http.db" JWT_SECRET_FILE="$ROOT/data-http/jwt.secret" \
  "$NODE" tests/stopdate_http.js

cleanup
trap - EXIT
echo "STOPDATE_REMOTE_DONE"
