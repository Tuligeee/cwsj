/* =========================================================
   store.js — 数据层与业务逻辑
   ========================================================= */

const LS_KEY = 'cwsj_task_platform_v1';
const SESSION_KEY = 'cwsj_session_v1';

let state = null;      // 全部业务数据
let me = null;         // 当前登录用户
let _ri = null;        // 完成记录索引缓存

/* ---------------- 初始化 ---------------- */
const ASSESS_DEFAULT = {
  mode: 'ratio', base: 100, completionWeight: 60, ontimeWeight: 40,
  lateSubmitDeduct: 1, overdueMissDeduct: 3, warnDeduct: 5,
  cycleWeights: { daily: 20, weekly: 20, monthly: 30, once: 30 },
  cycleMissDeduct: { daily: 1, weekly: 2, monthly: 3, once: 5 },
  demandOverdueDeduct: 5, demandFailDeduct: 10, passLine: 60
};

function assessNum(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return isNaN(n) ? fallback : n;
}

/** 旧配置没有 cycleWeights：把旧的 50/30/20 结构迁到新口径，保留其他已有参数。 */
function normalizeAssessCfg(cfg) {
  const src = cfg || {};
  const legacy = !src.cycleWeights;
  const out = Object.assign({}, ASSESS_DEFAULT, src);
  /* 2026-12-21：阶梯得分已删除，旧配置一律迁到比例折算。 */
  out.mode = 'ratio';
  out.cycleWeights = Object.assign({}, ASSESS_DEFAULT.cycleWeights, src.cycleWeights || {});
  out.cycleMissDeduct = Object.assign({}, ASSESS_DEFAULT.cycleMissDeduct, src.cycleMissDeduct || {});
  if (legacy) {
    out.base = 100;
    out.completionWeight = 60;
    out.ontimeWeight = 40;
    out.lateSubmitDeduct = assessNum(src.lateSubmitDeduct, ASSESS_DEFAULT.lateSubmitDeduct);
    out.warnDeduct = assessNum(src.warnDeduct, ASSESS_DEFAULT.warnDeduct);
    out.passLine = assessNum(src.passLine, ASSESS_DEFAULT.passLine);
    out.demandOverdueDeduct = assessNum(src.demandOverdueDeduct, ASSESS_DEFAULT.demandOverdueDeduct);
    out.demandFailDeduct = assessNum(src.demandFailDeduct, ASSESS_DEFAULT.demandFailDeduct);
    if (src.overdueMissDeduct != null) out.cycleMissDeduct.monthly = assessNum(src.overdueMissDeduct, out.cycleMissDeduct.monthly);
  }
  return out;
}

function loadState() {
  /* 服务端模式：数据由 Api.bootstrap() 预先取回，挂在 window.__BOOT_STATE */
  const boot = window.__BOOT_STATE;
  const raw = boot || lsGet(LS_KEY);
  let dirty = false;
  if (raw && raw.meta && raw.tasks) { state = raw; }
  else { state = buildSeed(); dirty = true; }
  /* ---- 旧数据迁移补齐（每新增字段都要在这里补默认值，否则老数据会报错） ---- */
  if (!state.regions) { state.regions = [{ id: 'RG1', name: '华东区' }, { id: 'RG2', name: '华中区' }]; dirty = true; }
  const CITY_REGION = { '苏州': '华东区', '南京': '华东区', '无锡': '华东区', '杭州': '华东区', '武汉': '华中区' };
  state.stores.forEach(s => {
    if (s.regionId === undefined) { s.regionId = (state.regions.find(r => r.name === (CITY_REGION[s.city] || '')) || {}).id || null; dirty = true; }
    if (s.enabled === undefined) { s.enabled = true; dirty = true; }
    if (!s.account) { s.account = s.code; dirty = true; }
  });
  /* 2026-12-21 Plan02：总部名单只从 users 派生，前端只收 hqUsers。
     旧本地缓存若只有 hq，在内存里转成 hqUsers；不再写回 hq。 */
  if (!Array.isArray(state.hqUsers)) {
    const legacy = Array.isArray(state.hq) ? state.hq : [];
    state.hqUsers = legacy.map((u) => Object.assign({}, u, {
      enabled: u.enabled !== false,
      dept: u.dept || '总部',
      noNotify: u.noNotify === true,
      type: 'staff',
      isHq: true,
      depts: Array.isArray(u.depts) ? u.depts : ['HQ'],
    }));
    dirty = true;
  }
  if (state.hq !== undefined) { delete state.hq; dirty = true; }
  state.hqUsers.forEach(u => {
    if (u.enabled === undefined) { u.enabled = true; dirty = true; }
    if (!u.dept) { u.dept = '总部'; dirty = true; }
  });
  if (!state.assessCfg) { state.assessCfg = normalizeAssessCfg(); dirty = true; }
  else {
    const legacyAssess = !state.assessCfg.cycleWeights;
    state.assessCfg = normalizeAssessCfg(state.assessCfg);
    if (legacyAssess) dirty = true;
  }
  _ri = null;
  /* 新 state 进来后，历史记录需要重新按需拉取；不能沿用上一次会话的「已加载」标记 */
  clearRecordFetchCaches();
  /* 服务端模式下不自动回写：服务端数据才是权威，避免登录页无 token 时触发保存 */
  if (dirty && !window.__SERVER_MODE) saveState();
}
function saveState(immediate) {
  _ri = null;
  /* 服务端模式：交给 Api 做防抖 + 乐观锁；本地模式：仍然落 localStorage
     immediate=true 用于关键动作（提交/修改需求），立刻发请求，不防抖 */
  if (window.__SERVER_MODE) { Api.queueSave(state, immediate === true); return; }
  lsSet(LS_KEY, state);
}
function resetDemo() {
  state = buildSeed();
  _ri = null;
  saveState();
}

/* ---------------- 会话 ---------------- */
function getStore(id) { return state.stores.find(s => s.id === id) || null; }
function getHq(id) { return (state.hqUsers || []).find(u => u.id === id) || null; }
function getUser(id) { return getStore(id) || getHq(id); }
function userName(id) { const u = getUser(id); return u ? u.name : '—'; }

async function login(account, pwd) {
  /* 服务端模式：账号密码交给后端校验，前端不接触任何密码数据；
     门店 / 管理公司由后端按账号识别，前端不再传角色 */
  if (window.__SERVER_MODE) {
    try {
      const r = await Api.login(account, pwd);
      me = r.user;
      return { ok: true, user: r.user, mustChangePwd: r.mustChangePwd };
    } catch (e) {
      return { ok: false, msg: e.message || '登录失败' };
    }
  }
  /* 本地单机模式（离线演示用）：先查门店再查管理公司 */
  const key = String(account).trim().toLowerCase();
  const u = state.stores.find(x => String(x.account || x.code || '').toLowerCase() === key)
    || (state.hqUsers || []).find(x => String(x.account || x.id || '').toLowerCase() === key);
  if (!u) return { ok: false, msg: '账号或密码错误' };
  if (u.enabled === false) return { ok: false, msg: '该账号已被停用，请联系管理员' };
  if (u.pwd !== pwd) return { ok: false, msg: '账号或密码错误' };
  me = u;
  lsSet(SESSION_KEY, { type: u.type, id: u.id });
  return { ok: true, user: u };
}
function restoreSession() {
  /* 服务端模式：bootstrap 已带回 me，token 无效时 boot() 会直接落到登录页 */
  if (window.__SERVER_MODE) { me = window.__BOOT_ME || null; return me; }
  const s = lsGet(SESSION_KEY);
  if (!s) return null;
  me = s.type === 'store' ? getStore(s.id) : getHq(s.id);
  return me;
}
function logout() {
  me = null;
  localStorage.removeItem(SESSION_KEY);
  if (window.__SERVER_MODE && window.Api) Api.setToken('');
}
const isStore = () => !!me && me.type === 'store';
/* 总部不再只有 type=hq：2026-12-14 起总部人员都是 type=staff、部门含 HQ，
   服务端在 me.isHq / isCommittee / isAdmin / isHR 上已经算好角色，这里直接采用。 */
