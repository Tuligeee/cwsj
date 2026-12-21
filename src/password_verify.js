'use strict';
/* 批次1 F1：密码校验 worker 池。
   背景：项目用的是纯 JS 的 bcryptjs，await bcrypt.compare() 只能切分计算，
   仍会和主事件循环抢 CPU。登录失败压测时 /api/health 的 p95 从 7ms 涨到 ~950ms。
   这里用 Node 内置 worker_threads 把 compareSync 放到独立线程，主线程不参与哈希。
   不新增依赖；worker 数量默认最多 2 个，2 核机器只开 1 个。 */
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

let pool = null;
let seq = 1;
const queue = [];
let inflight = 0;

function workerCount() {
  const raw = Number(process.env.LOGIN_BCRYPT_WORKERS);
  if (Number.isInteger(raw) && raw > 0) return Math.min(8, raw);
  const cpus = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : ((os.cpus() || []).length || 2);
  return Math.max(1, Math.min(2, cpus - 1));
}

function rejectAll(err) {
  while (queue.length) {
    const j = queue.shift();
    j.reject(err);
  }
}

function spawnWorker() {
  let w;
  try {
    w = new Worker(path.join(__dirname, 'password_worker.js'));
  } catch (e) {
    return null;
  }
  w._busy = false;
  w._current = null;
  w._failed = false;
  w.on('message', (msg) => {
    const j = w._current;
    w._current = null;
    w._busy = false;
    if (j) {
      inflight = Math.max(0, inflight - 1);
      if (msg && msg.ok) j.resolve(msg.match === true);
      else j.reject(new Error((msg && msg.error) || '密码校验失败'));
    }
    pump();
  });
  w.on('error', (e) => failWorker(w, e));
  w.on('exit', (code) => { if (!w._failed) failWorker(w, new Error('password worker exited ' + code)); });
  return w;
}

function failWorker(w, err) {
  if (w._failed) return;
  w._failed = true;
  if (w._current) {
    const j = w._current;
    w._current = null;
    inflight = Math.max(0, inflight - 1);
    j.reject(err || new Error('password worker failed'));
  }
  if (pool) {
    const i = pool.indexOf(w);
    if (i >= 0) pool.splice(i, 1);
  }
  try { w.terminate(); } catch (e) {}
  pump();
}

function pump() {
  if (!pool || !pool.length) {
    if (queue.length) {
      rejectAll(new Error('密码校验线程不可用'));
    }
    return;
  }
  while (queue.length) {
    const w = pool.find((x) => x && !x._busy && !x._failed);
    if (!w) return;
    const j = queue.shift();
    w._busy = true;
    w._current = j;
    inflight++;
    w.postMessage({ id: j.id, plain: j.plain, hash: j.hash });
  }
}

function ensurePool() {
  if (pool) return;
  const n = workerCount();
  pool = [];
  for (let i = 0; i < n; i++) {
    const w = spawnWorker();
    if (w) pool.push(w);
  }
  if (!pool.length) throw new Error('无法启动密码校验线程');
}

/** 用 worker 校验密码；返回 Promise<boolean>。 */
function verify(plain, hash) {
  return new Promise((resolve, reject) => {
    try {
      ensurePool();
    } catch (e) {
      return reject(e);
    }
    const j = { id: seq++, plain: String(plain), hash: String(hash), resolve, reject };
    queue.push(j);
    pump();
  });
}

function stats() {
  return { workers: pool ? pool.length : 0, queued: queue.length, inflight };
}

module.exports = { verify, stats, workerCount };
