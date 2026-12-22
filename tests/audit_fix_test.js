'use strict';
/* 2026-12-22 审计修复回归（DB 层）：dueNextDay、A5 汇总、A3/A4 去重、拆表镜像修复。 */
const assert = require('assert');
const Database = require('better-sqlite3');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}
const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000');
function readState() { return JSON.parse(db.prepare('SELECT data FROM state_doc WHERE id = 1').get().data); }
function writeState(s) { db.prepare("UPDATE state_doc SET data = ?, version = version + 1 WHERE id = 1").run(JSON.stringify(s)); }
const base = readState();
const storeIds = (base.stores || []).map((s) => s.id).filter(Boolean);

const taskBase = {
  title: 'AUDIT_FIX_TEST', content: '', cycle: 'monthly', time: '10:00', weekday: 1, monthDay: 1,
  deadline: null, startDate: '2026-01-01', stopDate: null, status: 'active', priority: 3,
  remindBeforeMin: 120, remindOverdue: true, storeIds: ['ST01'], creatorId: 'HQ02', creatorName: '李铭',
  dept: '管委会', createdAt: '2026-01-01T00:00:00.000Z', images: [], links: [],
};
function reset(extra) {
  const s = readState();
  s.tasks = extra.tasks || [];
  s.records = extra.records || [];
  s.demands = [];
  writeState(s);
  return s;
}
const notify = require('../src/notify');

t('dueNextDay：已提交的上一期不再误发 A2', () => {
  reset({
    tasks: [Object.assign({}, taskBase, { id: 'T_DN', cycle: 'daily', dueNextDay: true, time: '06:00', startDate: '2026-12-21' })],
    records: [{ id: 'R_DN', taskId: 'T_DN', storeId: 'ST01', periodKey: '2026-12-21',
      due: '2026-12-22T06:00:00+08:00', doneAt: '2026-12-22T03:00:00+08:00', late: false, by: '店长' }],
  });
  const list = notify.build(new Date('2026-12-22T05:00:00+08:00'), { noWrite: true }).filter((c) => c.entityId === 'T_DN');
  assert(!list.some((c) => c.scenario === 'A2'), 'submitted dueNextDay still got A2: ' + JSON.stringify(list.map((c) => c.key)));
});

t('dueNextDay：上一期逾期能发 A3/A4，且不误报已提交的记录', () => {
  reset({
    tasks: [
      Object.assign({}, taskBase, { id: 'T_DN_MISS', cycle: 'daily', dueNextDay: true, time: '06:00', startDate: '2026-12-21' }),
      Object.assign({}, taskBase, { id: 'T_DN_DONE', cycle: 'daily', dueNextDay: true, time: '06:00', startDate: '2026-12-21' }),
    ],
    records: [{ id: 'R_DN_DONE', taskId: 'T_DN_DONE', storeId: 'ST01', periodKey: '2026-12-21',
      due: '2026-12-22T06:00:00+08:00', doneAt: '2026-12-22T03:00:00+08:00', late: false, by: '店长' }],
  });
  const list = notify.build(new Date('2026-12-22T10:00:00+08:00'), { noWrite: true });
  const miss = list.filter((c) => c.entityId === 'T_DN_MISS');
  assert(miss.some((c) => c.scenario === 'A3' && /2026-12-21/.test(c.key)), 'missing prev period should A3: ' + JSON.stringify(miss.map((c) => c.key)));
  assert(miss.some((c) => c.scenario === 'A4' && /2026-12-21/.test(c.key)), 'missing prev period should A4: ' + JSON.stringify(miss.map((c) => c.key)));
  const done = list.filter((c) => c.entityId === 'T_DN_DONE' && /^A[34]$/.test(c.scenario));
  assert.strictEqual(done.length, 0, 'submitted record should not A3/A4: ' + JSON.stringify(done.map((c) => c.key)));
});

t('A5 汇总：同任务多家门店同一天提交只生成一条', () => {
  const s = reset({
    tasks: [Object.assign({}, taskBase, { id: 'T_A5', title: 'A5 汇总测试', storeIds: storeIds.slice(0, 2), cycle: 'monthly', monthDay: 15, time: '23:00', startDate: '2026-11-01', createdAt: '2026-11-01T00:00:00.000Z' })],
    records: storeIds.slice(0, 2).map((sid, i) => ({ id: 'R_A5_' + i, taskId: 'T_A5', storeId: sid, periodKey: '2026-12',
      due: '2026-12-15T23:00:00+08:00', doneAt: '2026-12-22T01:00:00.000Z', late: false, by: '店长', text: 'x' })),
  });
  const list = notify.build(new Date('2026-12-22T10:00:00+08:00'), { noWrite: true }).filter((c) => c.scenario === 'A5' && c.entityId === 'T_A5');
  assert.strictEqual(list.length, 1, 'expected 1 aggregated A5, got ' + list.length + ': ' + JSON.stringify(list.map((c) => c.key)));
  assert(/（2 家）/.test(list[0].title), 'aggregated title should show 2 stores: ' + list[0].title);
});

t('A3/A4：首次逾期当日不重复生成 A4', () => {
  reset({
    tasks: [Object.assign({}, taskBase, { id: 'T_DUP', cycle: 'monthly', monthDay: 22, time: '08:00', startDate: '2026-11-01' })],
    records: [],
  });
  const list = notify.build(new Date('2026-12-22T10:00:00+08:00'), { noWrite: true }).filter((c) => c.entityId === 'T_DUP');
  assert(list.some((c) => c.scenario === 'A3'), 'A3 should exist');
  assert(!list.some((c) => c.scenario === 'A4'), 'same-day A4 should be suppressed: ' + JSON.stringify(list.map((c) => c.key)));
});

t('拆表镜像：occ_key/status 对齐 state 记录', () => {
  reset({
    tasks: [Object.assign({}, taskBase, { id: 'T_SPLIT' })],
    records: [{ id: 'R_SPLIT', taskId: 'T_SPLIT', storeId: 'ST01', periodKey: '2026-12', doneAt: '2026-12-22T00:00:00.000Z', late: false, by: '店长' }],
  });
  const split = require('../src/split');
  split.verifyAndRepair();
  const row = db.prepare("SELECT occ_key,status,submitted_at FROM task_records WHERE id='R_SPLIT'").get();
  assert(row, 'split record missing');
  assert.strictEqual(row.occ_key, '2026-12', JSON.stringify(row));
  assert.strictEqual(row.submitted_at, '2026-12-22T00:00:00.000Z', JSON.stringify(row));
});

console.log('\nAUDIT FIX TEST 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
if (fail) console.log(failures.join('\n'));
db.close();
process.exit(fail ? 1 : 0);