const isHq = () => !!me && (me.type === 'hq' || me.isHq === true);
/* 门店侧页面（旧版式）对两种身份都成立：老的门店账号 + 新的人员账号。
   2026-12-14：人员体系上线后店长改走人员账号，若只判 type==='store'，
   这批人就落到人员版表格页 —— 现在两边统一按「门店侧」渲染。 */
const isStoreSide = () => isStore() || (typeof isStaffUser === 'function' && isStaffUser());
const isCommittee = () => !!me && (me.isCommittee === true || (isHq() && !!me.committee));
/* 人事权限并入管理员：管理员自带通讯录维护权；部门为「人事部」的人自动具备 */
const isHR = () => !!me && (me.isHR === true || (isHq() && (!!me.admin || me.dept === '人事部')));
const isAdmin = () => !!me && (me.isAdmin === true || (isHq() && !!me.admin));
const canEditContacts = () => isCommittee() || isHR();

/* =========================================================
   任务周期 / 实例
   ========================================================= */
const CYCLE_LABEL = { daily: '每日必做', weekly: '每周必做', monthly: '每月必做', once: '专项任务' };
const CYCLE_TAG = { daily: 'tag-line', weekly: 'tag-line', monthly: 'tag-line', once: 'tag-line' };

/** 该周期的截止时间。dueNextDay：每日任务的截止时刻落在次日（最晚 06:00） */
function occDue(t, date) {
  const d = startOfDay(date);
  if (t.cycle === 'daily') return atTime(ymd(addDays(d, t.dueNextDay ? 1 : 0)), t.time);
  if (t.cycle === 'weekly') return atTime(ymd(addDays(startOfWeek(d), (t.weekday || 7) - 1)), t.time);
  if (t.cycle === 'monthly') {
    const m = startOfMonth(d);
    const last = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    return atTime(ymd(new Date(m.getFullYear(), m.getMonth(), Math.min(t.monthDay || 1, last))), t.time);
  }
  return new Date(t.deadline);
}
/** 周期唯一键 */
function occKey(t, date) {
  if (t.cycle === 'daily') return ymd(date);
  if (t.cycle === 'weekly') return weekKey(date);
  if (t.cycle === 'monthly') return monthKey(date);
  return 'once';
}
/**
 * 此刻属于哪一期（期次的"那一天"）。
 * 普通任务：就是今天。次日截止的每日任务：截止时刻前（凌晨 0 点–06:00）仍算前一天那一期，
 * 所以门店这时打开看到的「今日」是昨天那期，提交也记到昨天。
 */
function periodDate(t, moment) {
  const now = moment ? new Date(moment) : new Date();
  const base = startOfDay(now);
  if (!t || t.cycle !== 'daily' || !t.dueNextDay) return base;
  return now.getTime() < atTime(ymd(base), t.time).getTime() ? addDays(base, -1) : base;
}
/** 该周期是否处于任务生效区间 */
function taskActiveOn(t, date) {
  if (t.cycle === 'once') return true;
  /* 次日截止：期次那天本身早于生效日 → 这期不该要。
     不挡的话，新建当天会把"前一天那一期"（截止今晚之后）算成逾期未交。 */
  if (t.cycle === 'daily' && t.dueNextDay && t.startDate && ymd(date) < t.startDate) return false;
  const due = occDue(t, date).getTime();
  if (t.startDate && due < atTime(t.startDate, '00:00').getTime()) return false;
  if (t.stopDate && due > atTime(t.stopDate, '23:59').getTime()) return false;
  return true;
}
/** 停止任务：只有截止时刻在 stoppedAt 之前的期次仍算历史；之后的期次不再产生应完成/未完成 */
function taskStoppedBefore(t, due) {
  if (!t || t.status !== 'stopped') return false;
  const cut = t.stoppedAt ? new Date(t.stoppedAt).getTime()
    : (t.stopDate ? atTime(t.stopDate, '23:59').getTime() : NaN);
  return Number.isFinite(cut) && new Date(due).getTime() > cut;
}
/** 「开始显示时间」：仅每日任务有效。未到点返回 true（表示此刻不该铺开） */
function notShownYet(task, now) {
  if (!task || task.cycle !== 'daily') return false;
  if (!task.showFrom) return false;
  const d = now ? new Date(now) : new Date();
  const parts = String(task.showFrom).split(':');
  const h = Number(parts[0]) || 0, m = Number(parts[1]) || 0;
  const from = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0);
  return d.getTime() < from.getTime();
}
/** 显示开始时刻（用于文案）。没有则返回 null */
function shownFromTime(task, now) {
  if (!task || task.cycle !== 'daily' || !task.showFrom) return null;
  const d = now ? new Date(now) : new Date();
  const parts = String(task.showFrom).split(':');
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(parts[0]) || 0, Number(parts[1]) || 0, 0, 0);
}

/** 下一个「有效」到期日（跳过生效日之前的周期） */
function firstDueAfter(task, fromDate) {
  const base = fromDate ? new Date(fromDate) : new Date();
  const limit = 400;
  for (let i = 0; i < limit; i++) {
    const day = addDays(base, i);
    const due = occDue(task, day);
    const start = task.startDate ? atTime(task.startDate, '00:00').getTime() : 0;
    if (due.getTime() >= start) return due;
    if (task.cycle === 'once') return due;
  }
  return null;
}

/** 周期描述文案 */
function cycleDesc(t) {
  const nd = (t.cycle === 'daily' && t.dueNextDay) ? '次日 ' : '';
  if (t.cycle === 'daily') return '每天 ' + nd + t.time + ' 前';
  if (t.cycle === 'weekly') return '每周' + WD_CN[(t.weekday || 7) - 1] + ' ' + t.time + ' 前';
  if (t.cycle === 'monthly') return '每月 ' + (t.monthDay || 1) + ' 日 ' + t.time + ' 前';
  return '截止 ' + ymdhm(new Date(t.deadline));
}

/* ---------------- 完成记录 ---------------- */
const REC_SEP = '|';
function recKey(taskId, storeId, key) { return taskId + REC_SEP + storeId + REC_SEP + key; }
function recIndex() {
  if (!_ri) {
    _ri = {};
    state.records.forEach(r => { _ri[recKey(r.taskId, r.storeId, r.periodKey)] = r; });
  }
  return _ri;
}
function getRecord(taskId, storeId, key) { return recIndex()[recKey(taskId, storeId, key)] || null; }

/* ---- 记录按需加载（2026-12-10）----
   bootstrap 只带「每个任务最新一期」，历史明细点开任务才拉；
   别店记录进「数据统计」页才拉。拉回来统一并进 state.records，其它代码无感。 */
const _taskRecLoaded = {};
const _statsRecLoaded = {};
function clearRecordFetchCaches() {
  Object.keys(_taskRecLoaded).forEach((k) => delete _taskRecLoaded[k]);
  Object.keys(_statsRecLoaded).forEach((k) => delete _statsRecLoaded[k]);
}
function invalidateRecIndex() { _ri = null; }
function mergeRecords(list) {
  if (!Array.isArray(list) || !list.length) return 0;
  const idxByKey = new Map(state.records.map((r, i) => [recKey(r.taskId, r.storeId, r.periodKey), i]));
  let n = 0;
  list.forEach((r) => {
    if (!r || !r.taskId) return;
    const k = recKey(r.taskId, r.storeId, r.periodKey);
    const idx = idxByKey.get(k);
    if (idx !== undefined) {
      /* 同一期可能先到统计接口的紧凑记录、后到详情接口的完整记录：用信息更全的那条升级 */
      const old = state.records[idx] || {};
      const oldHasV = Array.isArray(old.verdicts) && old.verdicts.length > 0;
      const newHasV = Array.isArray(r.verdicts) && r.verdicts.length > 0;
      const oldHasText = Object.prototype.hasOwnProperty.call(old, 'text');
      const newHasText = Object.prototype.hasOwnProperty.call(r, 'text');
      if ((!oldHasV && newHasV) || (!oldHasText && newHasText)) {
        state.records[idx] = Object.assign({}, old, r);
        n++;
      }
      return;
    }
    idxByKey.set(k, state.records.length);
    state.records.push(r); n++;
  });
  if (n) invalidateRecIndex();
  return n;
}
async function ensureTaskRecords(taskId) {
  if (!taskId || _taskRecLoaded[taskId]) return;
  _taskRecLoaded[taskId] = 1;
  try {
    const r = await Api.taskRecords(taskId);
    mergeRecords(r && r.records);
  } catch (e) { delete _taskRecLoaded[taskId]; }
}
async function ensureStatsRecords(days) {
  days = days || 30;
  const k = 'd' + days;
  const hit = _statsRecLoaded[k];
  if (hit && Date.now() - hit < 10 * 60 * 1000) return;
  _statsRecLoaded[k] = Date.now();
  try {
    const r = await Api.statsRecords(days);
    if (!r || !r.rows) return;
    mergeRecords(r.rows.map((row) => ({
      id: 'c' + row[0] + '_' + row[1] + '_' + row[2],
      storeId: r.s[row[0]], taskId: r.t[row[1]],
      periodKey: row[2], late: !!row[3], doneAt: row[4] || null,
      verdicts: Array.isArray(row[5]) ? row[5] : [],
      /* 统计接口只回最新审批状态，不回理由原文；计分/状态只需要 status。 */
      excuses: row[6] ? [{ status: row[6] }] : []
    })));
  } catch (e) { delete _statsRecLoaded[k]; }
}

