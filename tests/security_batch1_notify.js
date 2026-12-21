'use strict';
/* 批次1 P1#3 notify.flush：测试模式 forceTo 解析失败时必须整批拒发。
   本脚本用桩替换 ding.sendMarkdown，并设测试模式；不触网。 */
delete process.env.NOTIFY_OFF;
process.env.NOTIFY_TEST_MODE = '1';
process.env.NOTIFY_FORCE_TO = 'NO_SUCH_USER_SECURITY_TEST';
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
  /* 让 flush 不会被 dry 提前挡住，从而真正走到 forceTo 校验。 */
  raw.exec("CREATE TABLE IF NOT EXISTS notify_cfg (k TEXT PRIMARY KEY, v TEXT)");
  const setCfg = raw.prepare('INSERT INTO notify_cfg (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
  setCfg.run('enabled', '1');
  setCfg.run('dry', '0');
  setCfg.run('whitelist', '');
  setCfg.run('test_mode', '1');
  setCfg.run('force_to', 'NO_SUCH_USER_SECURITY_TEST');
  raw.exec("CREATE TABLE IF NOT EXISTS notify_log (event_key TEXT NOT NULL, person_id TEXT NOT NULL, scenario TEXT, entity_id TEXT, title TEXT, body TEXT, status TEXT, created_at TEXT, sent_at TEXT, reason TEXT, PRIMARY KEY (event_key, person_id))");
  raw.prepare('INSERT OR REPLACE INTO notify_log (event_key, person_id, scenario, entity_id, title, body, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('SEC_TEST_' + Date.now(), 'HQ01', 'TEST', 'E1', 'test', 'test', 'pending', new Date().toISOString());
  raw.close();

  const ding = require('../src/ding');
  let sendCalls = 0;
  ding.sendMarkdown = async () => { sendCalls++; return { ok: true, reason: 'stub' }; };
  const notify = require('../src/notify');

  await t('P1#3 notify.flush 测试模式 forceTo 无法解析时拒发', async () => {
    const res = await notify.flush();
    assert.strictEqual(res.ok, false, JSON.stringify(res));
    assert.strictEqual(res.sent, 0, JSON.stringify(res));
    assert(res.msg && res.msg.includes('拒绝'), res.msg);
    assert.strictEqual(sendCalls, 0, 'sendMarkdown must not be called');
  });

  await t('P1#3 通知状态行保持 pending，不伪造 sent', async () => {
    const r = await notify.flush();
    assert.strictEqual(r.sent, 0);
    const db2 = new Database(DB_PATH, { readonly: true });
    const row = db2.prepare("SELECT status FROM notify_log WHERE person_id='HQ01' AND event_key LIKE 'SEC_TEST_%' ORDER BY created_at DESC LIMIT 1").get();
    db2.close();
    assert(row, 'test notify row missing');
    assert.strictEqual(row.status, 'pending');
    assert.strictEqual(sendCalls, 0);
  });

  console.log('\nBATCH1 NOTIFY 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  if (fail) console.log(failures.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('RUNNER ERROR', e && e.stack || e); process.exit(2); });
