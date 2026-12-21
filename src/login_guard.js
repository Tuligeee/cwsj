'use strict';
/* 登录失败限速（2026-12-21，批次1 F1）
   背景：/api/login 原来没有失败频控，且 bcrypt.compareSync 阻塞事件循环。
   这里只做进程内计数；stg/生产当前都是单进程 Node。
   默认：同一账号 10 分钟内失败 5 次，锁定 10 分钟；成功登录清零。 */

const MAX_FAILS = Math.max(1, Number(process.env.LOGIN_MAX_FAILS) || 5);
const WINDOW_MS = Math.max(1000, Number(process.env.LOGIN_FAIL_WINDOW_MS) || 10 * 60 * 1000);
const LOCK_MS = Math.max(1000, Number(process.env.LOGIN_LOCK_MS) || 10 * 60 * 1000);
const MAX_ENTRIES = Math.max(100, Number(process.env.LOGIN_GUARD_MAX_ENTRIES) || 5000);

const attempts = new Map();

function keyOf(account) {
  return String(account || '').trim().toLowerCase();
}

function prune(now) {
  if (attempts.size <= MAX_ENTRIES) return;
  for (const [k, v] of attempts) {
    if (!v || (v.lockUntil && v.lockUntil <= now) || (v.expiresAt && v.expiresAt <= now)) attempts.delete(k);
  }
  while (attempts.size > MAX_ENTRIES) {
    const first = attempts.keys().next();
    if (first.done) break;
    attempts.delete(first.value);
  }
}

/** 返回 { locked, retryAfter }。retryAfter 单位秒。 */
function check(account) {
  const now = Date.now();
  prune(now);
  const k = keyOf(account);
  const v = attempts.get(k);
  if (!v) return { locked: false, retryAfter: 0 };
  if (v.lockUntil && v.lockUntil > now) {
    return { locked: true, retryAfter: Math.ceil((v.lockUntil - now) / 1000) };
  }
  if (v.lockUntil && v.lockUntil <= now) {
    attempts.delete(k);
    return { locked: false, retryAfter: 0 };
  }
  if (v.expiresAt && v.expiresAt <= now) {
    attempts.delete(k);
    return { locked: false, retryAfter: 0 };
  }
  return { locked: false, retryAfter: 0 };
}

/** 记录一次失败；达到阈值时开始锁定。返回 { locked, retryAfter, fails }。 */
function fail(account) {
  const now = Date.now();
  prune(now);
  const k = keyOf(account);
  let v = attempts.get(k);
  if (!v || (v.expiresAt && v.expiresAt <= now) || (v.lockUntil && v.lockUntil <= now)) {
    v = { fails: 0, expiresAt: now + WINDOW_MS, lockUntil: 0 };
  }
  v.fails += 1;
  if (v.fails >= MAX_FAILS) {
    v.lockUntil = now + LOCK_MS;
    v.expiresAt = v.lockUntil + WINDOW_MS;
  }
  attempts.set(k, v);
  return {
    locked: !!(v.lockUntil && v.lockUntil > now),
    retryAfter: v.lockUntil && v.lockUntil > now ? Math.ceil((v.lockUntil - now) / 1000) : 0,
    fails: v.fails,
  };
}

function success(account) {
  attempts.delete(keyOf(account));
}

/** 仅供测试/诊断；生产不调用。 */
function reset() {
  attempts.clear();
}

function stats() {
  return { size: attempts.size, max: MAX_ENTRIES, maxFails: MAX_FAILS, windowMs: WINDOW_MS, lockMs: LOCK_MS };
}

module.exports = { check, fail, success, reset, stats, keyOf };