/* ---------------- 判定（不合格 / 警告，2026-11-14） ----------------
   openVerdict / warnCountOf / assessScore 都放在 util.js（纯函数，可在 test/unit.html 直接测）；
   这里只保留与之配套的派生状态：occStatus 会把「有未结案判定」的期次判成 rejected。 */

/* ---------------- 状态计算 ---------------- */
const ST_ORDER = { overdue: 0, rejected: 1, due: 2, normal: 3, late: 4, done: 5, na: 6 };
const ST_LABEL = {
  overdue: '已逾期', rejected: '待重做', due: '即将到期',
  normal: '进行中', late: '逾期完成', done: '已完成', na: '不适用'
};

function occStatus(due, task, rec, now) {
  if (rec) {
    if (openVerdict(rec)) return 'rejected';
    /* 发布人批准的延期视同按时；待审批、驳回仍显示逾期。 */
    return isEffectivelyLate(rec, due) ? 'late' : 'done';
  }
  const n = (now ? new Date(now) : new Date()).getTime();
  const d = new Date(due).getTime();
  if (n > d) return 'overdue';
  if (d - n <= (task.remindBeforeMin || 0) * 60000) return 'due';
  return 'normal';
}
function statusTagCls(st) {
  return st === 'overdue' ? 'tag-red' : st === 'rejected' ? 'tag-red' : st === 'due' ? 'tag-yellow' : st === 'done' ? 'tag-green'
    : st === 'late' ? 'tag-yellow' : st === 'normal' ? 'tag-gray' : 'tag-gray';
}

/* ---------------- 门店任务分桶 ---------------- */
/**
 * 返回门店在指定日期的任务分桶
 * bucket: today / week / month / future
 */
function storeBuckets(storeId, day, now) {
  const nowD = now ? new Date(now) : new Date();
  const ds = startOfDay(day).getTime(), de = endOfDay(day).getTime();
  const ws = startOfWeek(day).getTime(), we = endOfWeek(day).getTime();
  const ms = startOfMonth(day).getTime(), me2 = endOfMonth(day).getTime();
  const out = { today: [], week: [], month: [], future: [] };
  state.tasks.forEach(t => {
    if (t.status !== 'active') return;
    if (!t.storeIds.includes(storeId)) return;
    /* 次日截止的任务，凌晨 0–6 点看的是前一天那一期 */
    const pday = periodDate(t, day);
    const due0 = occDue(t, pday);
    const key0 = occKey(t, pday);
    const rec0 = getRecord(t.id, storeId, key0);
    /* 本期尚未生效（到期日早于生效日）→ 不进入今日/本周/本月，只进「全部」并标「待生效」 */
    if (!taskActiveOn(t, pday)) {
      out.future.push({ task: t, due: due0, key: key0, rec: rec0, status: 'na', notStarted: true });
      return;
    }
    const due = due0, key = key0, rec = rec0;
    const st = occStatus(due, t, rec, nowD);
    const item = { task: t, due: due, key: key, rec: rec, status: st };
    /* 还没到「开始显示时间」→ 不铺进今日/本周/本月，只进「全部」并标 later */
    if (notShownYet(t, nowD) && !rec) {
      item.later = true;
      out.future.push(item);
      return;
    }
    if (st === 'overdue') { out.today.push(item); return; }
    /* 次日截止的任务按「期次那天」归桶，不按截止时刻：
       晚上 8 点看到的是今天这一期（截止明早 6 点），凌晨 1 点看到的是昨天那一期（截止今早 6 点），
       两者都是「今日」要去做的活；按截止时刻归会掉到「本周」里去。 */
    if (t.cycle === 'daily' && t.dueNextDay) { out.today.push(item); return; }
    const dt = due.getTime();
    if (dt >= ds && dt <= de) out.today.push(item);
    else if (dt >= ws && dt <= we) out.week.push(item);
    else if (dt >= ms && dt <= me2) out.month.push(item);
    else out.future.push(item);
  });
  const cmp = (a, b) => (ST_ORDER[a.status] - ST_ORDER[b.status]) || (a.due - b.due);
  out.today.sort(cmp); out.week.sort(cmp); out.month.sort(cmp); out.future.sort(cmp);
  return out;
}

/** 未来 N 天 + 已逾期的未完成实例（用于提醒中心） */
function pendingOccurrences(storeId, aheadDays, now) {
  const nowD = now ? new Date(now) : new Date();
  const limit = addDays(endOfDay(nowD), aheadDays).getTime();
  const list = [], seen = new Set();
  for (let i = -10; i <= aheadDays + 1; i++) {
    const day = addDays(nowD, i);
    state.tasks.forEach(t => {
      if (t.status !== 'active' || !t.storeIds.includes(storeId)) return;
      if (!taskActiveOn(t, day)) return;
      const key = occKey(t, day);
      const sig = t.id + REC_SEP + key;
      if (seen.has(sig)) return;
      seen.add(sig);
      const due = occDue(t, day);
      const rec = getRecord(t.id, storeId, key);
      if (rec) return;
      if (due.getTime() > limit) return;
      const st = occStatus(due, t, null, nowD);
      if (st !== 'overdue' && st !== 'due') return;
      if (st === 'overdue' && !t.remindOverdue) return;
      list.push({ task: t, due: due, key: key, status: st });
    });
  }
  return list.sort((a, b) => ST_ORDER[a.status] - ST_ORDER[b.status] || a.due - b.due);
}

/* ---------------- 任务进度（管理公司视角） ---------------- */
function taskProgress(task, now, asOf) {
  const nowD = now ? new Date(now) : new Date();
  /* asOf：还原"截至某一刻"的状态。看历史某天时，那天之后才提交的记录应视为未交（2026-11-11） */
  const cut = asOf ? new Date(asOf) : nowD;
  const res = { expected: 0, done: 0, lateDone: 0, overdue: 0, dueSoon: 0, rejected: 0, rate: 0, cells: [] };
  const _joinOf = (id) => storeJoinYmd(id);
  const pday = periodDate(task, nowD);
  task.storeIds.forEach(sid => {
    const due = occDue(task, pday);
    /* 停止后的期次不再计入考核；停止前的历史期次保留。 */
    if (taskStoppedBefore(task, due) || (task.status === 'active' && !taskActiveOn(task, pday))) {
      res.cells.push({ storeId: sid, status: 'na' }); return;
    }
    /* 门店还没加入（本期到期日早于加入日）→ 不参与本期统计 */
    if (_joinOf(sid) && ymd(due) < _joinOf(sid)) { res.cells.push({ storeId: sid, status: 'na' }); return; }
    const key = occKey(task, pday);
    const rec0 = getRecord(task.id, sid, key);
    const rec = (rec0 && new Date(rec0.doneAt).getTime() > cut.getTime()) ? null : rec0;
    const st = occStatus(due, task, rec, nowD);
    res.cells.push({ storeId: sid, status: st, due: due, key: key, rec: rec });
    res.expected++;
    if (st === 'done') res.done++;
    else if (st === 'late') { res.done++; res.lateDone++; }
    else if (st === 'rejected') res.rejected++;
    else if (st === 'overdue') res.overdue++;
    else if (st === 'due') res.dueSoon++;
  });
  res.rate = pct(res.done, res.expected);
  return res;
}

