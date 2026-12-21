'use strict';
/* Plan02：noNotify 从 users.profile 生效，开关适用于所有人员。
   使用桩 sendMarkdown，不触网、不发任何钉钉消息。 */
delete process.env.NOTIFY_OFF;
process.env.NOTIFY_TEST_MODE = '1';
process.env.NOTIFY_FORCE_TO = 'HQ01';
const assert = require('assert');
const Database = require('better-sqlite3');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');

let pass = 0, fail = 0;
const failures = [];
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}

(async () => {
  const raw = new Database(DB_PATH);
  raw.pragma('busy_timeout = 5000');
  raw.exec("CREATE TABLE IF NOT EXISTS notify_cfg (k TEXT PRIMARY KEY, v TEXT)");
  const setCfg = raw.prepare('INSERT INTO notify_cfg (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
  setCfg.run('enabled', '1');
  setCfg.run('dry', '0');
  setCfg.run('whitelist', '');
  setCfg.run('test_mode', '1');
  setCfg.run('force_to', 'HQ01');
  raw.exec("CREATE TABLE IF NOT EXISTS notify_log (event_key TEXT NOT NULL, person_id TEXT NOT NULL, scenario TEXT, entity_id TEXT, title TEXT, body TEXT, status TEXT, created_at TEXT, sent_at TEXT, reason TEXT, PRIMARY KEY (event_key, person_id))");
  raw.prepare('DELETE FROM notify_log').run();
  const insert = raw.prepare('INSERT INTO notify_log (event_key, person_id, scenario, entity_id, title, body, status, created_at) VALUES (?,?,?,?,?,?,?,?)');
  const nowIso = new Date().toISOString();
  insert.run('PLAN02_NOTIFY_ANDY', 'HQ19', 'TEST', 'P2', 'Andy 不提醒', 'test', 'pending', nowIso);
  insert.run('PLAN02_NOTIFY_HQ01', 'HQ01', 'TEST', 'P2', 'HQ01 要提醒', 'test', 'pending', nowIso);

  const ding = require('../src/ding');
  let sendCalls = 0;
  ding.sendMarkdown = async () => { sendCalls++; return { ok: true, reason: 'stub' }; };
  const notify = require('../src/notify');

  await t('noNotify=true 跳过钉钉，其余照发', async () => {
    const res = await notify.flush();
    assert.strictEqual(res.sent, 1, JSON.stringify(res));
    assert.strictEqual(sendCalls, 1, 'only HQ01 should send');
    const a = raw.prepare("SELECT status,reason FROM notify_log WHERE event_key='PLAN02_NOTIFY_ANDY'").get();
    const h = raw.prepare("SELECT status FROM notify_log WHERE event_key='PLAN02_NOTIFY_HQ01'").get();
    assert.strictEqual(a.status, 'skipped', JSON.stringify(a));
    assert.strictEqual(a.reason, '不接收提醒', JSON.stringify(a));
    assert.strictEqual(h.status, 'sent', JSON.stringify(h));
  });

  await t('把 Andy 的 noNotify 改为 false 后恢复提醒', async () => {
    const row = raw.prepare('SELECT profile FROM users WHERE id = ?').get('HQ19');
    assert(row, 'Andy missing');
    const p = JSON.parse(row.profile || '{}');
    p.noNotify = false;
    raw.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(p), 'HQ19');
    raw.prepare('DELETE FROM notify_log WHERE event_key = ?').run('PLAN02_NOTIFY_ANDY2');
    insert.run('PLAN02_NOTIFY_ANDY2', 'HQ19', 'TEST', 'P2', 'Andy 恢复提醒', 'test', 'pending', new Date().toISOString());
    const res = await notify.flush();
    assert.strictEqual(res.sent, 1, JSON.stringify(res));
    assert.strictEqual(sendCalls, 2, 'Andy should send after toggle');
    const a = raw.prepare("SELECT status FROM notify_log WHERE event_key='PLAN02_NOTIFY_ANDY2'").get();
    assert.strictEqual(a.status, 'sent', JSON.stringify(a));
  });

  raw.close();
  console.log('\nHQ MIGRATION NOTIFY 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  if (fail) console.log(failures.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('RUNNER ERROR', e && e.stack || e); process.exit(2); });
