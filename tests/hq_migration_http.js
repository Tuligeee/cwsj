'use strict';
/* Plan02：bootstrap/people API 隔离验证。
   必须在复制库 + 独立进程 + NOTIFY_OFF=1 下运行；本脚本不调用发送接口。 */
const assert = require('assert');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const BASE = String(process.env.BASE_URL || 'http://127.0.0.1:8798').replace(/\/$/, '');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');
const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000');

let pass = 0, fail = 0;
const failures = [];
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}
async function req(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { status: r.status, body: data };
}
async function login(account, pwd) { return req('POST', '/api/login', { account, pwd }); }
function setPassword(id, plain) {
  const row = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!row) throw new Error('missing user ' + id);
  db.prepare('UPDATE users SET pwd_hash = ?, token_version = 0 WHERE id = ?').run(bcrypt.hashSync(plain, 10), id);
}

(async () => {
  console.log('BASE', BASE);
  const admin = db.prepare("SELECT id,account,name FROM users WHERE id = 'HQ02'").get();
  assert(admin, 'HQ02 missing');
  const ADMIN_PASSWORD = 'Plan02Admin!2026';
  setPassword(admin.id, ADMIN_PASSWORD);

  const storeUser = db.prepare(
    "SELECT id,account,name FROM users WHERE type='staff' AND enabled=1 AND depts NOT LIKE '%\"HQ\"%' LIMIT 1"
  ).get();
  if (storeUser) setPassword(storeUser.id, 'Plan02Store!2026');

  let token = '';
  let boot = null;

  await t('现有 HQ 账号密码登录成功', async () => {
    const r = await login(admin.account, ADMIN_PASSWORD);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert(r.body && r.body.token, 'token missing');
    token = r.body.token;
  });

  await t('bootstrap 不返回旧 hq，返回 users 派生的 hqUsers', async () => {
    const r = await req('GET', '/api/bootstrap', undefined, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    boot = r.body;
    assert.strictEqual(Object.prototype.hasOwnProperty.call(boot.state, 'hq'), false, 'state.hq leaked');
    assert(Array.isArray(boot.state.hqUsers) && boot.state.hqUsers.length > 0, 'hqUsers missing');
    const names = boot.state.hqUsers.map((u) => u.name);
    ['乐洪武', '紫水晶', '张文华', '杨康', '肖尧', '徐成明', '吴松'].forEach((n) => {
      assert(names.includes(n), 'hqUsers missing ' + n);
    });
    assert.strictEqual(boot.state.hqUsers.find((u) => u.id === 'HQ19').noNotify, true, 'Andy noNotify in bootstrap');
  });

  await t('人员选项返回 hqDepts（总部 + 旧部门）', async () => {
    const r = await req('GET', '/api/admin/people/options', undefined, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert(Array.isArray(r.body.hqDepts), 'hqDepts missing');
    ['总部', '技术部', '人事部'].forEach((d) => assert(r.body.hqDepts.includes(d), 'hqDepts missing ' + d));
  });

  await t('GET people 返回 Andy 的 noNotify 和 hqDept', async () => {
    const r = await req('GET', '/api/admin/people?limit=1000', undefined, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const andy = (r.body.rows || []).find((u) => u.id === 'HQ19');
    assert(andy, 'Andy not in people rows');
    assert.strictEqual(andy.noNotify, true, 'Andy noNotify');
    assert.strictEqual(andy.hqDept, '管委会', 'Andy hqDept');
  });

  await t('PATCH 只改 noNotify 可保存并回读', async () => {
    let r = await req('PATCH', '/api/admin/people/HQ19', { noNotify: false }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.row.noNotify, false, 'PATCH noNotify false');
    r = await req('PATCH', '/api/admin/people/HQ19', { noNotify: true }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.row.noNotify, true, 'PATCH noNotify true');
  });

  await t('PATCH 只改 hqDept 可保存并回读，非法部门拒绝', async () => {
    let r = await req('PATCH', '/api/admin/people/HQ19', { hqDept: '技术部' }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.row.hqDept, '技术部', 'PATCH hqDept');
    r = await req('PATCH', '/api/admin/people/HQ19', { hqDept: '不存在部门' }, token);
    assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    /* 恢复到原值，避免影响后续同一复制库验收 */
    r = await req('PATCH', '/api/admin/people/HQ19', { hqDept: '管委会' }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  });

  let createdId = '';
  await t('POST 新 HQ 人员带 hqDept/noNotify 并进入 bootstrap hqUsers', async () => {
    const mobile = '139' + String(Date.now()).slice(-8);
    const r = await req('POST', '/api/admin/people', {
      name: 'Plan02验收', mobile, depts: ['HQ'], tier: '总部', enabled: 1,
      position: '验收', admin: false, committee: false, noNotify: true, hqDept: '技术部',
    }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    createdId = r.body.row.id;
    assert.strictEqual(r.body.row.hqDept, '技术部');
    assert.strictEqual(r.body.row.noNotify, true);
    const b = await req('GET', '/api/bootstrap', undefined, token);
    assert.strictEqual(b.status, 200);
    assert(b.body.state.hqUsers.some((u) => u.id === createdId), 'new HQ user not in hqUsers');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(b.body.state, 'hq'), false, 'hq leaked');
  });

  if (createdId) {
    await t('清理新建验收账号', async () => {
      const r = await req('DELETE', '/api/admin/people/' + createdId, undefined, token);
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    });
  }

  await t('旧 /api/admin/hq 写接口返回 410', async () => {
    const r = await req('POST', '/api/admin/hq', {
      mode: 'create', patch: { account: 'HQMIG', name: '旧接口测试', pwd: '123456' },
    }, token);
    assert.strictEqual(r.status, 410, JSON.stringify(r.body));
  });

  await t('门店人员 bootstrap 的 hqUsers 为空', async () => {
    if (!storeUser) return;
    const lr = await login(storeUser.account, 'Plan02Store!2026');
    assert.strictEqual(lr.status, 200, JSON.stringify(lr.body));
    const b = await req('GET', '/api/bootstrap', undefined, lr.body.token);
    assert.strictEqual(b.status, 200, JSON.stringify(b.body));
    assert.strictEqual(Object.prototype.hasOwnProperty.call(b.body.state, 'hq'), false, 'store state.hq leaked');
    assert(Array.isArray(b.body.state.hqUsers) && b.body.state.hqUsers.length === 0, 'store hqUsers should be empty');
  });

  await t('PUT state 回写不保存 hqUsers，旧 hq 备份仍保留', async () => {
    const b = await req('GET', '/api/bootstrap', undefined, token);
    assert.strictEqual(b.status, 200, JSON.stringify(b.body));
    const data = b.body.state;
    assert(Array.isArray(data.hqUsers), 'bootstrap hqUsers missing');
    const put = await req('PUT', '/api/state', { version: b.body.version, data }, token);
    assert.strictEqual(put.status, 200, JSON.stringify(put.body));
    const raw = db.prepare('SELECT data FROM state_doc WHERE id = 1').get();
    const saved = JSON.parse(raw.data);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(saved, 'hqUsers'), false, 'hqUsers persisted');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(saved, 'hq'), true, 'old hq backup removed');
  });

  db.close();
  console.log('\nHQ MIGRATION HTTP 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  if (fail) console.log(failures.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('RUNNER ERROR', e && e.stack || e); process.exit(2); });
