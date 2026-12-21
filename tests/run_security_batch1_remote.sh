#!/bin/bash
# 批次1隔离验证（在 stg 主机的 /tmp 副本里跑）
# 不触碰 /opt/cwsj-stg 数据，不发送任何钉钉消息。
set -euo pipefail

ROOT="${ROOT:-/tmp/cwsj-sec-batch1}"
APP="$ROOT/app"
NODE="/opt/node-v22.14.0-linux-x64/bin/node"
BASE_DB="${BASE_DB:-/opt/cwsj-ops/backups/stg-security-batch1-20261221-0948/cwsj-20261221-094845.db}"
PORT="${TEST_PORT:-8796}"

mkdir -p "$ROOT/data"
if [ ! -L "$APP/node_modules" ]; then ln -s /opt/cwsj-stg/node_modules "$APP/node_modules"; fi

run_test() {
  echo "===== $1 ====="
  shift
  "$@" || return $?
}

# 1) 纯函数单测
"$NODE" "$APP/tests/login-guard.test.js"

# 2) HTTP 隔离实例
rm -f "$ROOT/http.db" "$ROOT/http.db-wal" "$ROOT/http.db-shm"
cp "$BASE_DB" "$ROOT/http.db"
rm -f "$ROOT/data/jwt.secret"
cd "$APP"
NOTIFY_OFF=1 DING_AUTO_SYNC=0 HOST=127.0.0.1 PORT="$PORT" \
  DB_PATH="$ROOT/http.db" DATA_DIR="$ROOT/data" WEB_DIR="$APP/web" \
  LOGIN_MAX_FAILS=5 LOGIN_LOCK_MS=3000 LOGIN_FAIL_WINDOW_MS=60000 \
  "$NODE" src/server.js >"$ROOT/http.log" 2>&1 &
SERVER_PID=$!
cleanup() { if kill -0 "$SERVER_PID" 2>/dev/null; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi; }
trap cleanup EXIT
for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
BASE_URL="http://127.0.0.1:$PORT" DB_PATH="$ROOT/http.db" \
  JWT_SECRET_FILE="$ROOT/data/jwt.secret" \
  "$NODE" tests/security_batch1_http.js
cleanup
trap - EXIT

# 3) D1：隐私 / ST20 / 短月 / 测试隔离
rm -f "$ROOT/d1.db" "$ROOT/d1.db-wal" "$ROOT/d1.db-shm"
cp "$BASE_DB" "$ROOT/d1.db"
DB_PATH="$ROOT/d1.db" "$NODE" tests/security_batch1_d1.js

# 4) notify：forceTo 解析失败时硬拒绝（桩发送，不触网）
rm -f "$ROOT/notify.db" "$ROOT/notify.db-wal" "$ROOT/notify.db-shm"
cp "$BASE_DB" "$ROOT/notify.db"
DB_PATH="$ROOT/notify.db" "$NODE" tests/security_batch1_notify.js

# 5) staff.provision：role 跟着 tier 同步
rm -f "$ROOT/role.db" "$ROOT/role.db-wal" "$ROOT/role.db-shm"
cp "$BASE_DB" "$ROOT/role.db"
DB_PATH="$ROOT/role.db" "$NODE" tests/security_batch1_role.js

# 6) 原有单测基线（不新增失败）
echo "===== existing unit ====="
cd "$APP"
"$NODE" tests/unit-node.js || true
echo "===== position ====="
"$NODE" tests/position.test.js || true
echo "BATCH1_REMOTE_DONE"
