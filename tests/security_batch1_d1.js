'use strict';
/* 批次1 P1#2/P1#3 的 D1 单测。只用本地构造/测试库；不连接钉钉。 */
delete process.env.NOTIFY_OFF;
const assert = require('assert');
const Database = require('better-sqlite3');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');
const raw = new Database(DB_PATH);
raw.pragma('busy_timeout = 5000');

let pass = 0, fail = 0;
const failures = [];
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}

(async () => {
  /* 确保默认 exclude 不受历史配置干扰：测试副本删除 groupDaily 配置。 */
  raw.prepare("DELETE FROM config_kv WHERE k = 'groupDaily'").run();

  const st = JSON.parse(raw.prepare('SELECT data FROM state_doc WHERE id = 1').get().data);
  st.tasks = [
    { id: 'D1_PRIV', title: 'PRIVATE_MUST_NOT_APPEAR', privacy: true, status: 'active', cycle: 'daily', time: '23:00', storeIds: ['ST01'], startDate: '2026-01-01', stopDate: null, creatorId: 'HQ02', creatorName: '李铭', dept: '管委会' },
    { id: 'D1_PUB', title: 'PUBLIC_MUST_APPEAR', privacy: false, status: 'active', cycle: 'daily', time: '23:00', storeIds: ['ST01'], startDate: '2026-01-01', stopDate: null, creatorId: 'HQ02', creatorName: '李铭', dept: '管委会' },
    { id: 'D1_ST20', title: 'ST20_MUST_APPEAR', privacy: false, status: 'active', cycle: 'daily', time: '23:00', storeIds: ['ST20'], startDate: '2026-01-01', stopDate: null, creatorId: 'HQ02', creatorName: '李铭', dept: '管委会' },
  ];
  st.records = [];
  raw.prepare('UPDATE state_doc SET data = ? WHERE id = 1').run(JSON.stringify(st));
  raw.close();

  const gd = require('../src/group_daily');

  await t('D1 默认 exclude 不含 ST20', async () => {
    const c = gd.cfg();
    assert(!Array.isArray(c.exclude) || !c.exclude.includes('ST20'), JSON.stringify(c.exclude));
  });

  await t('D1 隐私任务不进群报，普通门店和 ST20 正常进入', async () => {
    const b = gd.build('2026-12-20');
    assert(b.text.includes('PUBLIC_MUST_APPEAR'), b.text);
    assert(b.text.includes('ST20_MUST_APPEAR'), b.text);
    assert(!b.text.includes('PRIVATE_MUST_NOT_APPEAR'), 'privacy title leaked');
    assert.strictEqual(b.totalItems, 2, 'totalItems=' + b.totalItems);
  });

  await t('P1#2 月任务短月按月末触发', async () => {
    const task = { status: 'active', cycle: 'monthly', monthDay: 31, startDate: '2026-01-01', stopDate: null };
    assert.strictEqual(gd.periodOf(task, '2026-04-30'), '2026-04');
    assert.strictEqual(gd.periodOf(task, '2026-05-01'), null);
    assert.strictEqual(gd.periodOf(task, '2026-02-28'), '2026-02');
    const t15 = { status: 'active', cycle: 'monthly', monthDay: 15, startDate: '2026-01-01', stopDate: null };
    assert.strictEqual(gd.periodOf(t15, '2026-03-15'), '2026-03');
    assert.strictEqual(gd.periodOf(t15, '2026-03-14'), null);
  });

  await t('P1#3 D1 测试模式无专用 webhook 时拒发', async () => {
    process.env.NOTIFY_TEST_MODE = '1';
    delete process.env.NOTIFY_OFF;
    delete process.env.GROUP_DAILY_TEST_URL;
    delete process.env.D1_TEST_URL;
    let calls = 0;
    global.fetch = async () => { calls++; return { ok: true, json: async () => ({ errcode: 0 }) }; };
    const r = await gd.send('2026-12-20');
    assert.strictEqual(r.ok, false, JSON.stringify(r));
    assert(r.skipped === true);
    assert(r.reason && r.reason.includes('测试'), r.reason);
    assert.strictEqual(calls, 0, 'fetch must not be called');
  });

  await t('P1#3 NOTIFY_OFF=1 时 D1 不发送', async () => {
    process.env.NOTIFY_TEST_MODE = '1';
    process.env.NOTIFY_OFF = '1';
    let calls = 0;
    global.fetch = async () => { calls++; return { ok: true, json: async () => ({ errcode: 0 }) }; };
    const r = await gd.send('2026-12-20');
    assert.strictEqual(r.ok, false, JSON.stringify(r));
    assert.strictEqual(calls, 0);
  });

  console.log('\nBATCH1 D1 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  if (fail) console.log(failures.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('RUNNER ERROR', e && e.stack || e); process.exit(2); });