/* ---------------- 门店完成统计 ---------------- */
/* 门店「加入日期」：新店上架前那些期次不该算进应完成（2026-11-24）
   苏州四店 11-23 才正式启用，但它在 19 个任务的门店列表里，
   按原口径会背 246 个历史期次，完成率直接 0%。 */
function storeJoinYmd(storeId) {
  const st = (state.stores || []).find(x => x.id === storeId);
  return (st && st.joinedAt) ? String(st.joinedAt).slice(0, 10) : '';
}
function storeCompletion(storeId, days, now) {
  const nowD = now ? new Date(now) : new Date();
  const from = addDays(startOfDay(nowD), -(days - 1));
  /* excused：实际晚交但发布人已批准，考核上已计入 ontime；单独留数便于核对，不重复计分。 */
  const acc = () => ({ expected: 0, done: 0, ontime: 0, late: 0, missed: 0, rejected: 0, excused: 0 });
  const total = acc();
  const byCycle = { daily: acc(), weekly: acc(), monthly: acc(), once: acc() };
  const trend = [];
  const seen = new Set();
  const dayStats = {};

  const joinYmd = storeJoinYmd(storeId);
  for (let i = 0; i < days; i++) {
    const day = addDays(from, i);
    const dkey = ymd(day);
    if (!dayStats[dkey]) dayStats[dkey] = acc();
    /* 加入之前的日期整段跳过：既不算应完成，也不算逾期 */
    if (joinYmd && dkey < joinYmd) continue;
    state.tasks.forEach(t => {
      if (!t.storeIds.includes(storeId)) return;
      if (!taskActiveOn(t, day)) return;
      const due = occDue(t, day);
      if (taskStoppedBefore(t, due)) return;
      /* 专项任务（once）没有「日」的概念，只在某一个时间点结算：
         · 到了截止当天 → 计入（交了算完成，没交算逾期未交）
         · 截止日还没到，但门店**已经提交** → 立即计入
           （原来的写法是一律「非截止日跳过」，导致提前完成的任务在考核里查不到：
             任务卡片显示 1/1、100%，考核统计却是 0 —— 2026-10-22 用户实测反馈）
         · 截止日早于统计窗口的，不再复算进来 */
      if (t.cycle === 'once' && ymd(due) !== ymd(day)) {
        const recEarly0 = getRecord(t.id, storeId, 'once');
        const recEarly = (recEarly0 && recEarly0.doneAt && new Date(recEarly0.doneAt).getTime() > nowD.getTime()) ? null : recEarly0;
        if (!recEarly) return;                       // 没交且不是截止日 → 不算
        if (ymd(due) < ymd(from)) return;            // 截止日早于窗口 → 不算
      }
      const key = occKey(t, day);
      const sig = t.id + REC_SEP + key;
      if (seen.has(sig)) return;
      seen.add(sig);
      /* 历史区间不能把区间结束后补交的记录算成区间内完成（与 taskProgress 的 asOf 口径一致）。 */
      const rec0 = getRecord(t.id, storeId, key);
      const rec = (rec0 && rec0.doneAt && new Date(rec0.doneAt).getTime() > nowD.getTime()) ? null : rec0;
      /* 口径（2026-10-22 用户确认，「应到 / 实到」语义）：
         · 已到截止时刻 → 一定计入「应完成」，提交了算已完成，没提交算逾期未提交
         · 未到截止时刻 → 只有「已经提交」的才计入（应完成 +1、已完成 +1）
           否则提前交的任务当天看不到，且会把未来天数全算成应完成
         提前提交的完成时间早于截止 → 按时完成，不计逾期 */
      if (!rec && due.getTime() > nowD.getTime()) return;
      [total, byCycle[t.cycle] || total, dayStats[dkey]].forEach(a => {
        if (!a) return;
        a.expected++;
        /* 有未结案判定（不合格/警告）→ 这期不算完成，但也**不算逾期未交**
           （不合格不额外扣分，靠完成率体现；警告的扣分单独算） */
        if (rec && !openVerdict(rec)) {
          a.done++;
          if (isEffectivelyLate(rec, due)) a.late++;
          else {
            a.ontime++;
            /* 按时口径里含「延期获批」；真实按时与视同按时分开留痕。 */
            if (isActuallyLate(rec, due)) a.excused = (a.excused || 0) + 1;
          }
        } else if (rec) a.rejected++;
        else a.missed++;
      });
    });
  }
  /* 警告次数（考核用）：按判定发生时间落进统计窗口，不受「期次去重」影响 */
  const fromTs = from.getTime(), nowTs = nowD.getTime();
  let warnN = 0;
  (state.records || []).forEach(r => {
    if (r.storeId !== storeId) return;
    (r.verdicts || []).forEach(v => {
      if (v.kind !== 'warn') return;
      const ts = new Date(v.at).getTime();
      if (ts >= fromTs && ts <= nowTs) warnN++;
    });
  });

  for (const k in dayStats) trend.push({ day: k, ...dayStats[k] });
  trend.sort((a, b) => a.day < b.day ? -1 : 1);

  function fin(a) {
    return {
      expected: a.expected, done: a.done, ontime: a.ontime, late: a.late, missed: a.missed, rejected: a.rejected,
      excused: a.excused || 0,
      rate: pct(a.done, a.expected), ontimeRate: pct(a.ontime, a.expected)
    };
  }
  return {
    storeId, days, ...fin(total), warnN: warnN,
    byCycle: { daily: fin(byCycle.daily), weekly: fin(byCycle.weekly), monthly: fin(byCycle.monthly), once: fin(byCycle.once) },
    trend: trend
  };
}

/* ---------------- 部门 / 管理公司统计 ---------------- */
function demandStats(days, now, until) {
  const nowD = now ? new Date(now) : new Date();
  const from = addDays(startOfDay(nowD), -(days - 1)).getTime();
  /* until：区间上界（含当天），不传 = 不限制 */
  const to = until ? new Date(new Date(until).getFullYear(), new Date(until).getMonth(), new Date(until).getDate(), 23, 59, 59, 999).getTime() : Infinity;
  const list = visibleDemands().filter(d => {
    const t = new Date(d.createdAt).getTime();
    return t >= from && t <= to;
  });
  const c = { total: list.length, pending: 0, approved: 0, assigned: 0, completed: 0, confirmed: 0, rejected: 0 };
  list.forEach(d => { c[d.status] = (c[d.status] || 0) + 1; });

  const reviewed = list.filter(d => d.review);
  const pass = reviewed.filter(d => d.review.result === 'pass').length;
  const reject = reviewed.filter(d => d.review.result === 'reject').length;

  let reviewMs = 0, reviewN = 0;
  reviewed.forEach(d => {
    const v = new Date(d.review.at).getTime() - new Date(d.createdAt).getTime();
    if (v >= 0) { reviewMs += v; reviewN++; }
  });

  const handled = list.filter(d => d.assign && d.complete);
  let handleMs = 0, handleN = 0, overdueHandled = 0, onTimeHandled = 0;
  handled.forEach(d => {
    const v = new Date(d.complete.at).getTime() - new Date(d.assign.at).getTime();
    if (v >= 0) { handleMs += v; handleN++; }
    if (d.assign.expectDate && new Date(d.complete.at).getTime() > atTime(d.assign.expectDate, '23:59').getTime()) overdueHandled++;
    else onTimeHandled++;
  });

  const assignPending = list.filter(d => d.assign && !d.complete);
  assignPending.forEach(d => {
    if (d.assign.expectDate && nowD.getTime() > atTime(d.assign.expectDate, '23:59').getTime()) overdueHandled++;
  });

  /* 按部门：被派发处理量 */
  const byDept = {};
  state.departments.forEach(x => { byDept[x] = { dept: x, assigned: 0, done: 0, onTime: 0, overdue: 0, msSum: 0, msN: 0 }; });
  list.forEach(d => {
    if (!d.assign) return;
    const b = byDept[d.assign.dept]; if (!b) return;
    b.assigned++;
    if (d.complete) {
      b.done++;
      const v = new Date(d.complete.at).getTime() - new Date(d.assign.at).getTime();
      if (v >= 0) { b.msSum += v; b.msN++; }
      if (d.assign.expectDate && new Date(d.complete.at).getTime() > atTime(d.assign.expectDate, '23:59').getTime()) b.overdue++;
      else b.onTime++;
    } else if (d.assign.expectDate && nowD.getTime() > atTime(d.assign.expectDate, '23:59').getTime()) {
      b.overdue++;
    }
  });

  /* 按责任人 */
  const byPerson = {};
  list.forEach(d => {
    if (!d.assign) return;
    const k = d.assign.toId;
    if (!byPerson[k]) byPerson[k] = { id: k, name: d.assign.toName, dept: d.assign.dept, assigned: 0, done: 0, onTime: 0, overdue: 0, msSum: 0, msN: 0 };
    const b = byPerson[k];
    b.assigned++;
    if (d.complete) {
      b.done++;
      const v = new Date(d.complete.at).getTime() - new Date(d.assign.at).getTime();
      if (v >= 0) { b.msSum += v; b.msN++; }
      if (d.assign.expectDate && new Date(d.complete.at).getTime() > atTime(d.assign.expectDate, '23:59').getTime()) b.overdue++;
      else b.onTime++;
    } else if (d.assign.expectDate && nowD.getTime() > atTime(d.assign.expectDate, '23:59').getTime()) {
      b.overdue++;
    }
  });

  return {
    days, ...c,
    window: list,
    passRate: pct(pass, pass + reject),
    rejectRate: pct(reject, pass + reject),
    archiveRate: pct(c.confirmed, c.total),
    resolveRate: pct(c.completed + c.confirmed, c.total),
    avgReviewMs: reviewN ? reviewMs / reviewN : 0,
    avgHandleMs: handleN ? handleMs / handleN : 0,
    overdueHandled, onTimeHandled,
    byDept: Object.values(byDept).filter(x => x.assigned > 0),
    byPerson: Object.values(byPerson).sort((a, b) => b.assigned - a.assigned)
  };
}

