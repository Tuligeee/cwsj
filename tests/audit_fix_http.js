'use strict';
/* 2026-12-22 审计修复 HTTP 回归：通讯录裁剪、需求防伪造、统计越权、撤销权限、periodKey、预览无写。 */
const assert = require('assert');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const BASE = String(process.env.BASE_URL || 'http://127.0.0.1:8810').replace(/\/$/, '');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');
process.env.DB_PATH = DB_PATH;
process.env.DATA_DIR = process.env.DATA_DIR || '/tmp/cwsj-fix/data-http';
const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000');
const split = require('../src/split');
const periods = require('../src/periods');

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
  let data = null; try { data = await r.json(); } catch (_) {}
  return { status: r.status, body: data };
}
function setPassword(id, plain) {
  db.prepare('UPDATE users SET pwd_hash = ?, token_version = 0 WHERE id = ?').run(bcrypt.hashSync(plain, 10), id);
}
function readState() { return JSON.parse(db.prepare('SELECT data FROM state_doc WHERE id = 1').get().data); }
function writeState(s) {
  db.prepare("UPDATE state_doc SET version = version + 1, data = ?, updated_at = datetime('now','localtime') WHERE id = 1").run(JSON.stringify(s));
  split.syncToTables(s);
}
function findStaff(where) {
  return db.prepare("SELECT id,account,depts,tier,profile,name FROM users WHERE type='staff' AND enabled=1 AND " + where).all();
}
async function login(account, pwd) {
  const r = await req('POST', '/api/login', { account, pwd });
  assert.strictEqual(r.status, 200, 'login failed: ' + JSON.stringify(r.body));
  return r.body.token;
}

