'use strict';
/* 隐私任务：可见性判定与脱敏（2026-11-16）
   独立成模块的目的：
     1) 服务端两处要用（bootstrap 下发、PUT 回写合并）
     2) 纯函数，可以在 tests/unit-node.js 里直接单测，不用起服务、不碰数据库
   规则：
     · 非隐私任务 → 人人可见
     · 隐私任务 → 发布人 / 发布人勾选的可见人 / 管理员 / 被派到的门店（门店必须能看到自己要交的活）
     · 看不到的人拿到「脱敏存根」：只留统计必需字段，标题说明附件一律不给 */

const REDACT_KEEP = ['id', 'cycle', 'time', 'weekday', 'monthDay', 'deadline', 'startDate', 'stopDate', 'status'];

/* 门店里的「身份」：任务可以被限定只给某几档人看（2026-12-14）。
   老门店账号 = 店长；人员账号按职位细分（技术主管 / 技术经理 要能和普通技术员区分开）。 */
const LOOK_TIERS = ['店长', '管理组', '技术主管', '技术经理', '技术员', '店员'];

function identityOf(actor) {
  if (!actor) return '';
  if (actor.type === 'store') return '店长';
  if (actor.type !== 'staff') return '';
  const pos = String(actor.position || '');
  if (/技术总监|技术经理/.test(pos)) return '技术经理';
  if (/技术主管/.test(pos)) return '技术主管';
  if (actor.tier === '店长') return '店长';
  if (actor.tier === '管理组') return '管理组';
  if (actor.tier === '技术') return '技术员';
  if (actor.tier === '店员') return '店员';
  return '';
}

/* 老任务没有 lookTiers 字段 → 对所有门店身份可见（2026-12-14 用户定：
   先把历史任务对店员也打开；新建任务仍按勾选的可见身份过滤）。 */
const LEGACY_TIERS = null;

/* 身份可见：没填 lookTiers = 不做身份过滤；管理员 / 发布人 / 总部永远能看 */
function lookOk(actor, t) {
  const tiers = (Array.isArray(t.lookTiers) && t.lookTiers.length) ? t.lookTiers : LEGACY_TIERS;
  if (!tiers) return true;
  if (!actor) return false;
  if (actor.isAdmin) return true;
  if (actor.isHq || actor.type === 'hq') return true;
  if (t.creatorId && t.creatorId === actor.id) return true;
  const id = identityOf(actor);
  return !!id && tiers.indexOf(id) >= 0;
}

function privacyOk(actor, t) {
  if (!t || !t.privacy) return true;
  if (!actor) return false;
  if (actor.isAdmin) return true;
  if (t.creatorId === actor.id) return true;
  if (actor.isStore && Array.isArray(t.storeIds) && t.storeIds.indexOf(actor.id) >= 0) return true;
  return Array.isArray(t.visibleTo) && t.visibleTo.indexOf(actor.id) >= 0;
}

function canSeeTask(actor, t) {
  if (!t) return false;
  return privacyOk(actor, t) && lookOk(actor, t);
}

function redactTask(t) {
  const o = { redacted: true };
  REDACT_KEEP.forEach((k) => { if (t[k] !== undefined) o[k] = t[k]; });
  o.storeIds = Array.isArray(t.storeIds) ? t.storeIds.slice() : [];
  return o;
}

/** 记录脱敏：只保留统计需要的字段（内容/图片/说明/延期理由一律不给）。
    延期只露审批状态：考核要用「已批准视同按时」，但不能把理由带给无权人。 */
function stripRecord(r) {
  const out = { id: r.id, taskId: r.taskId, storeId: r.storeId, periodKey: r.periodKey, doneAt: r.doneAt, late: r.late };
  if (Array.isArray(r.excuses) && r.excuses.length) {
    out.excuses = r.excuses.map((e) => ({ status: e && e.status }));
  }
  return out;
}

module.exports = { canSeeTask, redactTask, stripRecord, REDACT_KEEP, LOOK_TIERS, identityOf, lookOk };