/** 管理公司发布任务统计（按部门） */
function taskPublishStats(days, now, until) {
  const nowD = now ? new Date(now) : new Date();
  const from = addDays(startOfDay(nowD), -(days - 1)).getTime();
  const to = until ? new Date(new Date(until).getFullYear(), new Date(until).getMonth(), new Date(until).getDate(), 23, 59, 59, 999).getTime() : Infinity;
  const byDept = {};
  state.departments.forEach(x => { byDept[x] = { dept: x, tasks: 0, covers: 0, done: 0, expected: 0, overdue: 0, dueSoon: 0, open: 0 }; });
  state.tasks.forEach(t => {
    const created = new Date(t.createdAt).getTime();
    if (created < from || created > to) return;
    const b = byDept[t.dept]; if (!b) return;
    b.tasks++;
    const p = taskProgress(t, nowD);
    b.covers += t.storeIds.length;
    b.done += p.done; b.expected += p.expected;
    b.overdue += p.overdue; b.dueSoon += p.dueSoon;
    b.open += (p.expected - p.done);
  });
  return { byDept: Object.values(byDept).filter(x => x.tasks > 0) };
}

/* ---------------- 全公司总览（用于首页/考核） ---------------- */
function companyOverview(days, now) {
  const nowD = now ? new Date(now) : new Date();
  const rows = state.stores.map(s => {
    const c = storeCompletion(s.id, days, nowD);
    const city = s.city;
    return { store: s, city: city, ...c };
  });
  const sum = rows.reduce((a, r) => {
    a.expected += r.expected; a.done += r.done; a.ontime += r.ontime; a.late += r.late; a.missed += r.missed;
    a.excused += r.excused || 0;
    return a;
  }, { expected: 0, done: 0, ontime: 0, late: 0, missed: 0, excused: 0 });
  sum.rate = pct(sum.done, sum.expected);
  sum.ontimeRate = pct(sum.ontime, sum.expected);
  return { rows: rows, total: sum };
}

/* =========================================================
   任务写操作
   ========================================================= */
/* ---------- 首期到期时刻与生效日顺延（2026-11-09） ----------
   新建周期任务时，如果"第一期"的截止时刻已经过了（或不足 15 分钟），
   就把生效日顺延到明天。否则会出现"下午建一条 06:00 的每日任务，
   当天立刻算逾期未交、并马上收到『任务已逾期』通知"的问题。 */
function firstDueFrom(task, sd) {
  const parts = String(task.time || '23:59').split(':');
  const hh = Number(parts[0]) || 0, mm = Number(parts[1]) || 0;
  const base = new Date((sd || ymd(new Date())) + 'T00:00:00');
  if (task.cycle === 'daily') {
    return new Date(base.getFullYear(), base.getMonth(), base.getDate() + (task.dueNextDay ? 1 : 0), hh, mm, 0);
  }
  if (task.cycle === 'weekly') {
    const wd = Number(task.weekday) || 7;                 // 1=周一 … 7=周日
    const baseWd = base.getDay() === 0 ? 7 : base.getDay();
    const ahead = (wd - baseWd + 7) % 7;
    return new Date(base.getFullYear(), base.getMonth(), base.getDate() + ahead, hh, mm, 0);
  }
  if (task.cycle === 'monthly') {
    const want = Number(task.monthDay) || 1;
    const last = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
    let d1 = new Date(base.getFullYear(), base.getMonth(), Math.min(want, last), hh, mm, 0);
    if (d1.getTime() < base.getTime()) {
      const last2 = new Date(base.getFullYear(), base.getMonth() + 2, 0).getDate();
      d1 = new Date(base.getFullYear(), base.getMonth() + 1, Math.min(want, last2), hh, mm, 0);
    }
    return d1;
  }
  return task.deadline ? new Date(task.deadline) : null;    // once
}
function autoStartDate(task) {
  if (!task) return task;
  const sd = task.startDate || ymd(new Date());
  if (task.cycle === 'once') return sd;
  const first = firstDueFrom(task, sd);
  if (!first) return sd;
  const BUFFER = 15 * 60000;                                // 不足 15 分钟也算来不及
  if (first.getTime() - Date.now() < BUFFER) {
    const now = new Date();
    return ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  }
  return sd;
}

const API_BASE = (window.Api && window.Api.base) || '';
/* 直接 fetch 的任务/需求接口也必须带当前部门头，否则多店人员会被服务端解析成主店。 */
function directApi(method, path, body) {
  const headers = { Authorization: 'Bearer ' + localStorage.getItem('cwsj_token_v1') };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const curStore = localStorage.getItem('cwsj_store_v1');
  if (curStore) headers['X-CWSJ-Store'] = curStore;
  return fetch(API_BASE + path, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  }).then(async (r) => {
    let j = null;
    try { j = await r.json(); } catch (_) { j = null; }
    if (r.ok && j && typeof j.version === 'number' && window.Api && typeof Api.setVersion === 'function') {
      Api.setVersion(j.version);
    }
    if (!r.ok) {
      const out = (j && typeof j === 'object') ? j : {};
      out.ok = false;
      out.msg = out.msg || ('请求失败（' + r.status + '）');
      return out;
    }
    return j || { ok: false, msg: '服务器返回异常（' + r.status + '）' };
  }).catch(() => ({ ok: false, msg: '连不上服务器，请检查网络' }));
}
function demandApi(method, path, body) { return directApi(method, path, body); }
function taskApi(method, path, body) { return directApi(method, path, body); }

