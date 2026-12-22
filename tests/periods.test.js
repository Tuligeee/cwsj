'use strict';
/* 当前期次键：必须与前端 store.js 的 periodDate + occKey 一致。 */
const assert = require('assert');
const { currentPeriodKey, weekKey, monthKey, ymd, dateStartMs, dateEndMs, isOccurrenceActive } = require('../src/periods');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}

const at = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);

t('daily 普通任务：当前期就是今天', () => {
  assert.strictEqual(currentPeriodKey({ cycle: 'daily', time: '18:00' }, at(2026, 12, 21, 9, 0)), '2026-12-21');
});
t('daily 次日截止：凌晨未到 cutoff 仍算昨天', () => {
  const task = { cycle: 'daily', dueNextDay: true, time: '06:00' };
  assert.strictEqual(currentPeriodKey(task, at(2026, 12, 21, 5, 59)), '2026-12-20');
});
t('daily 次日截止：到 cutoff 后算今天', () => {
  const task = { cycle: 'daily', dueNextDay: true, time: '06:00' };
  assert.strictEqual(currentPeriodKey(task, at(2026, 12, 21, 6, 0)), '2026-12-21');
});
t('weekly：按周一为一周，跨年取 ISO 周', () => {
  const mon = at(2025, 12, 29, 12, 0);   // 2025-12-29 是周一，属于 2026-W01
  assert.strictEqual(currentPeriodKey({ cycle: 'weekly' }, mon), '2026-W01');
  assert.strictEqual(currentPeriodKey({ cycle: 'weekly' }, at(2026, 1, 4, 12, 0)), '2026-W01');
});
t('monthly：自然月', () => {
  assert.strictEqual(currentPeriodKey({ cycle: 'monthly' }, at(2026, 12, 21, 9, 0)), '2026-12');
});
t('once：固定 once', () => {
  assert.strictEqual(currentPeriodKey({ cycle: 'once' }, at(2026, 12, 21, 9, 0)), 'once');
});
t('helper 的 weekKey/monthKey/ymd 与日期对齐', () => {
  assert.strictEqual(weekKey(at(2025, 12, 29, 12, 0)), '2026-W01');
  assert.strictEqual(monthKey(at(2026, 12, 21, 12, 0)), '2026-12');
  assert.strictEqual(ymd(at(2026, 12, 21, 12, 0)), '2026-12-21');
});
t('stopDate：12 月到期已晚于 11-15 结束日 → 不在区间', () => {
  const task = { cycle: 'monthly', monthDay: 15, time: '23:00', startDate: '2026-11-13', stopDate: '2026-11-15' };
  assert.strictEqual(isOccurrenceActive(task, at(2026, 12, 15, 23, 0), '2026-12'), false);
});
t('stopDate：11 月 15 日当天 23:00 仍在结束日 23:59 内', () => {
  const task = { cycle: 'monthly', monthDay: 15, time: '23:00', startDate: '2026-11-13', stopDate: '2026-11-15' };
  assert.strictEqual(isOccurrenceActive(task, at(2026, 11, 15, 23, 0), '2026-11'), true);
});
t('startDate：到期日早于生效日 → 不在区间', () => {
  const task = { cycle: 'monthly', monthDay: 15, time: '23:00', startDate: '2026-12-20', stopDate: null };
  assert.strictEqual(isOccurrenceActive(task, at(2026, 12, 15, 23, 0), '2026-12'), false);
});
t('无结束日期长期任务：任意月份都在区间', () => {
  const task = { cycle: 'monthly', monthDay: 15, time: '23:00', startDate: '2026-11-13', stopDate: null };
  assert.strictEqual(isOccurrenceActive(task, at(2027, 1, 15, 23, 0), '2027-01'), true);
});
t('次日截止：期次那天早于生效日 → 不在区间', () => {
  const task = { cycle: 'daily', dueNextDay: true, time: '06:00', startDate: '2026-12-02', stopDate: null };
  assert.strictEqual(isOccurrenceActive(task, at(2026, 12, 2, 6, 0), '2026-12-01'), false);
});
t('dateStartMs/dateEndMs 按本地日界线', () => {
  assert.strictEqual(dateStartMs('2026-11-15'), at(2026, 11, 15, 0, 0).getTime());
  assert.strictEqual(dateEndMs('2026-11-15'), at(2026, 11, 15, 23, 59).getTime() + 59999);
});

console.log(JSON.stringify({ pass, fail }));
if (fail) process.exit(1);
