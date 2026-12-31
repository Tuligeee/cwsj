'use strict';
/* 钉钉提醒引擎（2026-10-30）
   A 组：任务（新任务 / 临期 / 逾期 / 逾期每日催办 / 门店已提交）
   B 组：提需（提交 / 通过待派发 / 驳回 / 派单 / 完成待确认 / 已确认 / 退回重做 / 临近期望完成日）
   C 组：堆积（超期未处理 / 待评估超 24h / 待确认超 48h）

   安全默认：dry=true（只写预演记录，不真发），enabled=false（定时扫描默认不跑）
   去重：notify_log(event_key, person_id) 唯一
   免打扰：22:00–08:00 不发
   限流：每人每天最多 maxPerDay 条
*/

const path = require('path');
const S = require(path.join(__dirname, 'db.js'));
const db = S.db;
const ding = require('./ding.js');
const hqRoster = require('./hq_roster.js');
const periods = require('./periods.js');
const timeliness = require('./timeliness.js');

/* 2026-11-11 换域名：优先读环境变量 CWSJ_LINK（systemd 里配），默认走新域名 */
const LINK_BASE = (process.env.CWSJ_LINK || 'https://mancado.cn/cwsj/').replace(/\/?$/, '/');
const QUIET_FROM = 22;   // 22:00
const QUIET_TO = 8;      // 08:00
const MAX_PER_DAY = Number(process.env.NOTIFY_MAX_PER_DAY || 10);
const BRAND_PREFIX = '【纯玩世界 · 门店任务管理】';
/* 事务性回执不占每日催办额度：已提交汇总、待审批提醒、审批结果。 */
const UNTHROTTLED = ['A5', 'A9', 'A10', 'A11'];

db.exec(`
CREATE TABLE IF NOT EXISTS notify_log (
  event_key TEXT NOT NULL,
  person_id TEXT NOT NULL,
  scenario TEXT,
  entity_id TEXT,
  title TEXT,
  body TEXT,
  status TEXT,
  created_at TEXT,
  sent_at TEXT,
  reason TEXT,
  PRIMARY KEY (event_key, person_id)
);
CREATE TABLE IF NOT EXISTS notify_cfg (
  k TEXT PRIMARY KEY,
  v TEXT
);
`);

/* 2026-12-22 审计：进程重启后，上次发送中被中断的 sending 行回到 pending，避免永久卡住。 */
try { db.prepare("UPDATE notify_log SET status='pending' WHERE status='sending'").run(); } catch (e) {}