async function createTask(data) {
  const t = Object.assign({
    id: uid('T'), images: [], links: [], remindBeforeMin: 120, remindOverdue: true,
    startDate: ymd(new Date()), stopDate: null, status: 'active',
    creatorId: me.id, creatorName: me.name, createdAt: new Date().toISOString()
  }, data);
  if (!t.dept) t.dept = (me && (me.dept || me.storeName)) || '';
  /* 首期已过 → 生效日顺延到明天（改历史数据不受影响：编辑走的是 Object.assign，不走这里） */
  t.startDate = autoStartDate(t);
  if (window.__TASK_API__) {
    const r = await taskApi('POST', '/api/tasks', { task: t });
    if (!r || !r.ok) throw new Error((r && r.msg) || '创建任务失败');
    const saved = r.task || t;
    state.tasks.unshift(saved);
    return saved;
  }
  state.tasks.unshift(t);
  saveState();
  return t;
}
function findTask(id) { return state.tasks.find(t => t.id === id) || null; }
async function stopTask(id) {
  const t = findTask(id);
  if (!t) return;
  if (window.__TASK_API__) {
    const r = await taskApi('POST', '/api/tasks/' + encodeURIComponent(id) + '/stop');
    if (!r || !r.ok) throw new Error((r && r.msg) || '停止任务失败');
    Object.assign(t, r.task || { status: 'stopped', stoppedAt: new Date().toISOString() });
    return;
  }
  t.status = 'stopped'; t.stoppedAt = new Date().toISOString();
  saveState();
}
async function resumeTask(id) {
  const t = findTask(id);
  if (!t) return;
  if (window.__TASK_API__) {
    const r = await taskApi('POST', '/api/tasks/' + encodeURIComponent(id) + '/resume');
    if (!r || !r.ok) throw new Error((r && r.msg) || '恢复任务失败');
    Object.assign(t, r.task || { status: 'active', stoppedAt: null });
    return;
  }
  t.status = 'active'; t.stoppedAt = null;
  saveState();
}
async function removeTask(id) {
  if (window.__TASK_API__) {
    const r = await taskApi('DELETE', '/api/tasks/' + encodeURIComponent(id));
    if (!r || !r.ok) throw new Error((r && r.msg) || '删除任务失败');
  }
  state.tasks = state.tasks.filter(t => t.id !== id);
  state.records = state.records.filter(r => r.taskId !== id);
  if (!window.__TASK_API__) saveState();
}
async function patchTaskRemote(id, patch) {
  const t = findTask(id);
  if (!t) return null;
  if (window.__TASK_API__) {
    const r = await taskApi('PATCH', '/api/tasks/' + encodeURIComponent(id), { patch: patch });
    if (!r || !r.ok) throw new Error((r && r.msg) || '保存任务失败');
    if (r.task) Object.assign(t, r.task); else Object.assign(t, patch);
    return r.task || t;
  }
  Object.assign(t, patch);
  saveState();
  return t;
}

/* ---------------- 提交完成 ---------------- */
async function submitDone(taskId, storeId, key, payload) {
  const t = findTask(taskId);
  if (!t) return null;
  /* 服务端模式：走原子接口。整份覆盖在并发下会互相冲掉（实测丢数据） */
  if (window.__SERVER_MODE && window.Api) {
    const body = {
      taskId, periodKey: key,
      text: payload.text, images: payload.images || [], links: payload.links || [],
    };
    /* 视频（2026-12-03）：调用方没带 videos 就不放进 body。
       旧缓存页面（v1.2.0 之前）正是这种 —— 服务端会保留库里已有的视频，
       否则门店改一次提交就把已传的视频抹掉了。 */
    if (Array.isArray(payload.videos)) body.videos = payload.videos;
    if (Object.prototype.hasOwnProperty.call(payload, 'excuseReason')) body.excuseReason = payload.excuseReason;
    const r = await Api.submitRecord(body);
    if (!Array.isArray(state.records)) state.records = [];
    const i = state.records.findIndex(x => x.taskId === taskId && x.storeId === storeId && x.periodKey === key);
    if (i >= 0) state.records[i] = r.record; else state.records.push(r.record);
    _ri = null;
    return r.record;
  }
  let rec = getRecord(taskId, storeId, key);
  const due = occDue(t, periodDate(t, new Date()));
  const nowIso = new Date().toISOString();
  const isLate = new Date(nowIso).getTime() > due.getTime() + 60000;
  const excuseText = String(payload.excuseReason == null ? '' : payload.excuseReason).trim();
  const storedPayload = Object.assign({}, payload);
  delete storedPayload.excuseReason;
  const newLocalExcuse = () => ({
    id: 'E' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    reason: excuseText, status: 'pending', submittedAt: nowIso,
    submittedBy: (me && (me.personId || me.id)) || '', submittedByName: (me && me.name) || '',
    decidedAt: null, decidedBy: '', decidedByName: ''
  });
  if (rec) {
    const firstSubmittedAt = rec.firstSubmittedAt || rec.doneAt || nowIso;
    Object.assign(rec, storedPayload, { doneAt: nowIso, late: isLate, editedAt: nowIso, firstSubmittedAt: firstSubmittedAt });
    /* 与 /api/record/submit 同口径：新提交版本取代旧审批结论。 */
    const cur = excuseLatest(rec);
    if (cur && (cur.status === 'pending' || cur.status === 'approved' || cur.status === 'rejected')) {
      cur.supersededFrom = cur.status; cur.status = 'superseded'; cur.supersededAt = nowIso;
    }
    if (isLate && excuseText) {
      if (!Array.isArray(rec.excuses)) rec.excuses = [];
      rec.excuses.push(newLocalExcuse());
    }
  } else {
    rec = Object.assign({
      id: uid('R'), taskId, storeId, periodKey: key, due: due.toISOString(),
      doneAt: nowIso, firstSubmittedAt: nowIso, late: isLate, by: (me && me.type === 'store') ? me.mgr : (me ? me.name : '')
    }, storedPayload);
    if (isLate && excuseText) rec.excuses = [newLocalExcuse()];
    state.records.push(rec);
  }
  saveState();
  return rec;
}
async function revokeDone(taskId, storeId, key) {
  if (window.__SERVER_MODE && window.Api) {
    await Api.revokeRecord(taskId, key);
    state.records = state.records.filter(r => !(r.taskId === taskId && r.storeId === storeId && r.periodKey === key));
    _ri = null;
    return;
  }
  state.records = state.records.filter(r => !(r.taskId === taskId && r.storeId === storeId && r.periodKey === key));
  saveState();
}

/* =========================================================
   需求（提需）流程
   ========================================================= */
const DEMAND_STATUS = {
  pending: { label: '待评估', cls: 'd-pending', tag: 'tag-blue', step: 1 },
  approved: { label: '已通过 · 待派发', cls: 'd-approved', tag: 'tag-yellow', step: 2 },
  assigned: { label: '处理中', cls: 'd-assigned', tag: 'tag-purple', step: 3 },
  completed: { label: '已完成 · 待门店确认', cls: 'd-completed', tag: 'tag-green', step: 4 },
  confirmed: { label: '已确认归档', cls: 'd-confirmed', tag: 'tag-green', step: 5 },
  rejected: { label: '已驳回', cls: 'd-rejected', tag: 'tag-red', step: 0 }
};
const DEMAND_FLOW = ['提交需求', '管委会评估', '派发责任人', '处理完成', '门店确认'];

