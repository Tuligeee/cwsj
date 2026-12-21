'use strict';
/* 批次1 隔离实例 HTTP 验证（F1/F4/F5/P1#17）
   运行环境必须是复制库 + 独立进程 + NOTIFY_OFF=1；本脚本不调用任何通知/钉钉发送接口。 */
const assert = require('assert');
const fs = require('fs');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const BASE = String(process.env.BASE_URL || 'http://127.0.0.1:8795').replace(/\/$/, '');
const DB_PATH = process.env.DB_PATH;
const SECRET_FILE = process.env.JWT_SECRET_FILE;
if (!DB_PATH) throw new Error('DB_PATH is required');
const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}
async function tAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}

async function req(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const t0 = Date.now();
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { status: r.status, body: data, headers: r.headers, ms: Date.now() - t0 };
}
async function healthMs() {
  const t0 = Date.now();
  const r = await fetch(BASE + '/api/health');
  await r.text();
  if (r.status !== 200) throw new Error('health ' + r.status);
  return Date.now() - t0;
}
function p95(arr) {
  const a = arr.slice().sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.max(0, Math.ceil(a.length * 0.95) - 1))];
}
function setPassword(id, plain) {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!row) throw new Error('no user ' + id);
  db.prepare('UPDATE users SET pwd_hash = ?, token_version = 0 WHERE id = ?').run(bcrypt.hashSync(plain, 10), id);
  return row;
}
function user(id) { return db.prepare('SELECT * FROM users WHERE id = ?').get(id); }

async function login(account, pwd) {
  return req('POST', '/api/login', { account, pwd });
}

