'use strict';
/* HTTP 提交接口回归：任务已过结束日期后，/api/record/submit 必须拒绝。
   运行在隔离副本库 + 独立端口；不触网。 */
const assert = require('assert');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const BASE = String(process.env.BASE_URL || 'http://127.0.0.1:8802').replace(/\/$/, '');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');
const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000');

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + (e && e.message)); }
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

(async () => {
  const account = '13437992702';
  const pwd = 'StopDateTest!2026';
  const row = db.prepare('SELECT id FROM users WHERE id = ?').get('P012005352603844073');
  assert(row, 'test staff user missing');
  db.prepare('UPDATE users SET pwd_hash = ?, token_version = 0 WHERE id = ?').run(bcrypt.hashSync(pwd, 10), 'P012005352603844073');

  const lr = await req('POST', '/api/login', { account, pwd });
  assert.strictEqual(lr.status, 200, 'login failed: ' + JSON.stringify(lr.body));
  assert(lr.body && lr.body.token, 'login token missing');
  const token = lr.body.token;
  function hasRecord(taskId, periodKey) {
    const data = JSON.parse(db.prepare('SELECT data FROM state_doc WHERE id = 1').get().data);
    return (data.records || []).some((r) => r.taskId === taskId && r.periodKey === periodKey);
  }

  await t('已过结束日期的任务：提交被 400 拒绝', async () => {
    const r = await req('POST', '/api/record/submit', { taskId: 'T_STOP_TEST', periodKey: '2026-12', text: 'stop test' }, token);
    assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    assert(String(r.body && r.body.msg || '').includes('已结束'), JSON.stringify(r.body));
    assert(!hasRecord('T_STOP_TEST', '2026-12'), 'record should not be written');
  });
  await t('未过结束日期的对照任务：提交仍正常 200', async () => {
    const r = await req('POST', '/api/record/submit', { taskId: 'T_KEEP_TEST', periodKey: '2026-12', text: 'keep test' }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body && r.body.ok, true, JSON.stringify(r.body));
    assert(hasRecord('T_KEEP_TEST', '2026-12'), 'record should be written');
  });

  db.close();
  console.log(JSON.stringify({ pass, fail }));
  if (fail) process.exit(1);
})().catch((e) => { console.error('RUNNER ERROR', e && e.stack || e); process.exit(2); });
