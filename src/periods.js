'use strict';
/* 当前期次键（与前端 store.js 的 periodDate + occKey 保持一致）。
   只给 /api/bootstrap?records=lite 用：首屏只下当前期记录，历史记录走按需接口。 */
function pad2(n) { return String(n).padStart(2, '0'); }
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function ymd(d) {
  const x = new Date(d);
  return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate());
}
function weekKey(d) {
  const x = startOfDay(d);
  const t = new Date(x.getFullYear(), x.getMonth(), x.getDate());
  t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
  const w1 = new Date(t.getFullYear(), 0, 4);
  const no = 1 + Math.round(((t - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  return t.getFullYear() + '-W' + pad2(no);
}
function monthKey(d) {
  const x = new Date(d);
  return x.getFullYear() + '-' + pad2(x.getMonth() + 1);
}
function dateStartMs(s) {
  const p = String(s || '').split('-').map(Number);
  if (p.length !== 3 || p.some((n) => !Number.isFinite(n))) return NaN;
  return new Date(p[0], p[1] - 1, p[2], 0, 0, 0, 0).getTime();
}
function dateEndMs(s) {
  const p = String(s || '').split('-').map(Number);
  if (p.length !== 3 || p.some((n) => !Number.isFinite(n))) return NaN;
  return new Date(p[0], p[1] - 1, p[2], 23, 59, 59, 999).getTime();
}
/** 某期是否在任务生效区间内（与前端 store.js 的 taskActiveOn 一致）。
    到期日早于生效日 → 未生效；到期日晚于结束日 23:59 → 已结束。 */
function isOccurrenceActive(task, due, periodDay) {
  if (!task) return false;
  if (task.cycle === 'once') return true;
  const dueMs = new Date(due).getTime();
  if (!Number.isFinite(dueMs)) return false;
  if (task.cycle === 'daily' && task.dueNextDay && task.startDate && periodDay
    && String(periodDay) < String(task.startDate)) return false;
  if (task.startDate) {
    const startMs = dateStartMs(task.startDate);
    if (Number.isFinite(startMs) && dueMs < startMs) return false;
  }
  if (task.stopDate) {
    const endMs = dateEndMs(task.stopDate);
    if (Number.isFinite(endMs) && dueMs > endMs) return false;
  }
  return true;
}

/** 当前期次键：daily=yyyy-MM-dd / weekly=yyyy-Www / monthly=yyyy-MM / once='once' */
function currentPeriodKey(task, now) {
  if (!task) return '';
  const t = now ? new Date(now) : new Date();
  const base = startOfDay(t);
  if (task.cycle === 'daily') {
    if (task.dueNextDay) {
      const [hh, mm] = String(task.time || '00:00').split(':').map(Number);
      const cutoff = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hh || 0, mm || 0, 0, 0);
      if (t.getTime() < cutoff.getTime()) return ymd(addDays(base, -1));
    }
    return ymd(base);
  }
  if (task.cycle === 'weekly') return weekKey(base);
  if (task.cycle === 'monthly') return monthKey(base);
  return 'once';
}

module.exports = { currentPeriodKey, weekKey, monthKey, ymd, dateStartMs, dateEndMs, isOccurrenceActive };
