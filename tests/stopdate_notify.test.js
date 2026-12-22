'use strict';
/* stopDate 提醒回归：active + 结束日已过的任务不应再产出 A1/A2/A3/A4。
   必须在 DB 副本上运行：DB_PATH=临时库；不触网、不发送钉钉。 */
const assert = require('assert');
const Database = require('better-sqlite3');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}

const raw = new Database(DB_PATH);
raw.pragma('busy_timeout = 5000');
const row = raw.prepare('SELECT data FROM state_doc WHERE id = 1').get();
assert(row, 'state_doc missing');
const state = JSON.parse(row.data);
const base = {
  id: 'T_STOP_TEST', title: 'STOP_TEST', content: '', cycle: 'monthly', time: '23:00',
  monthDay: 15, weekday: 5, deadline: null, startDate: '2026-11-13', stopDate: '2026-11-15',
  status: 'active', priority: 4, remindBeforeMin: 1440, remindOverdue: true,
  storeIds: ['ST01'], creatorId: 'HQ02', creatorName: '李铭', dept: '管委会',
  createdAt: '2026-11-13T10:41:36.494Z', images: [], links: [],
};
state.tasks = [
  Object.assign({}, base, { id: 'T_STOP_TEST', title: 'STOP_TEST' }),
  Object.assign({}, base, { id: 'T_KEEP_TEST', title: 'KEEP_TEST', stopDate: '2027-01-01' }),
];
state.records = [];
state.demands = [];
raw.prepare('UPDATE state_doc SET data = ? WHERE id = 1').run(JSON.stringify(state));
raw.close();

const notify = require('../src/notify');

t('stopDate 已过：12-22 不再产出该任务的 A3/A4', () => {
  const list = notify.build(new Date('2026-12-22T02:00:00.000Z')); // 10:00 CST
  const stop = list.filter((c) => c.entityId === 'T_STOP_TEST');
  assert.strictEqual(stop.length, 0, JSON.stringify(stop.map((c) => c.key)));
  assert(!stop.some((c) => /^A[1-4]/.test(c.scenario)), 'A1-A4 must not be generated');
});
t('未过 stopDate 的对照任务：12-22 仍正常产出 A3/A4', () => {
  const list = notify.build(new Date('2026-12-22T02:00:00.000Z'));
  const keep = list.filter((c) => c.entityId === 'T_KEEP_TEST');
  assert(keep.some((c) => c.scenario === 'A3'), 'A3 missing');
  assert(keep.some((c) => c.scenario === 'A4'), 'A4 missing');
});
t('stopDate 当天 11-15 22:00 仍产出临期 A2', () => {
  const list = notify.build(new Date('2026-11-15T14:00:00.000Z')); // 22:00 CST
  const stop = list.filter((c) => c.entityId === 'T_STOP_TEST' && c.scenario === 'A2');
  assert(stop.length > 0, 'A2 should still be generated before stopDate end');
});
t('stopDate 前一天已逾期不影响：只按要求区间', () => {
  const list = notify.build(new Date('2026-11-16T02:00:00.000Z'));
  const stop = list.filter((c) => c.entityId === 'T_STOP_TEST');
  // 11-15 23:00 截止、结束日 11-15 23:59 → 次日 10:00 仍属逾期提醒范围
  assert(stop.some((c) => c.scenario === 'A4'), 'A4 should be generated on the day after due within stopDate');
});

console.log(JSON.stringify({ pass, fail }));
if (fail) process.exit(1);
