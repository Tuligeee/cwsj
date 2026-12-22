'use strict';
/* 在隔离副本库里放两条测试任务：一条已过结束日期，一条仍在有效期。 */
const Database = require('better-sqlite3');
const dbPath = process.argv[2];
if (!dbPath) throw new Error('db path required');
const db = new Database(dbPath);
const row = db.prepare('SELECT data FROM state_doc WHERE id = 1').get();
if (!row) throw new Error('state_doc missing');
const state = JSON.parse(row.data);
const base = {
  title: 'STOPDATE_TEST', content: '', cycle: 'monthly', time: '23:00', monthDay: 15, weekday: 5,
  deadline: null, startDate: '2026-11-13', stopDate: '2026-11-15', status: 'active', priority: 4,
  remindBeforeMin: 1440, remindOverdue: true, storeIds: ['ST01'], creatorId: 'HQ02', creatorName: '李铭',
  dept: '管委会', createdAt: '2026-11-13T10:41:36.494Z', images: [], links: [],
};
state.tasks = (state.tasks || []).filter((t) => !['T_STOP_TEST', 'T_KEEP_TEST'].includes(t.id));
state.tasks.push(
  Object.assign({}, base, { id: 'T_STOP_TEST', title: 'STOPDATE_TEST_STOPPED' }),
  Object.assign({}, base, { id: 'T_KEEP_TEST', title: 'STOPDATE_TEST_KEEP', stopDate: '2027-01-01' })
);
state.records = (state.records || []).filter((r) => !['T_STOP_TEST', 'T_KEEP_TEST'].includes(r.taskId));
db.prepare('UPDATE state_doc SET version = version + 1, data = ? WHERE id = 1').run(JSON.stringify(state));
db.close();