function findDemand(id) { return state.demands.find(d => d.id === id) || null; }
/* 谁提的谁能删；管理公司管理员可删；其他人不行 */
function canDeleteDemand(d) {
  if (!d || !me || d.deletedAt) return false;
  /* 只有「待评估 / 已驳回」可删；已进入流程或已归档的不允许 */
  if (d.status !== 'pending' && d.status !== 'rejected') return false;
  if (isAdmin()) return true;
  if (isStore() && d.storeId === me.id) return true;
  /* 门店人员账号（staff）是否允许删除待评估需求尚未定口径，先保持不提供 */
  return false;
}
function visibleDemands() { return state.demands.filter(d => !d.deletedAt && !d.archivedAt); }
function archivedDemands() { return state.demands.filter(d => !d.deletedAt && d.archivedAt); }
function applyDemandResult(r, id) {
  if (!r || !r.demand) return null;
  const dd = r.demand;
  const i = state.demands.findIndex(x => x.id === (dd.id || id));
  if (i >= 0) state.demands[i] = dd;
  else state.demands.unshift(dd);
  return dd;
}
function canArchiveDemand(d) {
  if (!d || !me || !(isAdmin() || isCommittee()) || d.deletedAt || d.archivedAt) return false;
  return d.status === 'completed' || d.status === 'confirmed';
}
async function archiveDemandById(id, on) {
  const d = findDemand(id);
  if (!d || !(isAdmin() || isCommittee())) return false;
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands/' + encodeURIComponent(id) + '/archive', { on: !!on });
    if (!r || !r.ok) throw new Error((r && r.msg) || '归档操作失败');
    applyDemandResult(r, id);
    return true;
  }
  if (on) {
    d.archivedAt = new Date().toISOString();
    d.archivedBy = me.name;
    d.logs.push({ at: d.archivedAt, by: me.name, action: '归档需求', note: '' });
  } else {
    d.archivedAt = null; d.archivedBy = null;
    d.logs.push({ at: new Date().toISOString(), by: me.name, action: '取消归档', note: '' });
  }
  saveState(true);
  return true;
}
async function deleteDemandById(id) {
  const d = findDemand(id);
  if (!d || d.deletedAt) return false;
  if (!canDeleteDemand(d)) return false;
  if (window.__DEMAND_API__) {
    const r = await demandApi('DELETE', '/api/demands/' + encodeURIComponent(id));
    if (!r || !r.ok) throw new Error((r && r.msg) || '删除需求失败');
    applyDemandResult(r, id);
    return true;
  }
  /* 软删除：记录保留，列表里不再出现；顺便写一条日志，便于事后追溯 */
  d.deletedAt = new Date().toISOString();
  d.deletedBy = me.id;
  d.deletedByName = me.name + (isHq() ? '（' + me.dept + '）' : '（' + d.storeName + '）');
  d.logs.push({ at: d.deletedAt, by: d.deletedByName, action: '删除需求', note: '状态：' + ((DEMAND_STATUS[d.status] || {}).label || d.status) });
  saveState(true);
  return true;
}
function demandNextCode() {
  const d = ymd(new Date()).replace(/-/g, '');
  const n = state.demands.filter(x => x.code && x.code.indexOf('XQ' + d) === 0).length + 1;
  return 'XQ' + d + String(n).padStart(3, '0');
}
function dlog(d, action, note) {
  d.logs.push({ at: new Date().toISOString(), by: me.name + '（' + (isStore() ? me.name : (me.dept || me.storeName || '')) + '）', action: action, note: note || '' });
}
/* 被驳回后由提出门店修改并重新提交：回到「待评估」，清空上一轮的评估/派发/处理结果
   （历史不会丢——都在 logs 里），让管委会重新评审。 */
async function resubmitDemand(id, patch) {
  const d = findDemand(id);
  if (!d) return null;
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands', { demand: {
      id: id, storeId: me.id,
      title: patch.title, desc: patch.desc, targetDept: patch.targetDept,
      images: patch.images, links: patch.links
    } });
    if (!r || !r.ok) throw new Error((r && r.msg) || '重新提交失败');
    return applyDemandResult(r, id) || d;
  }
  const s = getStore(d.storeId);
  Object.assign(d, patch);
  d.status = 'pending';
  d.review = null;
  d.assign = null;
  d.complete = null;
  d.confirm = null;
  d.logs.push({
    at: new Date().toISOString(),
    by: (s ? s.mgr : '门店') + '（' + d.storeName + '）',
    action: '修改后重新提交',
    note: '等待管委会重新评估'
  });
  saveState(true);
  return d;
}
async function createDemand(data) {
  const s = getStore(me.id);
  const d = Object.assign({
    id: uid('XQ'), code: demandNextCode(),
    storeId: me.id, storeName: s ? s.name : (me.storeName || me.name),
    images: [], links: [], createdAt: new Date().toISOString(),
    status: 'pending', review: null, assign: null, complete: null, confirm: null, logs: []
  }, data);
  d.logs = [{ at: d.createdAt, by: (s ? s.mgr : me.name) + '（' + (s ? s.name : d.storeName) + '）', action: '提交需求', note: '' }];
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands', { demand: d });
    if (!r || !r.ok) throw new Error((r && r.msg) || '提交需求失败');
    return applyDemandResult(r, d.id) || d;
  }
  state.demands.unshift(d);
  saveState(true);
  return d;
}
async function reviewDemand(id, result, comment) {
  const d = findDemand(id); if (!d) return;
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands/' + encodeURIComponent(id) + '/review', { result: result, comment: comment });
    if (!r || !r.ok) throw new Error((r && r.msg) || '评估失败');
    return applyDemandResult(r, id);
  }
  d.review = { byId: me.id, byName: me.name, at: new Date().toISOString(), result: result, comment: comment };
  d.status = result === 'pass' ? 'approved' : 'rejected';
  d.assign = null;
  d.logs.push({ at: d.review.at, by: me.name + '（管委会）', action: result === 'pass' ? '评估通过' : '评估驳回', note: comment });
  saveState();
}
async function assignDemand(id, toId, expectDate, note) {
  const d = findDemand(id); if (!d) return;
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands/' + encodeURIComponent(id) + '/assign', { toId: toId, expectDate: expectDate, note: note });
    if (!r || !r.ok) throw new Error((r && r.msg) || '派发失败');
    return applyDemandResult(r, id);
  }
  const u = getHq(toId);
  d.assign = { toId: toId, toName: u ? u.name : '—', dept: u ? u.dept : '—', at: new Date().toISOString(), expectDate: expectDate, note: note || '' };
  d.status = 'assigned';
  d.complete = null;
  d.logs.push({ at: d.assign.at, by: me.name + '（管委会）', action: '派发给 ' + d.assign.toName + '（' + d.assign.dept + '）', note: '期望完成：' + expectDate + (note ? '　' + note : '') });
  saveState();
}
async function completeDemand(id, text, images, links) {
  const d = findDemand(id); if (!d) return;
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands/' + encodeURIComponent(id) + '/complete', { text: text, images: images, links: links });
    if (!r || !r.ok) throw new Error((r && r.msg) || '提交处理结果失败');
    return applyDemandResult(r, id);
  }
  d.complete = { byId: me.id, byName: me.name, at: new Date().toISOString(), text: text, images: images || [], links: links || [] };
  d.status = 'completed';
  d.logs.push({ at: d.complete.at, by: me.name + '（' + me.dept + '）', action: '完成处理', note: text });
  saveState();
}
async function confirmDemand(id, rating, comment) {
  const d = findDemand(id); if (!d) return;
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands/' + encodeURIComponent(id) + '/confirm', { rating: rating, comment: comment });
    if (!r || !r.ok) throw new Error((r && r.msg) || '确认失败');
    return applyDemandResult(r, id);
  }
  d.confirm = { at: new Date().toISOString(), rating: rating, comment: comment || '' };
  d.status = 'confirmed';
  const s = getStore(d.storeId);
  d.logs.push({ at: d.confirm.at, by: (s ? s.mgr : '门店') + '（' + d.storeName + '）', action: '确认完成并评分', note: rating + ' 星' + (comment ? '　' + comment : '') });
  saveState();
}
async function reopenDemand(id, comment) {
  const d = findDemand(id); if (!d) return;
  if (window.__DEMAND_API__) {
    const r = await demandApi('POST', '/api/demands/' + encodeURIComponent(id) + '/reopen', { comment: comment });
    if (!r || !r.ok) throw new Error((r && r.msg) || '退回失败');
    return applyDemandResult(r, id);
  }
  d.status = 'assigned';
  d.complete = null; d.confirm = null;
  const s = getStore(d.storeId);
  d.logs.push({ at: new Date().toISOString(), by: (s ? s.mgr : '门店') + '（' + d.storeName + '）', action: '退回重做', note: comment || '' });
  saveState();
}