/* ---------- 配置 ---------- */
function cfg() {
  /* 硬闸：测试环境设 NOTIFY_OFF=1，任何情况下都不发钉钉 */
  if (process.env.NOTIFY_OFF === '1') return { enabled: false, dry: true, maxPerDay: 10, whitelist: [] };
  const get = (k, d) => {
    const r = db.prepare('SELECT v FROM notify_cfg WHERE k = ?').get(k);
    return r ? r.v : d;
  };
  const wl = String(get('whitelist', '') || '').split(',').map(s => s.trim()).filter(Boolean);
  return {
    enabled: get('enabled', '1') === '1',
    dry: get('dry', '0') === '1',
    maxPerDay: Number(get('max_per_day', String(MAX_PER_DAY))),
    whitelist: wl,
  };
}
function setCfg(patch) {
  const st = db.prepare('INSERT INTO notify_cfg (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
  Object.keys(patch).forEach(k => st.run(k, String(patch[k])));
}

/* ---------- 日期工具 ---------- */
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const atTime = (date, hhmm) => {
  const [h, m] = String(hhmm || '23:59').split(':').map(Number);
  const x = new Date(date);
  x.setHours(h || 0, m || 0, 0, 0);
  return x;
};
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const startOfWeek = (d) => {
  const x = startOfDay(d);
  const wd = x.getDay() === 0 ? 7 : x.getDay(); // 周一=1
  return addDays(x, -(wd - 1));
};
const fmt = (d) => d ? (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : '—';
const fmtDate = (d) => d ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : '—';

/* 当前周期：返回 {key, due} */
/* ---------- 期间键（必须与前端 occKey 完全一致，2026-11-09 修复） ----------
   前端记录的 periodKey：daily=yyyy-MM-dd / weekly=yyyy-Www / monthly=yyyy-MM / once='once'
   而这里原来一律用 ymd(due) 去查记录，导致周/月/专项任务永远查不到提交记录，
   每天都在发「任务已逾期 / 任务仍未提交」——508 条 A3/A4 里 282 条是误发。 */
function pad2(v) { return String(v).padStart(2, '0'); }
function weekKey(d) {
  const x = startOfDay(d);
  const t = new Date(x.getFullYear(), x.getMonth(), x.getDate());
  t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
  const w1 = new Date(t.getFullYear(), 0, 4);
  const no = 1 + Math.round(((t - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  return t.getFullYear() + '-W' + pad2(no);
}
function monthKey(d) { const x = new Date(d); return x.getFullYear() + '-' + pad2(x.getMonth() + 1); }
function periodKeyOf(task, due) {
  if (task.cycle === 'daily') return ymd(due);
  if (task.cycle === 'weekly') return weekKey(due);
  if (task.cycle === 'monthly') return monthKey(due);
  return 'once';
}

function occurrence(task, now) {
  const t = startOfDay(now);
  if (task.cycle === 'daily') {
    /* 次日截止：凌晨未到截止时刻时，当前这一期还是昨天（提醒也跟着这一期走） */
    if (task.dueNextDay && now.getTime() < atTime(t, task.time).getTime()) {
      return { key: ymd(addDays(t, -1)), due: atTime(t, task.time) };
    }
    return { key: ymd(t), due: atTime(addDays(t, task.dueNextDay ? 1 : 0), task.time) };
  }
  if (task.cycle === 'weekly') {
    const base = addDays(startOfWeek(t), (task.weekday || 7) - 1);
    return { key: ymd(base), due: atTime(base, task.time) };
  }
  if (task.cycle === 'monthly') {
    const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
    const day = Math.min(task.monthDay || 1, last);
    const base = new Date(t.getFullYear(), t.getMonth(), day);
    return { key: ymd(base), due: atTime(base, task.time) };
  }
  const dl = task.deadline ? new Date(task.deadline) : null;
  return { key: dl ? ymd(dl) : ymd(t), due: dl || atTime(t, task.time) };
}

/* ---------- 判定（不合格 / 警告，2026-11-14） ---------- */
/** 未结案的判定（最新一条），没有返回 null */
function openVerdict(rec) {
  const arr = (rec && rec.verdicts) || [];
  for (let i = arr.length - 1; i >= 0; i--) if (!arr[i].resolvedAt) return arr[i];
  return null;
}

/* ---------- 收件人 ---------- */
/* 统一解析钉钉 userid：人员表（新体系）→ ding_map（旧账号绑定）。
   人员账号建号只写 users.ding_userid，不写 ding_map；这里不兜住，门店提醒就会全部被 skip。
   旧 state.hq 不再参与解析，HQ 派生名单的 dingUserId 同样来自 users.ding_userid。 */
function dingOf(userId) {
  const id = String(userId || '');
  if (!id) return null;
  try {
    const u = db.prepare('SELECT ding_userid FROM users WHERE id = ? AND enabled = 1').get(id);
    if (u && u.ding_userid) return String(u.ding_userid);
  } catch (e) { /* 旧库没有 users 列时继续回落 */ }
  const m = db.prepare('SELECT ding_userid FROM ding_map WHERE user_id = ?').get(id);
  if (m && m.ding_userid) return String(m.ding_userid);
  return null;
}

/* ---------- 门店收件人（2026-12-14）----------
   任务现在带「可见身份」lookTiers：门店的提醒只发给看得见这条任务的人。
   优先顺序：店长 → 管理组 → 技术主管 → 技术经理 → 技术员 → 店员；都没绑钉钉时，
   如果勾了店长，退回老门店账号（老店号）的钉钉。 */
const IDENT_ORDER = ['店长', '管理组', '技术主管', '技术经理', '技术员', '店员'];

function identityOfRow(r) {
  const pos = String(r.position || '');
  if (/技术总监|技术经理/.test(pos)) return '技术经理';
  if (/技术主管/.test(pos)) return '技术主管';
  if (r.tier === '店长') return '店长';
  if (r.tier === '管理组') return '管理组';
  if (r.tier === '技术') return '技术员';
  if (r.tier === '店员') return '店员';
  return '';
}

function lookTiersOf(task) {
  const t = Array.isArray(task && task.lookTiers) ? task.lookTiers.filter(Boolean) : [];
  /* 老任务没有 lookTiers = 全部门店身份可见（与 privacy.LEGACY_TIERS 一致）。 */
  return t.length ? t : ['店长', '管理组', '技术主管', '技术经理', '技术员', '店员'];
}

function storeRecipient(task, storeId) {
  const tiers = lookTiersOf(task);
  let rows = [];
  try {
    rows = db.prepare("SELECT id,name,ding_userid,tier,position FROM users "
      + "WHERE type='staff' AND enabled=1 AND (store_id = ? OR depts LIKE ?)")
      .all(storeId, '%"' + storeId + '"%');
  } catch (e) { rows = []; }
  const cands = rows
    .filter((r) => r.ding_userid && tiers.indexOf(identityOfRow(r)) >= 0)
    .sort((a, b) => IDENT_ORDER.indexOf(identityOfRow(a)) - IDENT_ORDER.indexOf(identityOfRow(b)));
  if (cands.length) return { id: cands[0].id, name: cands[0].name, ding: cands[0].ding_userid };
  if (tiers.indexOf('店长') >= 0) {
    const d = dingOf(storeId);
    if (d) return { id: storeId, name: '', ding: d };
  }
  return null;
}
function hqDing(h) {
  if (h.dingUserId) return h.dingUserId;
  return dingOf(h.id);
}
function committee() {
  return hqRoster.listHqUsers({ activeOnly: true }).filter((h) => h.committee)
    .map((h) => ({ id: h.id, name: h.name, ding: hqDing(h) })).filter((x) => x.ding);
}

/* ---------- 限流 / 免打扰 ---------- */
function inQuietHours(now) {
  const h = now.getHours();
  return h >= QUIET_FROM || h < QUIET_TO;
}
function sentToday(personId) {
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const r = db.prepare(
    "SELECT COUNT(*) c FROM notify_log WHERE person_id = ? AND status = 'sent' AND scenario NOT IN ('A5','A9','A10','A11') AND created_at >= ?"
  ).get(personId, d0.toISOString());
  return r.c;
}

/* ---------- 夜间积压放行：单条直发，多条合并汇总 ---------- */
const SCEN_CN = {
  A1: '新任务', A2: '任务临期', A3: '任务已逾期', A4: '任务催办', A5: '门店已提交',
  A6: '任务判定不合格', A7: '任务被警告', A8: '门店已重做提交',
  A9: '逾期理由待审批', A10: '延期申请已通过', A11: '延期申请被驳回',
  B1: '新需求待评估', B2: '需求待派发', B3: '需求被驳回', B4: '派给你的需求',
  B5: '需求待你确认', B6: '门店已确认', B7: '需求被退回', B8: '需求临近完成日',
  C1: '需求超期未处理', C2: '需求待评估超时', C3: '需求待确认超时',
  TEST: '系统测试', VERIFY: '验证消息'
};

function releaseDeferred(now) {
  /* created_at 为 ISO UTC；用本地日期比较。每日上限产生的 deferred 只在次日放行。 */
  const d = now || new Date();
  const dayStartIso = new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
  const rows = db.prepare("SELECT * FROM notify_log WHERE status = 'deferred' ORDER BY created_at").all()
    .filter((r) => !(String(r.reason || '').indexOf('超出每日上限') === 0 && String(r.created_at || '') >= dayStartIso));
  if (!rows.length) return { digests: 0, singles: 0, merged: 0 };
  const byPerson = {};
  rows.forEach(r => { (byPerson[r.person_id] = byPerson[r.person_id] || []).push(r); });
  const upSingle = db.prepare("UPDATE notify_log SET status='pending', reason=NULL WHERE event_key=? AND person_id=?");
  const upMerged = db.prepare("UPDATE notify_log SET status='merged', reason='已并入夜间汇总' WHERE event_key=? AND person_id=?");
  const ins = db.prepare(`INSERT OR REPLACE INTO notify_log
    (event_key, person_id, scenario, entity_id, title, body, status, created_at, sent_at, reason)
    VALUES (?,?,?,?,?,?,?,?,NULL,?)`);
  let digests = 0, singles = 0, mergedCnt = 0;
  const today = new Date().toISOString().slice(0, 10);

  Object.keys(byPerson).forEach(pid => {
    const list = byPerson[pid];
    if (list.length === 1) { upSingle.run(list[0].event_key, pid); singles++; return; }
    /* ≥2 条：按场景归组，生成一条汇总 */
    const groups = {};
    list.forEach(r => { (groups[r.scenario] = groups[r.scenario] || []).push(r); });
    const lines = [];
    Object.keys(groups).forEach(code => {
      const arr = groups[code];
      /* 取正文第一条要点里的对象名（去掉「任务：/需求：」前缀），取不到就不列名字 */
      const names = arr.map(r => {
        const b = String(r.body || '');
        /* 优先取「任务：/需求：」那一行；没有就取第一条要点 */
        const pick = (/(?:^|\n)-\s*(?:任务|需求)[:：]\s*(.+)$/m.exec(b)
                   || /(?:^|\n)-\s*(.+)$/m.exec(b) || [])[1] || '';
        return pick.replace(/^(任务|需求|门店|收件人|当前状态)[:：]\s*/, '').trim();
      }).filter(t => t && t !== (SCEN_CN[code] || code)).slice(0, 3);
      const more = arr.length > names.length ? ' 等' : '';
      const label = SCEN_CN[code] || code;
      lines.push('- ' + label + ' ' + arr.length + ' 条' + (names.length ? ('：' + names.join('、') + more) : ''));
    });
    const body = [
      BRAND_PREFIX + '昨晚有 ' + list.length + ' 条提醒',
      '',
      lines.join('\n'),
      '',
      '[' + '打开平台查看' + '](' + LINK_BASE + ')'
    ].join('\n');
    ins.run('DIGEST|' + pid + '|' + today, pid, 'DIGEST', '-',
      '昨晚有 ' + list.length + ' 条提醒', body, 'pending', new Date().toISOString(), '夜间积压合并');
    list.forEach(r => { upMerged.run(r.event_key, r.person_id); mergedCnt++; });
    digests++;
  });
  return { digests, singles, merged: mergedCnt };
}

/* ---------- A1 起点 与 首次有效到期日 ---------- */
function a1SinceIso(write) {
  const r = db.prepare("SELECT v FROM notify_cfg WHERE k = 'a1_since'").get();
  if (r && r.v) return r.v;
  const nowIso = new Date().toISOString();
  if (write !== false) {
    try {
      db.prepare("INSERT INTO notify_cfg (k, v) VALUES ('a1_since', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(nowIso);
    } catch (e) {}
  }
  return nowIso;
}
function firstDueAfter(task, from) {
  const base = new Date(from || Date.now());
  for (let i = 0; i < 400; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    const occ = occurrence(task, d);
    const startTs = task.startDate ? new Date(task.startDate + 'T00:00:00').getTime() : 0;
    if (occ.due.getTime() >= startTs) return occ.due;
    if (task.cycle === 'once') return occ.due;
  }
  return null;
}

/* ---------- 生成候选 ---------- */
function build(now, opts) {
  const state = S.getState().state;
  /* 首次运行（从未发过新任务通知）时不补发历史任务，避免上线瞬间刷屏 */
  const a1Since = a1SinceIso(!(opts && opts.noWrite === true));
  /* 原实现用「日志里有没有 A1」当闸门；A1 只有发出去才写日志 → 永远为真 → A1 永不发送。
     现改为持久化时间点 a1_since：只对之后新建的任务发新任务通知。 */
  const out = [];
  const push = (o) => out.push(o);
  const link = () => LINK_BASE;
  const taskLink = (id) => LINK_BASE + '#task=' + encodeURIComponent(id);
  const demandLink = (id) => LINK_BASE + '#demand=' + encodeURIComponent(id);
  const records = state.records || [];

  /* ---- A 组：任务 ---- */
  (state.tasks || []).filter(t => t.status === 'active').forEach(task => {
    /* 2026-12-22 审计：每日任务跨期后，上一期逾期也要能发 A3/A4。
       current occurrence 之外，额外枚举「上一自然日期次」；dueNextDay 的上一期
       正好在今天 time 截止，normal daily 的上一期在昨天 time 截止。 */
    const occs = [occurrence(task, now)];
    if (task.cycle === 'daily') {
      const t0 = startOfDay(now);
      const prevDue = atTime(addDays(t0, -1), task.time);
      if (now.getTime() > prevDue.getTime() + 60000) {
        occs.push({ key: ymd(addDays(t0, -1)), due: prevDue });
      }
    }
    occs.forEach((occ, occIdx) => {
      const isPrev = occIdx > 0;
      const beforeMs = (Number(task.remindBeforeMin) || 0) * 60000;
      const remindAt = new Date(occ.due.getTime() - beforeMs);
      const dueText = fmt(occ.due);

      (task.storeIds || []).forEach(storeId => {
      const store = (state.stores || []).find(s => s.id === storeId);
      if (!store) return;
      /* 期间键与前端一致（daily=日期 / weekly=yyyy-Www / monthly=yyyy-MM / once='once'）。
         daily 必须用 occ.key：dueNextDay 的 due 是次日，直接用 due 会多算一天。 */
      const occPk = task.cycle === 'daily' ? occ.key : periodKeyOf(task, occ.due);
      const rec = records.find(r => r.taskId === task.id && r.storeId === storeId && r.periodKey === occPk);
      /* 2026-12-14：收件人跟着任务的「可见身份」走 —— 只提醒看得见这条任务的人 */
      const recipient = storeRecipient(task, storeId);
      if (!recipient) return;
      const staff = recipient.ding;
      /* 本期是否在任务生效区间内（2026-12-22：与前端 taskActiveOn 对齐，
         到期日早于生效日或晚于结束日 23:59 → 本期不适用，不发临期/逾期/催办） */
      const occActive = periods.isOccurrenceActive(task, occ.due, occ.key);
      const pastStop = task.cycle !== 'once' && task.stopDate
        && occ.due.getTime() > periods.dateEndMs(task.stopDate);
      const base = {
        to: { id: recipient.id, name: recipient.name || store.mgr || store.name, ding: staff },
        store: store.name, task: task.title,
      };

      if (!rec) {
        /* A1 新任务下发：只对 24 小时内新建的任务发；引擎首次运行不补发历史任务 */
        const born = task.createdAt ? new Date(task.createdAt) : null;
        const isFresh = born && (now - born) < 24 * 3600000 && born.getTime() >= new Date(a1Since).getTime();
        /* 「开始显示时间」未到 → 暂不发新任务通知，避免收到通知却看不到任务 */
        const notYetShown = (function () {
          if (task.cycle !== 'daily' || !task.showFrom) return false;
          const p = String(task.showFrom).split(':');
          const from = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(p[0]) || 0, Number(p[1]) || 0, 0, 0);
          return now.getTime() < from.getTime();
        })();
        if (!isPrev && isFresh && !notYetShown && !pastStop) {
          const firstDue = occActive ? occ.due : firstDueAfter(task, now);
          push(Object.assign({}, base, {
            key: 'A1|' + task.id + '|' + storeId + '|' + (task.createdAt || task.startDate),
            scenario: 'A1', entityId: task.id,
            title: '新任务已下发',
            body: ['**新任务已下发**', '',
              '- 任务：' + task.title,
              occActive ? ('- 截止时间：' + dueText)
                        : ('- 截止时间：' + fmt(firstDue) + '（首次，' + (task.startDate || '') + ' 起执行）'),
              '- 部门：' + (task.dept || '—'), '',
              '[立即查看并提交](' + taskLink(task.id) + ')'].join('\n'),
          }));
        }
        /* A2 临期 */
        if (occActive && now >= remindAt && now < occ.due) {
          const mins = Math.round((occ.due - now) / 60000);
          const left = mins >= 60 ? Math.round(mins / 60) + ' 小时' : mins + ' 分钟';
          push(Object.assign({}, base, {
            key: 'A2|' + task.id + '|' + storeId + '|' + occ.key,
            scenario: 'A2', entityId: task.id,
            title: '任务即将到期',
            body: ['**任务即将到期（还剩 ' + left + '）**', '',
              '- 任务：' + task.title,
              '- 截止时间：' + dueText,
              '- 当前状态：未提交', '',
              '[现在去提交](' + taskLink(task.id) + ')'].join('\n'),
          }));
        }
        /* A3 逾期 */
        if (occActive && now > new Date(occ.due.getTime() + 60000)) {
          push(Object.assign({}, base, {
            key: 'A3|' + task.id + '|' + storeId + '|' + occ.key,
            scenario: 'A3', entityId: task.id,
            title: '任务已逾期',
            body: ['**任务已逾期**', '',
              '- 任务：' + task.title,
              '- 截止时间：' + dueText,
              '- 当前状态：逾期未提交', '',
              '[立即补交](' + taskLink(task.id) + ')'].join('\n'),
          }));
          /* A4 逾期后每日催办：一般从逾期次日开始，避免与 A3 首次逾期同一天重复；
             dueNextDay 的上一期今天 06:00 才截止，允许当天 09:00 补一条催办（否则永远没有 A4）。 */
          if (task.remindOverdue !== false) {
            const nine = atTime(startOfDay(now), '09:00');
            if (now >= nine && (ymd(now) > ymd(occ.due)
              || (isPrev && task.cycle === 'daily' && task.dueNextDay))) {
              const days = Math.max(1, Math.round((startOfDay(now) - startOfDay(occ.due)) / 86400000));
              push(Object.assign({}, base, {
                key: 'A4|' + task.id + '|' + storeId + '|' + occ.key + '|' + ymd(now),
                scenario: 'A4', entityId: task.id,
                title: '任务仍未提交',
                body: ['**任务仍未提交（第 ' + days + ' 天）**', '',
                  '- 任务：' + task.title,
                  '- 截止时间：' + dueText,
                  '- 当前状态：逾期未提交', '',
                  '[去提交](' + taskLink(task.id) + ')'].join('\n'),
              }));
            }
          }
        }
      } else {
        /* ---- 已提交：A5 / A6 不合格 / A7 警告 / A8 重做已交 ---- */
        const latestExcuse = timeliness.currentExcuse(rec);
        const handledByExcuse = !!(latestExcuse && ['pending', 'approved', 'rejected'].indexOf(latestExcuse.status) >= 0);
        if (rec.doneAt && task.creatorId && !handledByExcuse && (now - new Date(rec.doneAt)) < 24 * 3600000) {
          /* A5 门店已提交 → 通知任务创建人 */
          const creator = hqRoster.findStaffUser(task.creatorId);
          const cd = creator ? hqDing(creator) : dingOf(task.creatorId);
          if (cd) {
            push({
              key: 'A5|' + task.id + '|' + storeId + '|' + occ.key,   /* 当天只通知一次，改提交不再重发 */
              scenario: 'A5', entityId: task.id,
              to: { id: task.creatorId, name: creator ? creator.name : '创建人', ding: cd },
              title: '门店已提交任务',
              a5Store: store.name,
              a5By: rec.by || store.mgr || '—',
              a5At: fmt(new Date(rec.doneAt)),
              a5Day: ymd(new Date(rec.doneAt)),
              body: ['**门店已提交任务**', '',
                '- 任务：' + task.title,
                '- 门店：' + store.name,
                '- 提交人：' + (rec.by || store.mgr || '—'),
                '- 时间：' + fmt(new Date(rec.doneAt)), '',
                '[查看进度明细](' + taskLink(task.id) + ')'].join('\n'),
            });
          }
        }
        /* A6 / A7 判定结果 → 通知门店（去重键必须带判定时间戳：
           否则上线那一刻会把所有历史判定当成新事件补发一遍） */
        const v = openVerdict(rec);
        /* 只对 30 天内的判定发通知：notify_log 90 天会清理，没有时间窗的话
           一条长期没整改的判定会在清理后被当成新事件再发一次 */
        if (v && (now - new Date(v.at)) < 30 * 86400000) {
          const warn = v.kind === 'warn';
          const redoTxt = v.needRedo && v.redoDue ? fmt(new Date(v.redoDue)) : '';
          push(Object.assign({}, base, {
            key: (warn ? 'A7|' : 'A6|') + task.id + '|' + storeId + '|' + v.at,
            scenario: warn ? 'A7' : 'A6', entityId: task.id,
            title: warn ? '任务被标记「警告」' : '任务被判定「不合格」',
            body: (warn
              ? ['**任务被标记「警告」**', '',
                '- 任务：' + task.title,
                '- 认定：发布人核对后认为本期没有实际执行',
                '- 处理：' + (v.needRedo && redoTxt ? ('请在 ' + redoTxt + ' 前重新提交') : '仅记录一次警告，本次不要求重做'), '',
                '[去查看](' + taskLink(task.id) + ')']
              : ['**任务被判定「不合格」**', '',
                '- 任务：' + task.title,
                '- 原因：' + (v.reason || '—'),
                '- 处理：' + (v.needRedo && redoTxt ? ('请在 ' + redoTxt + ' 前重做并重新提交') : '本次不要求重做，仅记录'), '',
                '[去重做并提交](' + taskLink(task.id) + ')']).join('\n'),
          }));
        }
        /* A8 我要求重做的那一期，门店已经重交了 → 通知发布人复查 */
        const lastResolved = (rec.verdicts || []).filter(x => x.resolvedAt).pop();
        if (lastResolved && rec.doneAt
          && new Date(rec.doneAt).getTime() > new Date(lastResolved.at).getTime()
          && (now - new Date(rec.doneAt)) < 24 * 3600000) {
          const creator2 = hqRoster.findStaffUser(task.creatorId);
          const cd2 = creator2 ? hqDing(creator2) : dingOf(task.creatorId);
          if (cd2) {
            push({
              key: 'A8|' + task.id + '|' + storeId + '|' + rec.doneAt,
              scenario: 'A8', entityId: task.id,
              to: { id: task.creatorId, name: creator2 ? creator2.name : '创建人', ding: cd2 },
              title: '门店已按判定重新提交',
              body: ['**门店已按判定重新提交**', '',
                '- 任务：' + task.title,
                '- 门店：' + store.name,
                '- 原判定：' + (lastResolved.kind === 'warn' ? '警告' : '不合格') + '（' + fmt(new Date(lastResolved.at)) + '）',
                '- 重交时间：' + fmt(new Date(rec.doneAt)), '',
                '[去复查](' + taskLink(task.id) + ')'].join('\n'),
            });
          }
        }
      }
    });
    });
  });

  /* ---- A9–A11：逾期理由审批闭环 ------------------------------------------
     A9  门店填了理由 → 只提醒任务发布人（不是管委会，也不是其他总部）
     A10 发布人通过     → 回执给门店：按正常提交计
     A11 发布人驳回     → 回执给门店：仍按逾期提交计
     审批候选项按申请 id 去重，与汇总用的 A5 分开；理由原文不进钉钉正文。 */
  const tasksById = new Map((state.tasks || []).map((t) => [t.id, t]));
  (state.records || []).forEach((rec) => {
    const ex = timeliness.currentExcuse(rec);
    if (!ex || !rec.taskId || !rec.storeId) return;
    const task = tasksById.get(rec.taskId);
    if (!task) return;
    const store = (state.stores || []).find((s) => s.id === rec.storeId);
    const storeName = store ? store.name : rec.byStore || rec.storeId;
    const baseKey = task.id + '|' + rec.storeId + '|' + (rec.periodKey || '') + '|' + ex.id;
    if (ex.status === 'pending' && task.creatorId) {
      const creator = hqRoster.findStaffUser(task.creatorId);
      const cd = (creator ? hqDing(creator) : dingOf(task.creatorId)) || '';
      const dueD = rec.due ? new Date(rec.due) : null;
      const submitD = ex.submittedAt ? new Date(ex.submittedAt) : new Date(rec.doneAt);
      push({
        key: 'A9|' + baseKey,
        scenario: 'A9', entityId: task.id,
        to: { id: task.creatorId, name: (creator && creator.name) || task.creatorName || '发布人', ding: cd },
        title: '有逾期提交的理由待你审批',
        hash: '#excuses=' + encodeURIComponent(ex.id),
        body: ['**有逾期提交的理由待你审批**', '',
          '- 任务：' + task.title,
          '- 门店：' + storeName,
          '- 截止时间：' + (dueD && !isNaN(dueD.getTime()) ? fmt(dueD) : '—'),
          '- 提交时间：' + fmt(submitD),
          '- 当前状态：待审批（仍按逾期计）',
          '- 审批结果：通过＝按正常提交；驳回＝逾期提交', '',
          '[查看理由并审批](' + LINK_BASE + '#excuses=' + encodeURIComponent(ex.id) + ')'].join('\n'),
      });
      return;
    }
    if ((ex.status === 'approved' || ex.status === 'rejected') && ex.decidedAt
      && (now - new Date(ex.decidedAt)) < 24 * 3600000) {
      let recipient = storeRecipient(task, rec.storeId);
      if (!recipient && rec.byPersonId) {
        const person = hqRoster.findStaffUser(rec.byPersonId);
        if (person && person.enabled) recipient = { id: person.id, name: person.name, ding: hqDing(person) || '' };
      }
      if (!recipient) return;
      const ok = ex.status === 'approved';
      push({
        key: (ok ? 'A10|' : 'A11|') + baseKey,
        scenario: ok ? 'A10' : 'A11', entityId: task.id,
        to: recipient,
        title: ok ? '延期申请已通过' : '延期申请被驳回',
        body: [ok ? '**延期申请已通过**' : '**延期申请被驳回**', '',
          '- 任务：' + task.title,
          '- 门店：' + storeName,
          '- 审批人：' + (ex.decidedByName || task.creatorName || '发布人'),
          '- 审批时间：' + fmt(new Date(ex.decidedAt)),
          ok ? '- 处理结果：本次按正常提交计，不计逾期'
             : '- 处理结果：本次按逾期提交计，仍算完成但计入逾期',
          '', '[查看任务](' + taskLink(task.id) + ')'].join('\n'),
      });
    }
  });

  /* ---- B / C 组：提需 ---- */
  const hqs = committee();
  (state.demands || []).filter(d => !d.deletedAt).forEach(d => {
    const store = (state.stores || []).find(s => s.id === d.storeId);
    const storeDing = dingOf(d.storeId);
    const toStore = storeDing ? [{ id: d.storeId, name: store ? (store.mgr || store.name) : d.storeName, ding: storeDing }] : [];
    const toAssignee = d.assign && d.assign.toId ? (() => {
      const h = hqRoster.findStaffUser(d.assign.toId);
      const dg = h ? hqDing(h) : dingOf(d.assign.toId);
      return dg ? [{ id: d.assign.toId, name: d.assign.toName || (h && h.name) || '责任人', ding: dg }] : [];
    })() : [];
    const label = (d.code || d.id) + ' ' + (d.title || '');
    const cAt = d.createdAt ? fmt(new Date(d.createdAt)) : '—';

    if (d.status === 'pending') {
      /* B1 新需求待评估 */
      hqs.forEach(h => push({
        key: 'B1|' + d.id + '|' + cAt, scenario: 'B1', entityId: d.id,
        to: h, title: '有新的门店需求待评估',
        body: ['**有新的门店需求待评估**', '',
          '- 需求：' + label,
          '- 门店：' + (d.storeName || '—'),
          '- 提交时间：' + cAt, '',
          '[去评估](' + demandLink(d.id) + ')'].join('\n'),
      }));
      /* C2 待评估超 24 小时 */
      const hrs = Math.floor((now - new Date(d.createdAt)) / 3600000);
      if (hrs >= 24) {
        hqs.forEach(h => push({
          key: 'C2|' + d.id + '|' + ymd(now), scenario: 'C2', entityId: d.id,
          to: h, title: '有需求超 24 小时未评估',
          body: ['**有需求超 24 小时未评估**', '',
            '- 需求：' + label,
            '- 门店：' + (d.storeName || '—'),
            '- 已等待：' + hrs + ' 小时', '',
            '[去评估](' + demandLink(d.id) + ')'].join('\n'),
        }));
      }
    }

    if (d.status === 'approved' && d.review) {
      /* B2 已通过 · 待派发 */
      hqs.forEach(h => push({
        key: 'B2|' + d.id + '|' + (d.review.at || ''), scenario: 'B2', entityId: d.id,
        to: h, title: '需求已通过，待派发',
        body: ['**需求已通过，待派发**', '',
          '- 需求：' + label,
          '- 门店：' + (d.storeName || '—'), '',
          '[去派发](' + demandLink(d.id) + ')'].join('\n'),
      }));
    }

    if (d.status === 'rejected' && d.review) {
      /* B3 被驳回 → 门店 */
      toStore.forEach(s => push({
        key: 'B3|' + d.id + '|' + (d.review.at || ''), scenario: 'B3', entityId: d.id,
        to: s, title: '你的需求被驳回',
        body: ['**你的需求被驳回**', '',
          '- 需求：' + label,
          '- 驳回原因：' + (d.review.comment || '—'), '',
          '[查看并修改后重新提交](' + demandLink(d.id) + ')'].join('\n'),
      }));
    }

    if (d.status === 'assigned' && d.assign) {
      /* B4 派单给你 */
      toAssignee.forEach(s => push({
        key: 'B4|' + d.id + '|' + (d.assign.at || ''), scenario: 'B4', entityId: d.id,
        to: s, title: '有新的需求派给你',
        body: ['**有新的需求派给你**', '',
          '- 需求：' + label,
          '- 来源门店：' + (d.storeName || '—'),
          '- 期望完成：' + (d.assign.expectDate || '未定'),
          d.assign.note ? '- 说明：' + d.assign.note : '', '',
          '[去处理](' + demandLink(d.id) + ')'].join('\n').replace(/\n\n\n/g, '\n\n'),
      }));
      /* B8 临近期望完成日（提前 1 天 09:00） */
      if (d.assign.expectDate) {
        const exp = new Date(d.assign.expectDate + 'T23:59:00');
        const remind = atTime(addDays(startOfDay(exp), -1), '09:00');
        if (now >= remind && now < exp) {
          toAssignee.forEach(s => push({
            key: 'B8|' + d.id + '|' + d.assign.expectDate, scenario: 'B8', entityId: d.id,
            to: s, title: '需求临近期望完成日',
            body: ['**需求临近期望完成日**', '',
              '- 需求：' + label,
              '- 期望完成：' + fmtDate(exp) + '（还剩 1 天）', '',
              '[去处理](' + demandLink(d.id) + ')'].join('\n'),
          }));
        }
        /* C1 超期未处理 */
        if (now > exp) {
          const over = Math.max(1, Math.round((startOfDay(now) - startOfDay(exp)) / 86400000));
          const list = toAssignee.concat(hqs.map(h => ({ id: h.id, name: h.name, ding: h.ding })));
          list.forEach(s => push({
            key: 'C1|' + d.id + '|' + ymd(now), scenario: 'C1', entityId: d.id,
            to: s, title: '需求已超期未处理',
            body: ['**需求已超期未处理**', '',
              '- 需求：' + label,
              '- 期望完成：' + fmtDate(exp) + '（已超 ' + over + ' 天）',
              '- 责任人：' + (d.assign.toName || '—'), '',
              '[去跟进](' + demandLink(d.id) + ')'].join('\n'),
          }));
        }
      }
    }

    if (d.status === 'completed' && d.complete) {
      /* B5 已完成 · 待门店确认 */
      toStore.concat(hqs.map(h => ({ id: h.id, name: h.name, ding: h.ding }))).forEach(s => push({
        key: 'B5|' + d.id + '|' + (d.complete.at || ''), scenario: 'B5', entityId: d.id,
        to: s, title: '需求已处理完成，待确认',
        body: ['**需求已处理完成，待确认**', '',
          '- 需求：' + label,
          '- 处理人：' + (d.complete.byName || '—'),
          '- 处理说明：' + (d.complete.text || '—'), '',
          '[去确认](' + demandLink(d.id) + ')'].join('\n'),
      }));
      /* C3 待确认超 48 小时 */
      const hrs = Math.floor((now - new Date(d.complete.at)) / 3600000);
      if (hrs >= 48) {
        toStore.forEach(s => push({
          key: 'C3|' + d.id + '|' + ymd(now), scenario: 'C3', entityId: d.id,
          to: s, title: '需求完成超 48 小时未确认',
          body: ['**需求完成超 48 小时未确认**', '',
            '- 需求：' + label,
            '- 已完成：' + hrs + ' 小时，仍未确认', '',
            '[去确认](' + demandLink(d.id) + ')'].join('\n'),
        }));
      }
    }

    if (d.status === 'confirmed' && d.confirm) {
      /* B6 门店已确认 → 责任人 */
      toAssignee.forEach(s => push({
        key: 'B6|' + d.id + '|' + (d.confirm.at || ''), scenario: 'B6', entityId: d.id,
        to: s, title: '门店已确认完成',
        body: ['**门店已确认完成**', '',
          '- 需求：' + label,
          '- 评分：' + (d.confirm.rating || 0) + ' 星',
          d.confirm.comment ? '- 评价：' + d.confirm.comment : ''].join('\n').replace(/\n\n\n/g, '\n\n'),
      }));
    }

    /* B7 退回重做：看最后一条日志 */
    const logs = d.logs || [];
    const last = logs[logs.length - 1];
    if (last && last.action === '退回重做' && d.status === 'assigned') {
      toAssignee.forEach(s => push({
        key: 'B7|' + d.id + '|' + last.at, scenario: 'B7', entityId: d.id,
        to: s, title: '需求被退回重做',
        body: ['**需求被退回重做**', '',
          '- 需求：' + label,
          '- 退回原因：' + (last.note || '—'), '',
          '[重新处理](' + demandLink(d.id) + ')'].join('\n'),
      }));
    }
  });

  /* A5 汇总：同一任务/发布人/自然日合并为一条，避免 20 家门店提交把每日上限打满。
     明细（门店、提交人、时间）保留在汇总正文里；单条时沿用原内容。 */
  {
    const rest = [];
    const groups = new Map();
    out.forEach((c) => {
      if (c.scenario !== 'A5') { rest.push(c); return; }
      const day = c.a5Day || ymd(now);
      const gk = c.to.id + '|' + c.entityId + '|' + day;
      if (!groups.has(gk)) groups.set(gk, { day, list: [] });
      groups.get(gk).list.push(c);
    });
    const merged = [];
    groups.forEach((g) => {
      const arr = g.list.slice().sort((a, b) => String(a.a5At).localeCompare(String(b.a5At)));
      const first = arr[0];
      let item;
      if (arr.length === 1) {
        item = Object.assign({}, first, { key: 'A5|' + first.entityId + '|' + first.to.id + '|' + g.day });
      } else {
        const lines = ['**门店已提交任务（' + arr.length + ' 家）**', '', '- 任务：' + first.task];
        arr.forEach((x) => lines.push('- ' + (x.a5Store || x.store || '门店') + '：' + (x.a5By || '—') + ' · ' + (x.a5At || '')));
        lines.push('', '[查看进度明细](' + taskLink(first.entityId) + ')');
        item = Object.assign({}, first, {
          key: 'A5|' + first.entityId + '|' + first.to.id + '|' + g.day,
          title: '门店已提交任务（' + arr.length + ' 家）',
          body: lines.join('\n'),
        });
      }
      merged.push(item);
    });
    out.length = 0;
    rest.forEach((c) => out.push(c));
    merged.forEach((c) => out.push(c));
  }

  /* 统一格式：【品牌】+ 一句话标题（同一行）→ 空行 → 分点 → 链接
     用户 2026-10-30 定的开头样式 */
  out.forEach(item => {
    if (!item.body) return;
    const lines = item.body.split('\n');
    const i = lines.findIndex(l => l.trim());
    if (i < 0) return;
    const first = lines[i].replace(/\*\*/g, '').trim();
    lines.splice(i, 1);
    while (lines.length && !lines[0].trim()) lines.shift();
    item.body = BRAND_PREFIX + first + '\n\n' + lines.join('\n').trim();
  });
  return out;
}

/* ---------- 落库 / 发送 ---------- */
function scan(opts) {
  const o = opts || {};
  const c = cfg();
  const dry = o.dry !== undefined ? o.dry : c.dry;
  const now = o.now || new Date();
  const quiet = inQuietHours(now);
  /* 静音时段结束（08:00 之后）→ 放行积压：
     同一人 1 条：原样补发；≥2 条：合成一条「昨晚有 N 条提醒」汇总（用户 2026-11-01 定） */
  let digestInfo = null;
  if (!quiet) {
    try { digestInfo = releaseDeferred(now); } catch (e) { console.error('releaseDeferred', e.message); }
  }
  const cands = build(now);
  const ins = db.prepare(`INSERT OR IGNORE INTO notify_log
    (event_key, person_id, scenario, entity_id, title, body, status, created_at, sent_at, reason)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const newRows = [];
  const tx = db.transaction(() => {
    cands.forEach(n => {
      /* 站内消息需要一个可跳转的深链接：任务类带 fill=1（门店点击直接填写） */
      if (!n.hash) {
        n.hash = n.scenario && n.scenario[0] === 'A'
          ? '#task=' + encodeURIComponent(n.entityId) + (['A1', 'A2', 'A3', 'A4'].indexOf(n.scenario) >= 0 ? '&fill=1' : '')
          : '#demand=' + encodeURIComponent(n.entityId);
      }
      let status = dry ? 'dry' : 'pending';
      let reason = dry ? '预演模式，未发送' : '';
      if (quiet) { status = dry ? 'dry' : 'deferred'; reason = '免打扰时段（22:00–08:00）'; }
      /* A5 汇总与 A9–A11 审批回执属事务提醒，不占催办额度；其他场景超限时顺延而不是永久丢弃。 */
      else if (!dry && UNTHROTTLED.indexOf(n.scenario) < 0 && sentToday(n.to.id) >= c.maxPerDay) {
        status = 'deferred'; reason = '超出每日上限 ' + c.maxPerDay + ' 条（顺延）';
      }
      const info = ins.run(n.key, n.to.id, n.scenario, n.entityId, n.title, n.body,
        status, now.toISOString(), dry ? null : now.toISOString(), reason);
      if (info.changes) newRows.push(Object.assign({}, n, { status, reason }));
    });
  });
  tx();
  /* 记录保留 90 天，超期自动清理（用户 2026-10-31 定）。
     B1–B7 的稳定键没有时间窗：保留它们，避免 90 天后把长期未处理的需求当新事件重发。 */
  try {
    db.prepare("DELETE FROM notify_log WHERE scenario NOT IN ('B1','B2','B3','B4','B5','B6','B7') AND coalesce(sent_at, created_at) < datetime('now','-90 days')").run();
  } catch (e) {}
  /* 站内收件箱：与钉钉共用同一批候选，但独立存储（不受 dry 影响） */
  try { require('./inbox').ingest(newRows); } catch (e) { console.error('inbox.ingest', e.message); }
  return { total: cands.length, queued: newRows.length, dry, quiet, rows: newRows };
}

/* 真正发送（供后续切换实发时调用） */
async function flush() {
  if (process.env.NOTIFY_OFF === '1') return { ok: false, msg: '该环境禁止发送钉钉' };
  const c = cfg();
  if (c.dry) return { ok: false, msg: '当前是预演模式' };
  /* 只发 pending；deferred 是静音时段积压的，由 scan 在 08:00 后转回 pending。
     原子 claim：同一批 pending 只让一个 flush 拿到，防止定时器与手动 flush 并发重复发。
     注意：必须在测试模式/forceTo 校验通过后再 claim，否则校验失败会把行留在 sending。 */
  let sent = 0, failed = 0, delayed = 0;
  const wl = c.whitelist || [];
  /* 测试环境专用：所有外发强制转给指定人（NOTIFY_FORCE_TO），
     不管收件人本来是谁，绝不触达真实门店 */
  /* 测试环境强制转发：环境变量优先，没有就读数据库配置（这样命令行脚本也逃不掉）；
     处于测试模式又找不到转发目标时，直接拒发，绝不落到真实店长 */
  const cfgGet = (k) => { const r = db.prepare('SELECT v FROM notify_cfg WHERE k = ?').get(k); return r ? String(r.v || '').trim() : ''; };
  const forceTo = (process.env.NOTIFY_FORCE_TO || '').trim() || cfgGet('force_to');
  const testMode = process.env.NOTIFY_TEST_MODE === '1' || cfgGet('test_mode') === '1';
  if (testMode && !forceTo) {
    return { ok: false, sent: 0, failed: 0, msg: '测试环境未配置转发目标，已拒绝发送（防止误发门店）' };
  }
  /* 2026-12-21 批次1 P1#3：forceTo 必须先解析成功；解析不到时整批拒绝，
     不能再回落到真实收件人。 */
  const forceDingId = forceTo ? dingOf(forceTo) : null;
  if (forceTo && !forceDingId) {
    return { ok: false, sent: 0, failed: 0, msg: '测试转发目标无法解析为钉钉账号，已拒绝发送' };
  }
  const claim = db.transaction(() => {
    const cand = db.prepare("SELECT * FROM notify_log WHERE status = 'pending' ORDER BY created_at LIMIT 50").all();
    const upd = db.prepare("UPDATE notify_log SET status='sending' WHERE event_key=? AND person_id=? AND status='pending'");
    return cand.filter((r) => upd.run(r.event_key, r.person_id).changes > 0);
  });
  const rows = claim();
  for (const r of rows) {
    /* 发送前再校验一次每日上限（并发/入队后情况会变）；A5 汇总与审批回执不占催办额度。 */
    if (UNTHROTTLED.indexOf(r.scenario) < 0 && sentToday(r.person_id) >= c.maxPerDay) {
      db.prepare("UPDATE notify_log SET status='deferred', reason=? WHERE event_key=? AND person_id=?")
        .run('超出每日上限 ' + c.maxPerDay + ' 条（顺延）', r.event_key, r.person_id);
      delayed++;
      continue;
    }
    /* 测试白名单：名单外的人不发钉钉（站内消息照常） */
    if (wl.length && wl.indexOf(r.person_id) < 0) {
      db.prepare("UPDATE notify_log SET status='skipped', reason='测试白名单外' WHERE event_key=? AND person_id=?").run(r.event_key, r.person_id);
      failed++;
      continue;
    }
    /* 显式 noNotify 的人才不推钉钉（2026-11-25 用户定：Andy 不提醒、Caly 要提醒）。
       「职务 Boss」只负责通讯录隐藏，不再顺带关提醒。站内消息照常。
       2026-12-21 Plan02：开关适用于所有人员，直接查 users.profile.noNotify。 */
    if (hqRoster.isNoNotify(r.person_id)) {
      db.prepare("UPDATE notify_log SET status='skipped', reason='不接收提醒' WHERE event_key=? AND person_id=?").run(r.event_key, r.person_id);
      failed++; continue;
    }
    const dingId = dingOf(r.person_id);
    if (!dingId) {
      db.prepare("UPDATE notify_log SET status='skipped', reason='没有钉钉账号' WHERE event_key=? AND person_id=?").run(r.event_key, r.person_id);
      failed++; continue;
    }
    let res;
    let realDingId = dingId;
    if (forceTo) {
      realDingId = forceDingId;   /* 已在上方校验，绝不回落真实收件人 */
    }
    try {
      res = await ding.sendMarkdown(realDingId, r.title, r.body);
      if (forceTo && realDingId !== dingId) { try { db.prepare("UPDATE notify_log SET reason='测试转发→' || ? WHERE event_key=? AND person_id=?").run(forceTo, r.event_key, r.person_id); } catch (e) {} }
    }
    catch (e) { res = { ok: false, reason: e.message }; }
    if (res.ok) {
      db.prepare("UPDATE notify_log SET status='sent', sent_at=? WHERE event_key=? AND person_id=?").run(new Date().toISOString(), r.event_key, r.person_id);
      sent++;
    } else {
      /* 发送失败退回 pending，下轮可重试（不要卡在 sending）。 */
      db.prepare("UPDATE notify_log SET status='pending', reason=? WHERE event_key=? AND person_id=?").run(String(res.reason || '').slice(0, 200), r.event_key, r.person_id);
      failed++;
    }
    await new Promise(r2 => setTimeout(r2, 120));
  }
  return { ok: true, sent, failed, delayed };
}

function list(limit) {
  return db.prepare('SELECT scenario, person_id, entity_id, title, status, created_at, reason FROM notify_log ORDER BY created_at DESC LIMIT ?').all(limit || 50);
}
function clearDry() {
  const r = db.prepare("DELETE FROM notify_log WHERE status = 'dry'").run();
  return r.changes;
}
function stats() {
  const one = (s) => db.prepare('SELECT COUNT(*) c FROM notify_log WHERE status = ?').get(s).c;
  return { dry: one('dry'), pending: one('pending'), sending: one('sending'), sent: one('sent'), skipped: one('skipped'), deferred: one('deferred'), merged: one('merged') };
}

module.exports = { scan, flush, list, clearDry, stats, cfg, setCfg, build, storeRecipient, lookTiersOf };