(async () => {
  const admin = db.prepare("SELECT id,account FROM users WHERE id='HQ02'").get();
  assert(admin, 'HQ02 missing');
  const ADMIN_PWD = 'AuditFix!2026';
  setPassword(admin.id, ADMIN_PWD);
  const adminToken = await login(admin.account, ADMIN_PWD);

  function deptList(u) { try { return (JSON.parse(u.depts || '[]') || []).map(String); } catch (_) { return []; } }
  function firstStore(u) { return deptList(u).find((x) => x !== 'HQ') || ''; }
  const managerList = findStaff("tier='店长' AND depts NOT LIKE '%\"HQ\"%'");
  const manager = managerList[0];
  assert(manager, 'pure store manager missing');
  const STORE = firstStore(manager);
  assert(STORE, 'manager store missing');
  const MGR_PWD = 'AuditMgr!2026';
  setPassword(manager.id, MGR_PWD);
  const mgrToken = await login(manager.account, MGR_PWD);

  const clerk = findStaff("tier='店员' AND depts NOT LIKE '%\"HQ\"%'").find((u) => deptList(u).includes(STORE));
  assert(clerk, 'store clerk missing');
  const CLERK_PWD = 'AuditClerk!2026';
  setPassword(clerk.id, CLERK_PWD);
  const clerkToken = await login(clerk.account, CLERK_PWD);

  const hq = findStaff("depts LIKE '%\"HQ\"%' AND tier='总部'").find((u) => {
    try { const p = JSON.parse(u.profile || '{}'); return !p.admin && !p.committee; } catch (_) { return false; }
  });
  assert(hq, 'ordinary HQ staff missing');
  const HQ_PWD = 'AuditHQ!2026';
  setPassword(hq.id, HQ_PWD);
  const hqToken = await login(hq.account, HQ_PWD);

  /* prepare tasks + records, mirrored because server reads split first */
  const st = readState();
  const baseTask = Object.assign({}, st.tasks[0] || {}, {
    title: 'AUDIT_TASK', content: '', cycle: 'monthly', time: '23:00', weekday: 1, monthDay: 1,
    deadline: null, startDate: '2026-01-01', stopDate: null, status: 'active', priority: 3,
    remindBeforeMin: 120, remindOverdue: true, storeIds: [STORE], creatorId: 'HQ02', creatorName: '李铭',
    dept: '管委会', createdAt: '2026-01-01T00:00:00.000Z', images: [], links: [], lookTiers: [],
  });
  const days = new Date();
  const nowKey = periods.currentPeriodKey(baseTask, new Date());
  st.tasks = (st.tasks || []).filter((x) => !/^T_AUDIT_/.test(x.id));
  st.records = (st.records || []).filter((r) => !/^T_AUDIT_/.test(r.taskId));
  const tRevoke = Object.assign({}, baseTask, { id: 'T_AUDIT_REVOKE', title: 'AUDIT_REVOKE' });
  const tHidden = Object.assign({}, baseTask, { id: 'T_AUDIT_HIDDEN', title: 'AUDIT_HIDDEN', lookTiers: ['管理组'] });
  const tBadKey = Object.assign({}, baseTask, { id: 'T_AUDIT_BADKEY', title: 'AUDIT_BADKEY' });
  st.tasks.push(tRevoke, tHidden, tBadKey);
  st.records.push(
    { id: 'R_AUDIT_REVOKE', taskId: 'T_AUDIT_REVOKE', storeId: STORE, periodKey: nowKey,
      due: new Date().toISOString(), doneAt: new Date(Date.now() - 60000).toISOString(), late: false, by: '店长', text: 'x' },
    { id: 'R_AUDIT_HIDDEN', taskId: 'T_AUDIT_HIDDEN', storeId: STORE, periodKey: nowKey,
      due: new Date().toISOString(), doneAt: new Date(Date.now() - 60000).toISOString(), late: false, by: '店长', text: 'x',
      verdicts: [{ kind: 'warn', at: new Date().toISOString(), by: 'HQ02', byName: '李铭', reason: 'secret-reason', needRedo: false, resolvedAt: null }] }
  );
  writeState(st);

  await t('staff 通讯录：去掉 account/refId，且不含 Boss 隐藏联系人', async () => {
    const raw = readState();
    const bossIds = new Set((raw.hqUsers || []).concat(raw.stores || [])
      .filter((u) => u && (u.hiddenContacts || String(u.title || '').trim().toLowerCase() === 'boss'))
      .map((u) => u.id));
    const hiddenContactIds = new Set((raw.contacts || []).filter((c) => c.refId && bossIds.has(c.refId)).map((c) => c.id));
    const r = await req('GET', '/api/bootstrap?records=lite', undefined, mgrToken);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const contacts = r.body.state.contacts || [];
    assert(Array.isArray(contacts));
    contacts.forEach((c) => {
      assert(!Object.prototype.hasOwnProperty.call(c, 'account'), 'contact account leaked: ' + JSON.stringify(c));
      assert(!Object.prototype.hasOwnProperty.call(c, 'refId'), 'contact refId leaked: ' + JSON.stringify(c));
      assert(!hiddenContactIds.has(c.id), 'boss contact leaked');
    });
  });

  await t('PUT /api/state 不能伪造需求', async () => {
    const b = await req('GET', '/api/bootstrap', undefined, hqToken);
    assert.strictEqual(b.status, 200, JSON.stringify(b.body));
    const data = b.body.state;
    data.demands = data.demands || [];
    data.demands.push({ id: 'XQ_AUDIT_FORGED', storeId: STORE, title: '伪造', status: 'confirmed',
      assign: { toId: hq.id, toName: hq.name }, createdAt: new Date().toISOString() });
    const r = await req('PUT', '/api/state', { version: b.body.version, data }, hqToken);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const after = readState();
    assert(!(after.demands || []).some((d) => d.id === 'XQ_AUDIT_FORGED'), 'forged demand was persisted');
  });

  await t('/api/stats/records：店员 403；店长看不到 lookTiers 之外任务', async () => {
    const c = await req('GET', '/api/stats/records?days=180', undefined, clerkToken);
    assert.strictEqual(c.status, 403, JSON.stringify(c.body));
    const m = await req('GET', '/api/stats/records?days=180', undefined, mgrToken);
    assert.strictEqual(m.status, 200, JSON.stringify(m.body));
    assert(!(m.body.t || []).includes('T_AUDIT_HIDDEN'), 'hidden task leaked to manager stats');
  });

  await t('record/revoke：店员 403，店长可撤销当前期', async () => {
    const c = await req('POST', '/api/record/revoke', { taskId: 'T_AUDIT_REVOKE', periodKey: nowKey }, clerkToken);
    assert.strictEqual(c.status, 403, JSON.stringify(c.body));
    const m = await req('POST', '/api/record/revoke', { taskId: 'T_AUDIT_REVOKE', periodKey: nowKey }, mgrToken);
    assert.strictEqual(m.status, 200, JSON.stringify(m.body));
    const s = readState();
    assert(!(s.records || []).some((r) => r.id === 'R_AUDIT_REVOKE'), 'record should be removed');
  });

  await t('record/submit：非法 periodKey 被 400 拒绝', async () => {
    const r = await req('POST', '/api/record/submit', { taskId: 'T_AUDIT_BADKEY', periodKey: 'garbage-key', text: 'x' }, mgrToken);
    assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    const s = readState();
    assert(!(s.records || []).some((x) => x.taskId === 'T_AUDIT_BADKEY'), 'invalid key should not write');
  });

  await t('/api/notify/preview 不写 notify_log', async () => {
    const before = db.prepare('SELECT COUNT(*) c FROM notify_log').get().c;
    const r = await req('GET', '/api/notify/preview', undefined, adminToken);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const after = db.prepare('SELECT COUNT(*) c FROM notify_log').get().c;
    assert.strictEqual(after, before, 'preview changed notify_log count ' + before + '→' + after);
  });

  await t('health 响应不暴露数据库路径', async () => {
    const r = await req('GET', '/api/health');
    assert.strictEqual(r.status, 200);
    assert(r.body && r.body.ok === true);
    assert(!Object.prototype.hasOwnProperty.call(r.body, 'db'), 'health leaks db path');
  });

  console.log('\nAUDIT FIX HTTP 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  if (fail) console.log(failures.join('\n'));
  db.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('RUNNER ERROR', e && e.stack || e); process.exit(2); });