/* ---------------- 通讯录 ---------------- */
async function upsertContact(c) {
  /* 2026-12-22 审计：接口失败不能先改本地并提示成功；成功后再更新 state。 */
  if (window.__CONTACT_API__) {
    const r = await demandApi('POST', '/api/contacts', { contact: c });
    if (!r || !r.ok) throw new Error((r && r.msg) || '保存联系人失败');
    const saved = r.contact || c;
    if (saved.id) {
      const i = state.contacts.findIndex(x => x.id === saved.id);
      if (i >= 0) state.contacts[i] = Object.assign(state.contacts[i], saved);
      else state.contacts.push(saved);
    }
    return saved;
  }
  const target = c.id ? state.contacts.find(x => x.id === c.id) : null;
  if (target) Object.assign(target, c);
  else { c.id = uid('C'); state.contacts.push(c); }
  saveState();
  return c;
}
async function removeContact(id) {
  if (window.__CONTACT_API__) {
    const r = await demandApi('DELETE', '/api/contacts/' + encodeURIComponent(id));
    if (!r || !r.ok) throw new Error((r && r.msg) || '删除联系人失败');
    state.contacts = state.contacts.filter(c => c.id !== id);
    return true;
  }
  state.contacts = state.contacts.filter(c => c.id !== id);
  saveState();
  return true;
}

/* =========================================================
   提醒中心
   ========================================================= */
function buildReminders() {
  const now = new Date();
  const out = { urgent: [], soon: [], info: [] };
  if (isStoreSide()) {
    pendingOccurrences(me.id, 7, now).forEach(it => {
      const o = {
        type: 'task', id: it.task.id, key: it.key, due: it.due,
        title: it.task.title,
        meta: CYCLE_LABEL[it.task.cycle] + ' · ' + cycleDesc(it.task)
      };
      if (it.status === 'overdue') out.urgent.push(o); else out.soon.push(o);
    });
    visibleDemands().filter(d => d.storeId === me.id && d.status === 'completed').forEach(d => {
      out.info.push({ type: 'demand', id: d.id, title: d.title, meta: '需求已完成，待你确认：' + d.code });
    });
  } else if (isHq()) {
    if (isCommittee()) {
      visibleDemands().filter(d => d.status === 'pending').forEach(d => {
        out.urgent.push({ type: 'review', id: d.id, title: d.title, meta: '待评估 · ' + d.storeName + ' · ' + d.code });
      });
      visibleDemands().filter(d => d.status === 'approved').forEach(d => {
        out.soon.push({ type: 'assign', id: d.id, title: d.title, meta: '已通过待派发 · ' + d.storeName + ' · ' + d.code });
      });
    }
    visibleDemands().filter(d => d.assign && d.assign.toId === me.id && d.status === 'assigned').forEach(d => {
      const over = d.assign.expectDate && now.getTime() > atTime(d.assign.expectDate, '23:59').getTime();
      const o = { type: 'handle', id: d.id, title: d.title, meta: (over ? '⚠ 已超期望完成时间 · ' : '待处理 · ') + d.storeName + ' · ' + d.code };
      (over ? out.urgent : out.soon).push(o);
    });
    state.tasks.filter(t => t.creatorId === me.id && t.status === 'active').forEach(t => {
      const p = taskProgress(t, now);
      if (p.overdue > 0) out.urgent.push({ type: 'taskstat', id: t.id, title: t.title, meta: '我发布的任务：' + p.overdue + ' 家门店逾期未完成' });
      else if (p.dueSoon > 0) out.soon.push({ type: 'taskstat', id: t.id, title: t.title, meta: '我发布的任务：' + p.dueSoon + ' 家门店即将到期' });
    });
  }
  return out;
}

/* ---------------- 通用查询 ---------------- */
function storesByCity() {
  const g = {};
  state.stores.forEach(s => { (g[s.city] = g[s.city] || []).push(s); });
  return g;
}
function allStores() { return state.stores.slice(); }
function hqDeptList() {
  const out = ['总部'];
  (state.departments || []).forEach((d) => { if (d && out.indexOf(d) < 0) out.push(d); });
  return out;
}
function hqByDept() {
  const g = {};
  hqDeptList().forEach(d => { g[d] = []; });
  (state.hqUsers || []).forEach(u => { const d = u.dept || '总部'; (g[d] = g[d] || []).push(u); });
  return g;
}
function hqSelectList() {
  const g = hqByDept();
  const order = hqDeptList();
  Object.keys(g).forEach(d => { if (order.indexOf(d) < 0) order.push(d); });
  return order.map(dept => ({
    dept,
    users: (g[dept] || []).filter(u => u.enabled !== false),
  })).filter(x => x.users.length);
}

/* =========================================================
   管理员后台（门店 / 分区 / 部门 / 账号 / 权限）
   ========================================================= */

function nextStoreId() {
  let max = 0;
  state.stores.forEach(s => { const m = /^ST(\d+)$/.exec(s.id); if (m) max = Math.max(max, Number(m[1])); });
  return 'ST' + String(max + 1).padStart(2, '0');
}
function nextStoreCode() {
  let max = 0;
  state.stores.forEach(s => { const m = /^S(\d+)$/.exec(s.code); if (m) max = Math.max(max, Number(m[1])); });
  return 'S' + String(max + 1).padStart(3, '0');
}


/* =========================================================
   门店 / 人员账号的增删改
   服务端模式：必须走后端接口 —— 只在 state 里 push 会得到一个「前端看得见、
   users 表里没有」的空壳账号，店长根本登不进去。
   后端接的是管理员后台原有的「+ 新增门店 / + 新增人员账号」按钮，不新增页面。
   ========================================================= */
async function addStore(data) {
  if (window.__SERVER_MODE && window.Api) {
    const r = await Api.adminSave('store', 'create', null, data);
    return (state.stores || []).find(s => s.id === r.id) || null;
  }
  const s = Object.assign({
    id: nextStoreId(), code: nextStoreCode(), enabled: true,
    pwd: '123456', type: 'store', regionId: null
  }, data);
  /* 账号默认与门店编码一致，避免新增门店无法登录 */
  if (!s.account) s.account = s.code;
  state.stores.push(s); saveState(); return s;
}
async function updateStore(id, patch) {
  const s = getStore(id); if (!s) return;
  if (window.__SERVER_MODE && window.Api) {
    await Api.adminSave('store', 'update', id, Object.assign({}, s, patch));
    return;
  }
  Object.assign(s, patch); saveState();
}
async function removeStore(id) {
  if (window.__SERVER_MODE && window.Api) {
    await Api.adminSave('store', 'delete', id, null);
  }
  state.stores = state.stores.filter(s => s.id !== id);
  state.records = state.records.filter(r => r.storeId !== id);
  if (!window.__SERVER_MODE) saveState();
}
function addRegion(name) {
  const r = { id: uid('RG'), name: name };
  state.regions.push(r); saveState(); return r;
}
function removeRegion(id) {
  state.regions = state.regions.filter(r => r.id !== id);
  state.stores.forEach(s => { if (s.regionId === id) s.regionId = null; });
  saveState();
}
function addDepartment(name) { state.departments.push(name); saveState(); }
function removeDepartment(name) {
  state.departments = state.departments.filter(d => d !== name);
  saveState();
}
/* 服务端写接口返回权威 state 后，清掉完成记录索引缓存 */
window.__refreshAfterServerWrite = function () { _ri = null; };

/* =========================================================
   考核设置与得分计算
   ========================================================= */
function getAssessCfg() { return normalizeAssessCfg(state.assessCfg); }
function saveAssessCfg(cfg) { state.assessCfg = normalizeAssessCfg(cfg); saveState(); }

/** 门店考核得分（依据考核设置）—— 计算在 util.js 的 assessScore 里，便于单测 */
function storeAssessScore(c, cfg) {
  return assessScore(cfg || getAssessCfg(), c);
}
/** 需求责任人考核得分（超期 / 被退回重做 扣分） */
function personAssessScore(x, cfg, window) {
  cfg = cfg || getAssessCfg();
  const reopens = {};
  (window || state.demands).forEach(d => {
    if (!d.assign || d.assign.toId !== x.id) return;
    (d.logs || []).forEach(l => { if (l.action === '退回重做') reopens[d.id] = (reopens[d.id] || 0) + 1; });
  });
  const reopenN = Object.keys(reopens).length;
  const deduct = x.overdue * (Number(cfg.demandOverdueDeduct) || 0) + reopenN * (Number(cfg.demandFailDeduct) || 0);
  const total = Math.round(Math.max(0, 100 - deduct) * 10) / 10;
  return { reopenN, deduct, total, pass: total >= (Number(cfg.passLine) || 0) };
}
