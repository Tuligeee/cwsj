/* 操作日志展示层单测：只依赖纯 JS，node tests/audit-format.test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { present } = require('../web/js/audit-format.js');

const appSrc = fs.readFileSync(path.join(__dirname, '../web/js/app.js'), 'utf8');
const hit = appSrc.match(/var AUDIT_LABEL = (\{[\s\S]*?\n\});/);
assert(hit, 'app.js 里应能读到 AUDIT_LABEL');
const LABELS = Function('return (' + hit[1] + ')')();
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('  ok ' + name); }
function p(action, detail, extra) { return present(Object.assign({ action: action, detail: detail }, extra || {}), LABELS); }
const plain = s => String(s).replace(/\u00a0/g, ' ');

console.log('audit-format');

check('覆盖生产与测试库出现过的全部动作代码', () => {
  const known = ('admin.boss admin.hq.create admin.hq.delete admin.hq.update admin.pwd.reset admin.store.create admin.store.delete admin.store.edit admin.store.update change.restore contact.delete contact.patch contact.upsert demand.archive demand.archive.deny demand.assign demand.assign.deny demand.complete demand.complete.deny demand.confirm demand.confirm.deny demand.delete demand.delete.deny demand.harddelete.deny demand.reopen demand.review demand.review.deny demand.upsert ding.auto_sync ding.auto_sync.fail ding.autobind ding.autobind.batch ding.autobind.fail ding.bind ding.refresh ding.refresh.fail ding.restore ding.test ding.unbind hq.keep identity.switch img.upload import.commit login.ding login.ding.h5 login.fail login.ok media.purge media.purge_task notify.clearDry notify.config notify.flush notify.test.sent people.create people.delete people.update pwd.change record.reject record.revoke record.submit record.warn snapshot.create snapshot.restore staff.depts.edit staff.provision staff.role staff.roles state.save state.tasks_ignored store.manager.edit store.rekey store.sync.ding store.sync.ding.fail task.delete task.patch task.resume task.stop task.upsert video.rotate video.upload').split(' ');
  const missing = known.filter(k => !LABELS[k]);
  assert.deepStrictEqual(missing, []);
});

check('同步员工账号：压缩为四个可读数字，完整统计留在详情', () => {
  const raw = '{"seen":275,"created":9,"updated":222,"enabled":9,"multiStore":6,"deviceDisabled":0,"skippedDevice":15,"skippedManual":1,"skippedHq":0,"skippedProject":28,"skippedNoStore":0,"skippedNoMobile":0,"skippedAccount":0,"accountChanged":0,"accountClash":0,"hqCreated":1,"hqUpdated":21} / 停用 8';
  const o = p('staff.provision', raw, { name: '李灏铭' });
  assert.strictEqual(o.label, '同步员工账号');
  assert.strictEqual(plain(o.summary), '通讯录 275 人 · 新建 9 · 更新 222 · 停用 8');
  assert(o.summary.includes('停用\u00a08'), '「停用 8」在窄屏不拆开');
  assert(!o.summary.includes('{'));
  assert(o.rawDisplay.includes('"skippedProject": 28'));
  assert(o.rawDisplay.includes('停用 8'));
});

check('刷新钉钉通讯录与清理预演记录', () => {
  assert.strictEqual(plain(p('ding.refresh', '275 人 / 29 部门 / 停用 8').summary), '275 人 · 29 个部门 · 停用 8');
  assert.strictEqual(plain(p('notify.clearDry', '109').summary), '清理 109 条');
});

check('上传图片和视频：文件名加规格', () => {
  assert.strictEqual(p('img.upload', '/uploads/202612/my8nqc1ifb090aa6.jpg 250KB').summary, 'my8nqc1ifb090aa6.jpg · 250\u00a0KB');
  assert.strictEqual(p('video.upload', '/uploads/202612/my85bbv01a695b9e.mp4 6MB→4MB 61s').summary, 'my85bbv01a695b9e.mp4 · 6\u00a0MB → 4\u00a0MB · 61\u00a0秒');
});

check('提交、撤销、判定：任务号不丢，期次更明确', () => {
  assert.strictEqual(plain(p('record.submit', 'T_mw8l87t83hb/2026-12-29').summary), '任务 T_mw8l87t83hb · 期次 2026-12-29');
  assert.strictEqual(plain(p('record.submit', 'T_mwg1yx4vde2/2026-W53 逾期').summary), '任务 T_mwg1yx4vde2 · 周次 2026-W53 · 逾期');
  assert.strictEqual(plain(p('record.revoke', 'T_mw8l1wxs290/2026-12-27').summary), '任务 T_mw8l1wxs290 · 期次 2026-12-27');
  assert.strictEqual(plain(p('record.reject', 'T_mwiwvm8n43u/ST05/2026-W49 · 要求重做').summary), '任务 T_mwiwvm8n43u · 门店 ST05 · 周次 2026-W49 · 要求重做');
  assert.strictEqual(plain(p('record.reject', 'T_x/ST05/自定义期次').summary), '任务 T_x · 门店 ST05 · 自定义期次');
});

check('失败与被拒只做带文字的标记，不改变语义', () => {
  const f = p('ding.auto_sync.fail', 'listsub 失败：接口限流');
  assert.strictEqual(f.label, '自动同步钉钉通讯录失败');
  assert.strictEqual(f.status, '失败');
  assert.strictEqual(f.summary, 'listsub 失败：接口限流');
  assert.strictEqual(p('demand.complete.deny', 'XQ123 非责任人').status, '被拒');
  assert.strictEqual(p('record.reject', 'T_mwiwvm8n43u/ST05/2026-W49 · 要求重做').status, '');
  assert.strictEqual(p('login.ok', '登录成功').status, '');
  assert.strictEqual(p('video.upload', '/uploads/x.mp4 1KB').status, '');
});

check('系统动作统一显示为中文「系统」', () => {
  assert.strictEqual(p('media.purge', '保留 30 天：删 649 个文件', { name: 'system', userId: 'system' }).who, '系统');
  assert.strictEqual(p('ding.refresh.fail', 'listsub 失败', { name: 'system', userId: 'system' }).who, '系统');
  assert.strictEqual(p('media.purge', null, { name: null, userId: null }).who, '系统');
  assert.strictEqual(p('record.submit', 'T_a/2026-12-29', { name: '滁州店', userId: 'ST06' }).who, '滁州店');
});

check('人员档案 JSON：前缀变姓名，字段原文可展开', () => {
  const raw = 'HQ27 徐成明 {"name":"徐成明","mobile":"18155009780","depts":"[\\"ST03\\"]","enabled":1}';
  const o = p('people.update', raw);
  assert.strictEqual(o.label, '修改人员档案');
  assert.strictEqual(o.summary, '徐成明（HQ27）');
  assert(o.rawDisplay.includes('"name": "徐成明"'));
  assert(!o.rawDisplay.startsWith('HQ27'));
});

check('提醒发送与纯 JSON 配置', () => {
  assert.strictEqual(plain(p('notify.flush', '{"ok":true,"sent":32,"failed":0}').summary), '发送 32 条 · 失败 0 条');
  assert(p('notify.flush', '{"ok":false,"sent":0,"failed":1,"msg":"目标无法解析"}').summary.includes('目标无法解析'));
  const cfg = p('notify.config', '{"enabled":1,"dry":0,"max_per_day":20}');
  assert.strictEqual(cfg.summary, '');
  assert(cfg.rawDisplay.includes('"max_per_day": 20'));
});

check('自动同步、未知动作与空值都安全回落', () => {
  assert.strictEqual(plain(p('ding.auto_sync', '{"count":275,"created":4,"hqCreated":0,"updated":227,"deactivated":1}').summary), '通讯录 275 人 · 新建 4 · 更新 227 · 停用 1');
  const u = p('future.event', '普通说明 {不是 JSON}');
  assert.strictEqual(u.label, 'future.event');
  assert.strictEqual(u.summary, '普通说明 {不是 JSON}');
  assert.strictEqual(u.rawDisplay, '');
  const empty = present(null, LABELS);
  assert.strictEqual(empty.who, '系统');
  assert.strictEqual(empty.label, '未知操作');
  assert.strictEqual(p('login.ding', '王怡丹', { name: '王怡丹' }).summary, '', 'detail 与操作人相同的旧记录不重复显示');
  assert.strictEqual(p('media.purge', null).summary, '');
  assert.strictEqual(p('pwd.change', 'None').summary, 'None', '历史脏值不改写');
});

console.log('\n' + passed + '/' + passed + ' passed');
