#!/bin/bash
# Plan02 隔离验证（在 stg 主机的 /tmp 副本里跑）
# 不触碰 /opt/cwsj-stg 数据，不发送任何钉钉消息。
set -euo pipefail

ROOT="${ROOT:-/tmp/cwsj-plan02}"
APP="$ROOT/app"
NODE="/opt/node-v22.14.0-linux-x64/bin/node"
BASE_DB="${BASE_DB:?BASE_DB required}"
PORT_BATCH1="${TEST_PORT_BATCH1:-8798}"
PORT_PLAN02="${TEST_PORT_PLAN02:-8799}"
PORT_GZIP="${TEST_PORT_GZIP:-8797}"

if [ ! -e "$APP/node_modules" ]; then ln -s /opt/cwsj-stg/node_modules "$APP/node_modules"; fi

SERVER_PID=""
cleanup_server() {
  if [ -n "${SERVER_PID:-}" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup_server EXIT

fresh_db() {
  rm -f "$1" "$1-wal" "$1-shm"
  cp "$BASE_DB" "$1"
}

run_batch1_http() {
  local tag=batch1
  local db="$ROOT/$tag.db"
  local data="$ROOT/data-$tag"
  rm -rf "$data"; mkdir -p "$data"
  fresh_db "$db"
  cd "$APP"
  NOTIFY_OFF=1 DING_AUTO_SYNC=0 HOST=127.0.0.1 PORT="$PORT_BATCH1" \
    DB_PATH="$db" DATA_DIR="$data" WEB_DIR="$APP/web" \
    LOGIN_MAX_FAILS=5 LOGIN_LOCK_MS=3000 LOGIN_FAIL_WINDOW_MS=60000 \
    "$NODE" src/server.js >"$ROOT/batch1-http.log" 2>&1 &
  SERVER_PID=$!
  for i in $(seq 1 50); do
    if curl -fsS "http://127.0.0.1:$PORT_BATCH1/api/health" >/dev/null 2>&1; then break; fi
    sleep 0.4
  done
  BASE_URL="http://127.0.0.1:$PORT_BATCH1" DB_PATH="$db" \
    JWT_SECRET_FILE="$data/jwt.secret" "$NODE" tests/security_batch1_http.js
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
}

run_plan02_http() {
  local tag=plan02
  local db="$ROOT/$tag.db"
  local data="$ROOT/data-$tag"
  rm -rf "$data"; mkdir -p "$data"
  fresh_db "$db"
  cd "$APP"
  NOTIFY_OFF=1 DING_AUTO_SYNC=0 HOST=127.0.0.1 PORT="$PORT_PLAN02" \
    DB_PATH="$db" DATA_DIR="$data" WEB_DIR="$APP/web" \
    "$NODE" src/server.js >"$ROOT/plan02-http.log" 2>&1 &
  SERVER_PID=$!
  for i in $(seq 1 50); do
    if curl -fsS "http://127.0.0.1:$PORT_PLAN02/api/health" >/dev/null 2>&1; then break; fi
    sleep 0.4
  done
  BASE_URL="http://127.0.0.1:$PORT_PLAN02" DB_PATH="$db" \
    JWT_SECRET_FILE="$data/jwt.secret" "$NODE" tests/hq_migration_http.js
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
}

run_gzip_http() {
  local tag=gzip
  local db="$ROOT/$tag.db"
  local data="$ROOT/data-$tag"
  rm -rf "$data"; mkdir -p "$data"
  fresh_db "$db"
  cd "$APP"
  NOTIFY_OFF=1 DING_AUTO_SYNC=0 HOST=127.0.0.1 PORT="$PORT_GZIP" \
    DB_PATH="$db" DATA_DIR="$data" WEB_DIR="$APP/web" \
    "$NODE" src/server.js >"$ROOT/gzip-http.log" 2>&1 &
  SERVER_PID=$!
  for i in $(seq 1 50); do
    if curl -fsS "http://127.0.0.1:$PORT_GZIP/api/health" >/dev/null 2>&1; then break; fi
    sleep 0.4
  done
  BASE_URL="http://127.0.0.1:$PORT_GZIP" DB_PATH="$db" \
    "$NODE" tests/api_gzip_http.js
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
}

echo "===== login guard ====="
"$NODE" "$APP/tests/login-guard.test.js"

echo "===== unit ====="
"$NODE" "$APP/tests/unit-node.js"

echo "===== position ====="
"$NODE" "$APP/tests/position.test.js"

echo "===== hq roster (unit) ====="
fresh_db "$ROOT/hq.db"
DB_PATH="$ROOT/hq.db" "$NODE" "$APP/tests/hq_migration.test.js"

echo "===== hq notify (unit) ====="
fresh_db "$ROOT/hqnotify.db"
DB_PATH="$ROOT/hqnotify.db" "$NODE" "$APP/tests/hq_migration_notify.test.js"

echo "===== D1 ====="
fresh_db "$ROOT/d1.db"
DB_PATH="$ROOT/d1.db" "$NODE" "$APP/tests/security_batch1_d1.js"

echo "===== notify ====="
fresh_db "$ROOT/notify.db"
DB_PATH="$ROOT/notify.db" "$NODE" "$APP/tests/security_batch1_notify.js"

echo "===== role ====="
fresh_db "$ROOT/role.db"
DB_PATH="$ROOT/role.db" "$NODE" "$APP/tests/security_batch1_role.js"

echo "===== batch1 HTTP ====="
run_batch1_http

echo "===== Plan02 HTTP ====="
run_plan02_http

echo "===== API gzip HTTP ====="
run_gzip_http

echo "PLAN02_REMOTE_DONE"