(async () => {
  console.log('BASE', BASE);
  const adminRow = user('HQ02');
  const limitRow = user('HQ01');
  const resetRow = user('HQ03');
  const oldTokenRow = user('HQ04');
  assert(adminRow && limitRow && resetRow && oldTokenRow, 'test users missing');

  const ADMIN_PASS = 'Batch1Admin!2026';
  const ADMIN_PASS2 = 'Batch1Admin!2027';
  const LIMIT_PASS = 'Batch1Limit!2026';
  const RESET_PASS = 'Batch1Reset!2027';
  const OLDTV_PASS = 'Batch1OldTv!2027';
  setPassword('HQ02', ADMIN_PASS);
  setPassword('HQ01', LIMIT_PASS);
  setPassword('HQ03', RESET_PASS);
  setPassword('HQ04', OLDTV_PASS);

  await tAsync('健康检查', async () => {
    const r = await req('GET', '/api/health');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.ok, true);
  });

  /* ---------- F1：失败限速和异步 bcrypt ---------- */
  const baseHealth = [];
  for (let i = 0; i < 15; i++) baseHealth.push(await healthMs());

  await tAsync('F1 连续失败 4 次仍 401，第 5 次锁定 429', async () => {
    for (let i = 0; i < 4; i++) {
      const r = await login(limitRow.account, 'definitely-wrong-' + i);
      assert.strictEqual(r.status, 401, 'attempt ' + (i + 1));
    }
    const r5 = await login(limitRow.account, 'definitely-wrong-4');
    assert.strictEqual(r5.status, 429);
    assert(r5.body && r5.body.code === 'LOGIN_LOCKED');
    assert(Number(r5.headers.get('retry-after')) >= 1);
  });

  await tAsync('F1 锁定期内正确密码也返回 429；过期后恢复', async () => {
    const blocked = await login(limitRow.account, LIMIT_PASS);
    assert.strictEqual(blocked.status, 429);
    await sleep(3300);
    const ok = await login(limitRow.account, LIMIT_PASS);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert(ok.body && ok.body.token);
  });

  await tAsync('F1 4 并发错误密码期间 /api/health 保持响应（worker bcrypt）', async () => {
    const perfRows = db.prepare(
      "SELECT id,account FROM users WHERE type='staff' AND enabled=1 AND depts LIKE '%\"HQ\"%' " +
      "AND COALESCE(account,'') <> '' AND id NOT IN ('HQ01','HQ02','HQ03','HQ04') LIMIT 4"
    ).all();
    assert(perfRows.length === 4, 'not enough HQ accounts for latency test');
    const pings = [];
    for (let i = 0; i < 60; i++) {
      pings.push((async () => { if (i) await sleep(i * 8); return healthMs(); })());
    }
    /* 每轮严格 4 个并发错误密码；4 轮让每个测试账号累计 4 次失败但不触发锁定。 */
    const rounds = [];
    for (let round = 0; round < 4; round++) {
      rounds.push((async () => {
        if (round) await sleep(round * 200);
        return Promise.all(perfRows.map((row) => login(row.account, 'wrong-latency-' + round)));
      })());
    }
    const [pingMs, loginRounds] = await Promise.all([Promise.all(pings), Promise.all(rounds)]);
    for (const round of loginRounds) for (const r of round) assert.strictEqual(r.status, 401);
    const p = p95(pingMs);
    const baseline = p95(baseHealth);
    console.log('F1 health p95 baseline=' + baseline + 'ms, under 4-way wrong-password load=' + p + 'ms');
    assert(p < 500, 'health p95 too high under load: ' + p);
  });

  /* ---------- F4：改密/重置吊销旧 JWT ---------- */
  let adminTokenA = '';
  let adminTokenB = '';
  let account3Token = '';
  let noTvToken = '';
  await tAsync('F4 管理员登录、用户登录和旧版无 tv token 可用', async () => {
    const a = await login(adminRow.account, ADMIN_PASS);
    assert.strictEqual(a.status, 200);
    adminTokenA = a.body.token;
    const a1 = await req('GET', '/api/bootstrap', undefined, adminTokenA);
    assert.strictEqual(a1.status, 200);

    const b = await login(resetRow.account, RESET_PASS);
    assert.strictEqual(b.status, 200);
    account3Token = b.body.token;

    assert(SECRET_FILE && fs.existsSync(SECRET_FILE), 'secret file missing: ' + SECRET_FILE);
    const secret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    noTvToken = jwt.sign({ uid: oldTokenRow.id, t: oldTokenRow.type }, secret, { expiresIn: '1h' });
    const oldOk = await req('GET', '/api/bootstrap', undefined, noTvToken);
    assert.strictEqual(oldOk.status, 200, 'old no-tv token should remain valid before password change');
  });

  await tAsync('F4 本人改密：旧 token 401，新 token 可用，旧密码失效', async () => {
    const ch = await req('POST', '/api/change-password', { oldPwd: ADMIN_PASS, newPwd: ADMIN_PASS2 }, adminTokenA);
    assert.strictEqual(ch.status, 200, JSON.stringify(ch.body));
    adminTokenB = ch.body.token;
    assert(adminTokenB, 'new token missing');

    const oldA = await req('GET', '/api/bootstrap', undefined, adminTokenA);
    assert.strictEqual(oldA.status, 401);
    assert.strictEqual(oldA.body.code, 'TOKEN_REVOKED');

    const newB = await req('GET', '/api/bootstrap', undefined, adminTokenB);
    assert.strictEqual(newB.status, 200);

    const oldLogin = await login(adminRow.account, ADMIN_PASS);
    assert.strictEqual(oldLogin.status, 401);
    const newLogin = await login(adminRow.account, ADMIN_PASS2);
    assert.strictEqual(newLogin.status, 200);
  });

  await tAsync('F4 管理员重置密码：目标旧 token 失效，管理员不受影响', async () => {
    const reset = await req('POST', '/api/admin/password', { id: 'HQ03', newPwd: RESET_PASS + 'x' }, adminTokenB);
    assert.strictEqual(reset.status, 200, JSON.stringify(reset.body));
    const old3 = await req('GET', '/api/bootstrap', undefined, account3Token);
    assert.strictEqual(old3.status, 401);
    const relog = await login(resetRow.account, RESET_PASS + 'x');
    assert.strictEqual(relog.status, 200);
    const adminOk = await req('GET', '/api/bootstrap', undefined, adminTokenB);
    assert.strictEqual(adminOk.status, 200);
  });

  await tAsync('F4 旧版无 tv token 在重置密码后失效', async () => {
    const reset = await req('POST', '/api/admin/password', { id: 'HQ04', newPwd: OLDTV_PASS + 'x' }, adminTokenB);
    assert.strictEqual(reset.status, 200, JSON.stringify(reset.body));
    const oldNoTv = await req('GET', '/api/bootstrap', undefined, noTvToken);
    assert.strictEqual(oldNoTv.status, 401);
    assert.strictEqual(oldNoTv.body.code, 'TOKEN_REVOKED');
  });

  /* ---------- F5：任务归属字段白名单 ---------- */
  let taskId = '';
  let taskVersion = 0;
  await tAsync('F5 新建任务伪造 creator/dept/status 被服务端覆盖', async () => {
    taskId = 'T_SEC_' + Date.now().toString(36);
    const task = {
      id: taskId, title: 'SECURITY TASK', content: 'batch1', cycle: 'daily', time: '23:00',
      dueNextDay: false, showFrom: null, weekday: 1, monthDay: 1, deadline: null,
      storeIds: ['ST01'], priority: 1, privacy: false, visibleTo: [], lookTiers: [],
      remindBeforeMin: 0, remindOverdue: false, images: [], links: [],
      startDate: '2026-01-01', stopDate: null,
      creatorId: 'HQ03', creatorName: '伪造创建人', dept: '伪造部门',
      createdAt: '2000-01-01T00:00:00.000Z', status: 'stopped', stoppedAt: '2000-01-01T00:00:00.000Z',
    };
    const r = await req('POST', '/api/tasks', { task }, adminTokenB);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const got = r.body.task;
    taskVersion = r.body.version;
    assert.strictEqual(got.creatorId, 'HQ02');
    assert.strictEqual(got.creatorName, '李铭');
    assert.strictEqual(got.dept, '管委会');
    assert.strictEqual(got.status, 'active');
    assert.strictEqual(got.stoppedAt, null);
    assert.notStrictEqual(got.createdAt, '2000-01-01T00:00:00.000Z');
  });

  await tAsync('P1#17 任务写入生成快照且 actor 正确', async () => {
    const row = db.prepare('SELECT actor, summary FROM state_snapshots WHERE version = ? ORDER BY id DESC LIMIT 1').get(taskVersion);
    assert(row, 'no snapshot for version ' + taskVersion);
    assert.strictEqual(row.actor, 'HQ02');
  });

  await tAsync('F5 PATCH 不能改归属/状态；业务字段可改', async () => {
    const patch = {
      title: 'SECURITY TASK UPDATED', creatorId: 'HQ03', creatorName: 'hacker',
      dept: 'hack', status: 'stopped', stoppedAt: '2000-01-01T00:00:00.000Z', id: 'T_OTHER',
    };
    const r = await req('PATCH', '/api/tasks/' + encodeURIComponent(taskId), { patch }, adminTokenB);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const got = r.body.task;
    assert.strictEqual(got.title, 'SECURITY TASK UPDATED');
    assert.strictEqual(got.creatorId, 'HQ02');
    assert.strictEqual(got.dept, '管委会');
    assert.strictEqual(got.status, 'active');
    assert.strictEqual(got.id, taskId);
  });

  await tAsync('F5 整份 PUT 也不能改任务归属字段', async () => {
    const b = await req('GET', '/api/bootstrap', undefined, adminTokenB);
    assert.strictEqual(b.status, 200);
    const state = b.body.state;
    const t1 = state.tasks.find((x) => x.id === taskId);
    assert(t1, 'task not in bootstrap');
    t1.creatorId = 'HQ03';
    t1.creatorName = 'PUT伪造';
    t1.dept = '伪造部门';
    const save = await req('PUT', '/api/state', { version: b.body.version, data: state }, adminTokenB);
    assert.strictEqual(save.status, 200, JSON.stringify(save.body));
    const b2 = await req('GET', '/api/bootstrap', undefined, adminTokenB);
    const t2 = b2.body.state.tasks.find((x) => x.id === taskId);
    assert.strictEqual(t2.creatorId, 'HQ02');
    assert.strictEqual(t2.dept, '管委会');
  });

  console.log('\nBATCH1 HTTP 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  if (fail) console.log(failures.join('\n'));
  db.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('RUNNER ERROR', e && e.stack || e);
  try { db.close(); } catch (_) {}
  process.exit(2);
});
