'use strict';
/* 逾期说明与发布人审批的纯函数口径。

   记录里的 rec.late 永远是「实际是否晚于截止时间」的客观事实，不因审批改写。
   门店逾期提交时填了原因，就在 rec.excuses 里追加一条 pending 申请；
   只有当前（最后一条）申请是 approved，考核口径才视同按时。
   pending / rejected / superseded 一律仍按逾期。

   重新提交（修改内容）会产生新的提交版本：上一条 pending/approved 标记 superseded，
   旧审批不会沿用到新提交；申请记录保留在数组里供追溯。 */

const MAX_EXCUSE_LEN = 500;
const EXCUSE_STATUS = ['pending', 'approved', 'rejected', 'superseded'];

function currentExcuse(rec) {
  const arr = rec && Array.isArray(rec.excuses) ? rec.excuses : [];
  return arr.length ? arr[arr.length - 1] : null;
}

function isApprovedExcuse(rec) {
  const e = currentExcuse(rec);
  return !!(e && e.status === 'approved');
}

function isPendingExcuse(rec) {
  const e = currentExcuse(rec);
  return !!(e && e.status === 'pending');
}

/** 是否计入「逾期提交」：待审批、驳回、无申请都算；只有批准后不算。 */
function isEffectiveLate(rec) {
  return !!(rec && rec.late && !isApprovedExcuse(rec));
}

function normalizeReason(raw) {
  return String(raw == null ? '' : raw).trim();
}

function excuseReasonError(reason) {
  if (reason.length <= MAX_EXCUSE_LEN) return '';
  return '延期原因最多 ' + MAX_EXCUSE_LEN + ' 字（当前 ' + reason.length + ' 字）';
}

function newExcuseId() {
  return 'E' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function actorIdOf(actor) {
  return (actor && (actor.personId || actor.id)) || '';
}

function actorNameOf(actor) {
  return (actor && (actor.name || actor.mgr || actor.id)) || '';
}

function makeExcuse(reason, actor, nowIso) {
  return {
    id: newExcuseId(),
    reason: reason,
    status: 'pending',
    submittedAt: nowIso,
    submittedBy: actorIdOf(actor),
    submittedByName: actorNameOf(actor),
    decidedAt: null,
    decidedBy: '',
    decidedByName: '',
  };
}

/** 把当前申请（待审/已批/已驳回）归档为被新提交版本取代；原结论留在 supersededFrom。
    已结案的审批时间、审批人保留，不被这次归档覆盖。返回是否改动了记录。 */
function supersedeCurrent(rec, nowIso) {
  const e = currentExcuse(rec);
  if (!e || ['pending', 'approved', 'rejected'].indexOf(e.status) < 0) return false;
  e.supersededFrom = e.status;
  e.status = 'superseded';
  e.supersededAt = nowIso;
  return true;
}

module.exports = {
  MAX_EXCUSE_LEN, EXCUSE_STATUS,
  currentExcuse, isApprovedExcuse, isPendingExcuse, isEffectiveLate,
  normalizeReason, excuseReasonError, newExcuseId, actorIdOf, actorNameOf,
  makeExcuse, supersedeCurrent,
};
