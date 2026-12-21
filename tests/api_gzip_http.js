'use strict';
/* 2026-12-21 进系统速度：API JSON gzip 验证。
   域名反代会吞掉 Accept-Encoding，所以浏览器用 _gzip=1 显式开关；
   本测试用裸 http 请求，确认服务端在没有 Accept-Encoding 时也会按开关压缩。
   必须在复制库 + 独立进程 + NOTIFY_OFF=1 下运行；不调用发送接口。 */
const assert = require('assert');
const http = require('http');
const zlib = require('zlib');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const BASE = String(process.env.BASE_URL || 'http://127.0.0.1:8799').replace(/\/$/, '');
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

function rawGet(path, headers) {
  const u = new URL(BASE + path);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: 'GET',
      headers: Object.assign({}, headers || {}),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function decodeJson(res) {
  let raw = res.body;
  if (String(res.headers['content-encoding'] || '').toLowerCase() === 'gzip') raw = zlib.gunzipSync(raw);
  return JSON.parse(raw.toString('utf8'));
}

(async () => {
  console.log('BASE', BASE);
  const admin = db.prepare("SELECT id,account FROM users WHERE id='HQ02'").get();
  assert(admin, 'HQ02 missing');
  const pwd = 'ApiGzip!2026';
  db.prepare('UPDATE users SET pwd_hash = ?, token_version = 0 WHERE id = ?').run(bcrypt.hashSync(pwd, 10), admin.id);
  const lr = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: admin.account, pwd }),
  });
  const lj = await lr.json();
  assert(lr.ok && lj.token, 'login failed');
  const token = lj.token;
  const auth = { Authorization: 'Bearer ' + token };

  await t('小 JSON 即使带 _gzip=1 也不压缩', async () => {
    const r = await rawGet('/api/health?_gzip=1', { Accept: 'application/json' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers['content-encoding'], undefined);
    assert.strictEqual(decodeJson(r).ok, true);
  });

  let rawBoot;
  await t('不传 Accept-Encoding 和开关时 bootstrap 仍为明文', async () => {
    const r = await rawGet('/api/bootstrap', Object.assign({ Accept: 'application/json' }, auth));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers['content-encoding'], undefined);
    rawBoot = r.body;
    const j = decodeJson(r);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(j.state, 'hq'), false);
    assert(Array.isArray(j.state.hqUsers) && j.state.hqUsers.length > 0);
  });

  await t('_gzip=1 无 Accept-Encoding 时 bootstrap 压成 gzip 且内容一致', async () => {
    const r = await rawGet('/api/bootstrap?_gzip=1', Object.assign({ Accept: 'application/json' }, auth));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(String(r.headers['content-encoding'] || '').toLowerCase(), 'gzip');
    assert.strictEqual(r.headers['content-type'], 'application/json; charset=utf-8');
    assert(String(r.headers.vary || '').toLowerCase().includes('accept-encoding'), 'Vary missing');
    assert(r.body.length < rawBoot.length / 2, 'gzip did not shrink bootstrap enough: ' + r.body.length + ' vs ' + rawBoot.length);
    const j = decodeJson(r);
    assert(Array.isArray(j.state.hqUsers) && j.state.hqUsers.length > 0);
    assert.deepStrictEqual(j.state.records.length, JSON.parse(rawBoot.toString('utf8')).state.records.length);
  });

  await t('直连客户端带 Accept-Encoding: gzip 时 bootstrap 压缩', async () => {
    const r = await rawGet('/api/bootstrap', Object.assign({ 'Accept-Encoding': 'gzip' }, auth));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(String(r.headers['content-encoding'] || '').toLowerCase(), 'gzip');
    assert(Array.isArray(decodeJson(r).state.hqUsers));
  });

  await t('已有查询参数时 _gzip=1 仍能压缩人员列表', async () => {
    const r = await rawGet('/api/admin/people?limit=1000&_gzip=1', auth);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(String(r.headers['content-encoding'] || '').toLowerCase(), 'gzip');
    assert(Array.isArray(decodeJson(r).rows));
  });

  console.log(JSON.stringify({ pass, fail, failures }));
  db.close();
  if (fail) process.exit(1);
})().catch((e) => { console.error('API_GZIP_HTTP_FAIL', e && e.stack || e); process.exit(1); });
