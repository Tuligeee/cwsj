'use strict';
/* =========================================================
   position.js — 职位档位（2026-12-10）
   来源：钉钉「企业角色」，不是成员资料里的「职务」自由文本。

   两套名字别混：
     · 钉钉角色 role_list（结构化，可分组、一人多个）→ 本模块判档
     · 职务 title（自由文本，一人一个）→ 只做显示

   档位只有五档 + 一个「不入」：
     店长 / 管理组 / 技术 / 店员 / 总部 / 不入
   老板、管委会是身份标签，不是档位（见 FLAGS）。
   ========================================================= */

const TIER = Object.freeze({
  BOSS: '店长',
  MGMT: '管理组',
  TECH: '技术',
  STAFF: '店员',
  HQ: '总部',
  NONE: '不入',
});

/* 同一个人有多个角色时取最高的那一档 */
const RANK = Object.freeze({ 店长: 5, 管理组: 4, 技术: 3, 店员: 2, 总部: 1, 不入: 0 });

/* 钉钉角色名 → 档位。null = 身份标记（不是职务），不参与判定。
   表外的角色走 fallback 关键字，再判不出就记到 unmatched 里，不静默归档。 */
const ROLE_TIER = Object.freeze({
  /* 门店 · 店长 */
  '店总/店长': TIER.BOSS,
  /* 门店 · 管理组 */
  '店助': TIER.MGMT,
  '储备店长': TIER.MGMT,
  '店面储备干部': TIER.MGMT,
  '门店财务专员': TIER.MGMT,
  /* 门店 · 技术 */
  '技术员': TIER.TECH,
  '门店技术主管': TIER.TECH,
  '区域技术经理': TIER.TECH,
  /* 门店 · 店员 */
  '游乐教练': TIER.STAFF,
  '后台': TIER.STAFF,
  '余干店后台': TIER.STAFF,
  '浏阳店后台': TIER.STAFF,
  '萍乡店后台': TIER.STAFF,
  '天府店后台': TIER.STAFF,
  /* 总部 */
  '董事长': TIER.HQ,
  '管理层': TIER.HQ,
  '运营总监': TIER.HQ,
  '运营副总监': TIER.HQ,
  '运营专员': TIER.HQ,
  '采购主管': TIER.HQ,
  '营销经理': TIER.HQ,
  '质检经理': TIER.HQ,
  '质检运营': TIER.HQ,
  '调研分析师': TIER.HQ,
  '数据运维专员': TIER.HQ,
  '会计': TIER.HQ,
  '出纳': TIER.HQ,
  '财务经理': TIER.HQ,
  '人事经理': TIER.HQ,
  '人事专员': TIER.HQ,
  '技术经理': TIER.HQ,
  /* 项目部 → 不入系统 */
  '项目负责人': TIER.NONE,
  '组员': TIER.NONE,
  '编剧': TIER.NONE,
  '导演': TIER.NONE,
  '组长/导演': TIER.NONE,
  '主编': TIER.NONE,
  'ai运营': TIER.NONE,
  'ai运营总监': TIER.NONE,
  /* 钉钉自动维护的身份标记，不是职务 */
  '主管': null,
  '主管理员': null,
  '子管理员': null,
  '负责人': null,
});

/* 表外角色的兜底：先按关键字，判不出返回 undefined（调用方要记 unmatched）
   注意别太贪：「店总助理」不该被判成店长，所以店长只认整词结尾。 */
const FALLBACK = [
  [/储备/, TIER.MGMT],
  [/(^店长$|店总$|店长\/|店总\/)/, TIER.BOSS],
  [/技术|技师/, TIER.TECH],
  [/教练|后台|兼职|保洁|店员|前台|库管|主播/, TIER.STAFF],
  [/总监|经理|专员|主管|会计|出纳|分析师|管理层/, TIER.HQ],
];

/* 老板 / 管委会：身份标签，跟档位正交；目前按钉钉姓名认，后面挪到管理员后台 */
const BOSS_NAMES = Object.freeze(['Andy', 'Caly']);
const COMMITTEE_NAMES = Object.freeze(['李铭', '孙建峰', 'Andy', 'Caly']);

/* 设备账号：不是人，不建号 */
const DEVICE_PATTERNS = [/工作手机/, /工作机/, /备用机/, /工作号/, /打卡使用/];

function isDeviceAccount(name, title) {
  const s = String(name || '') + ' ' + String(title || '');
  if (DEVICE_PATTERNS.some((re) => re.test(s))) return true;
  return /^\d{3}\*+\d{4}$/.test(String(name || '').trim());
}

