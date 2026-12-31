'use strict';
/* 逾期说明 / 发布人审批：服务端纯函数 + 前端考核派生口径（无需数据库）。
   跑法：node tests/late-excuse.test.js
   覆盖红线条：批准才视同按时；待审批/驳回仍逾期；新提交版本让旧结论失效。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const T = require('../src/timeliness');
const { stripRecord } = require('../src/privacy');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { fail++; console.log('FAIL  ' + name + '  → ' + (e.message || e)); }
}
const actor = { id: 'ST01', type: 'store', name: '张店长', mgr: '张店长' };
const at = (min) => new Date(Date.UTC(2026, 11, 31, 2, min, 0)).toISOString();

/* ---------------- 服务端纯函数 ---------------- */
t('老记录没有 excuses：不逾期也不误报申请', () => {
  const rec = { late: false };
  assert.strictEqual(T.currentExcuse(rec), null);
  assert.strictEqual(T.isPendingExcuse(rec), false);
  assert.strictEqual(T.isApprovedExcuse(rec), false);
  assert.strictEqual(T.isEffectiveLate(rec), false);
});
t('普通逾期未填理由：仍计逾期', () => {
  const rec = { late: true };
  assert.strictEqual(T.isEffectiveLate(rec), true);
});
t('填了理由生成 pending：待审批仍计逾期', () => {
  const rec = { late: true, excuses: [T.makeExcuse('总部物料晚到', actor, at(0))] };
  assert.strictEqual(T.currentExcuse(rec).status, 'pending');
  assert.strictEqual(T.isPendingExcuse(rec), true);
  assert.strictEqual(T.isEffectiveLate(rec), true);
  assert.strictEqual(T.currentExcuse(rec).reason, '总部物料晚到');
  assert.strictEqual(T.currentExcuse(rec).submittedBy, 'ST01');
});
t('发布人批准：effective late 变 false，但原始 late 事实不被改写', () => {
  const rec = { late: true, excuses: [T.makeExcuse('系统故障', actor, at(0))] };
  const e = T.currentExcuse(rec);
  e.status = 'approved'; e.decidedAt = at(5); e.decidedBy = 'HQ02'; e.decidedByName = '发布人';
  assert.strictEqual(rec.late, true);
  assert.strictEqual(T.isApprovedExcuse(rec), true);
  assert.strictEqual(T.isEffectiveLate(rec), false);
});
t('发布人驳回：仍计逾期', () => {
  const rec = { late: true, excuses: [T.makeExcuse('忘了', actor, at(0))] };
  const e = T.currentExcuse(rec); e.status = 'rejected'; e.decidedAt = at(4); e.decidedByName = '发布人';
  assert.strictEqual(T.isApprovedExcuse(rec), false);
  assert.strictEqual(T.isEffectiveLate(rec), true);
});
t('已批准的旧版本被新提交取代：旧批准不沿用，无新理由按逾期', () => {
  const rec = { late: true, excuses: [T.makeExcuse('第一次理由', actor, at(0))] };
  const old = T.currentExcuse(rec);
  old.status = 'approved'; old.decidedAt = at(2); old.decidedBy = 'HQ02'; old.decidedByName = '发布人';
  assert.strictEqual(T.supersedeCurrent(rec, at(10)), true);
  assert.strictEqual(old.status, 'superseded');
  assert.strictEqual(old.supersededFrom, 'approved');
  assert.strictEqual(old.decidedAt, at(2), '原审批时间保留供追溯');
  assert.strictEqual(T.isEffectiveLate(rec), true);
});
t('重新提交并再次填理由：追加新的 pending，历史保留', () => {
  const rec = { late: true, excuses: [T.makeExcuse('第一次', actor, at(0))] };
  T.currentExcuse(rec).status = 'rejected';
  T.supersedeCurrent(rec, at(6));
  rec.excuses.push(T.makeExcuse('第二次', actor, at(7)));
  assert.strictEqual(rec.excuses.length, 2);
  assert.strictEqual(rec.excuses[0].status, 'superseded');
  assert.strictEqual(rec.excuses[0].supersededFrom, 'rejected');
  assert.strictEqual(rec.excuses[1].status, 'pending');
  assert.strictEqual(T.isPendingExcuse(rec), true);
  assert.strictEqual(T.isEffectiveLate(rec), true);
});
t('pending 被新提交取代：旧 pending 归档且不再生效', () => {
  const rec = { late: true, excuses: [T.makeExcuse('第一次', actor, at(0))] };
  T.supersedeCurrent(rec, at(3));
  assert.strictEqual(rec.excuses[0].status, 'superseded');
  assert.strictEqual(T.isPendingExcuse(rec), false);
  assert.strictEqual(T.isEffectiveLate(rec), true);
});
t('理由长度：500 字允许，501 字拒绝；首尾空白先去除', () => {
  assert.strictEqual(T.excuseReasonError('字'.repeat(500)), '');
  assert.match(T.excuseReasonError('字'.repeat(501)), /最多 500 字/);
  assert.strictEqual(T.normalizeReason('  \n 系统故障 \t'), '系统故障');
  assert.strictEqual(T.normalizeReason(null), '');
});
t('privacy.stripRecord：只露审批状态，绝不带理由/提交人/审批人', () => {
  const e = T.makeExcuse('店长本人住院等敏感信息', actor, at(0));
  e.status = 'approved'; e.decidedAt = at(8); e.decidedBy = 'HQ02'; e.decidedByName = '张三';
  const rec = { id: 'R1', taskId: 'T1', storeId: 'ST01', periodKey: '2026-12-31', doneAt: at(1), late: true, text: '机密', excuses: [e] };
  const sr = stripRecord(rec);
  assert.strictEqual(sr.late, true);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sr.excuses)), [{ status: 'approved' }]);
  const s = JSON.stringify(sr);
  assert.ok(s.indexOf('住院') < 0 && s.indexOf('张三') < 0 && s.indexOf('机密') < 0);
  assert.strictEqual(rec.excuses[0].reason, '店长本人住院等敏感信息', '原记录未被破坏');
});

/* ---------------- 前端口径（同一份 util.js，不复制实现） ---------------- */
const utilCode = fs.readFileSync(path.join(__dirname, '..', 'web', 'js', 'util.js'), 'utf8');
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(utilCode, ctx);
const U = ctx;
const due = '2026-12-31T02:00:00.000Z';
const lateRec = (excuses, raw) => ({ late: raw !== false, doneAt: at(5), due, excuses: excuses || [] });
t('前端：真正按时 → 按时，不受无申请影响', () => {
  const r = { late: false, doneAt: at(0) };
  assert.strictEqual(U.isActuallyLate(r, due), false);
  assert.strictEqual(U.isEffectivelyLate(r, due), false);
  assert.strictEqual(U.timelinessState(r, due), 'ontime');
  assert.strictEqual(U.timelinessLabel(r, due), '按时提交');
});
t('前端：pending 仍逾期，整卡不显示为正常完成', () => {
  const r = lateRec([{ status: 'pending' }]);
  assert.strictEqual(U.isActuallyLate(r, due), true);
  assert.strictEqual(U.isEffectivelyLate(r, due), true);
  assert.strictEqual(U.timelinessState(r, due), 'pending');
  assert.strictEqual(U.timelinessLabel(r, due), '逾期待审批');
});
t('前端：approved → 视同按时（有效逾期=false）', () => {
  const r = lateRec([{ status: 'approved' }]);
  assert.strictEqual(U.isActuallyLate(r, due), true, '真实晚交仍可追溯');
  assert.strictEqual(U.isEffectivelyLate(r, due), false);
  assert.strictEqual(U.timelinessState(r, due), 'excused');
  assert.strictEqual(U.timelinessLabel(r, due), '延期已批准 · 视同按时');
});
t('前端：rejected / superseded 仍逾期', () => {
  assert.strictEqual(U.isEffectivelyLate(lateRec([{ status: 'rejected' }]), due), true);
  assert.strictEqual(U.timelinessState(lateRec([{ status: 'rejected' }]), due), 'rejected');
  assert.strictEqual(U.isEffectivelyLate(lateRec([{ status: 'approved' }, { status: 'superseded' }]), due), true);
  assert.strictEqual(U.isExcuseApproved(lateRec([{ status: 'approved' }, { status: 'pending' }])), false);
});
t('前端：老记录无 excuses 且晚于 due+1min → 仍判逾期（回归）', () => {
  assert.strictEqual(U.isActuallyLate({ doneAt: at(1), late: undefined }, due), false, '刚好 +1 分钟容差边界');
  assert.strictEqual(U.isActuallyLate({ doneAt: at(2), late: undefined }, due), true);
});
t('计分：同一周期里逾期 1 次既拉低按时率又扣 1 分；若视同按时则满分', () => {
  const cfg = {
    mode: 'ratio', completionWeight: 60, ontimeWeight: 40, lateSubmitDeduct: 1, warnDeduct: 5,
    passLine: 60, cycleWeights: { daily: 20, weekly: 20, monthly: 30, once: 30 },
    cycleMissDeduct: { daily: 1, weekly: 2, monthly: 3, once: 5 },
  };
  const late = U.assessScore(cfg, { byCycle: { daily: { expected: 10, done: 10, ontime: 9, late: 1, missed: 0 } } });
  assert.strictEqual(late.total, 95, '原始分 96 − 逾期扣分 1 = 95');
  const excused = U.assessScore(cfg, { byCycle: { daily: { expected: 10, done: 10, ontime: 10, late: 0, missed: 0, excused: 1 } } });
  assert.strictEqual(excused.total, 100, '获批后按时率与扣分都恢复');
  const pending = U.assessScore(cfg, { byCycle: { daily: { expected: 10, done: 10, ontime: 9, late: 1, missed: 0, excused: 0 } } });
  assert.strictEqual(pending.total, 95, '待审批不提前享受豁免');
});

console.log('\n通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
process.exit(fail ? 1 : 0);