/** 单个角色 → 档位。null=不是职务；undefined=表外且兜底判不出 */
function roleTier(name) {
  const k = String(name || '').trim();
  if (!k) return undefined;
  if (Object.prototype.hasOwnProperty.call(ROLE_TIER, k)) return ROLE_TIER[k];
  const hit = FALLBACK.find(([re]) => re.test(k));
  return hit ? hit[1] : undefined;
}

/**
 * 多个角色 → 档位。
 * 门店四档取最高的一个；一个门店档都没有时才看总部；全判不出返回「不入」。
 * @returns {{ tier: string, matched: string[], unmatched: string[], marks: string[] }}
 */
function tierOfRoles(roles) {
  const list = Array.isArray(roles) ? roles.map((x) => String(x || '').trim()).filter(Boolean) : [];
  const matched = [];
  const unmatched = [];
  const marks = [];
  let best = null;
  let bestRank = -1;
  let hq = false;
  let none = false;

  for (const name of list) {
    const t = roleTier(name);
    if (t === null) { marks.push(name); continue; }
    if (t === undefined) { unmatched.push(name); continue; }
    matched.push(name);
    if (t === TIER.HQ) hq = true;
    if (t === TIER.NONE) none = true;
    const r = RANK[t];
    if (r !== undefined && r > bestRank && t !== TIER.HQ && t !== TIER.NONE) {
      best = t;
      bestRank = r;
    }
  }

  /* 有门店档用门店档；只有总部角色算总部；只剩项目角色算不入；什么都没有也先按店员兜底 */
  let tier;
  if (best) tier = best;
  else if (hq) tier = TIER.HQ;
  else if (none) tier = TIER.NONE;
  else tier = TIER.STAFF;

  return { tier, matched, unmatched, marks };
}

/**
 * 具体职位名（给人看的）：档位之下再细分到「运营总监 / 采购主管 / 店助 / 技术主管」这一层。
 * 规则：优先取和档位一致的那个钉钉角色名；店长统一叫「店长」；没有角色才退回职务。
 */
function positionOf(roles, title) {
  const list = (Array.isArray(roles) ? roles : []).map((x) => String(x || '').trim()).filter(Boolean);
  if (!list.length) return String(title || '').trim();
  const t = tierOfRoles(list).tier;
  if (t === TIER.BOSS) return '店长';
  const same = list.filter((r) => roleTier(r) === t);
  if (same.length) return same[0];
  return list[0];
}

/** 老板 / 管委会标签 */
function flagsOf(name) {
  const n = String(name || '').trim();
  return { boss: BOSS_NAMES.includes(n), committee: COMMITTEE_NAMES.includes(n) };
}

/* 老口径兜底：没有角色数据时，只能按职务 title 猜（区域→总部、储备/店助→管理组） */
function tierOfTitle(title) {
  const t = String(title || '').trim();
  if (!t) return TIER.STAFF;
  if (t.includes('区域')) return TIER.HQ;
  if (t.includes('储备')) return TIER.MGMT;
  if (t.includes('店助')) return TIER.MGMT;
  if (t.includes('技术')) return TIER.TECH;
  if (t === '店长' || t.includes('店长')) return TIER.BOSS;
  if (/总监|经理|专员|主管|会计|出纳|分析师|管理层/.test(t)) return TIER.HQ;
  return TIER.STAFF;
}

/**
 * 一个人的档位：有钉钉角色就按角色判，没有才退回职务兜底。
 * @param {{roles?: string[], title?: string}} person
 */
function tierOfUser(person) {
  const p = person || {};
  const roles = Array.isArray(p.roles) ? p.roles.filter(Boolean) : [];
  if (roles.length) return tierOfRoles(roles).tier;
  return tierOfTitle(p.title);
}

/** 多部门里挑主归属：门店优先，其次区/职能部门；没有门店返回 null */
function pickPrimaryStore(storeIds) {
  const ids = (storeIds || []).filter(Boolean).map(String);
  if (!ids.length) return null;
  ids.sort((a, b) => a.localeCompare(b));
  return ids[0];
}

module.exports = {
  TIER, RANK, ROLE_TIER, BOSS_NAMES, COMMITTEE_NAMES,
  roleTier, tierOfRoles, tierOfUser, tierOfTitle, positionOf, flagsOf, isDeviceAccount, pickPrimaryStore,
};
