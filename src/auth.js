/* =========================================================
   auth.js — 登录态与角色判定
   关键原则：角色一律从数据库 real-time 读取后重判，
   绝不相信前端传来的 role / isAdmin 之类的字段。
   ========================================================= */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { findUserById, getState } = require('./db');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const SECRET_FILE = path.join(DATA_DIR, 'jwt.secret');

/** 密钥持久化：重启容器/服务后已签发的 token 仍然有效 */
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 });
  return s;
}
const SECRET = loadSecret();
const TTL = process.env.JWT_TTL || '30d';

/** depts 列是 JSON 数组字符串；坏数据一律当空 */
function safeArr(s) {
  if (Array.isArray(s)) return s.map(String);
  try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch (e) { return []; }
}

function sign(user, extra) {
  /* 2026-12-21 批次1 F4：token_version 随改密递增。
     旧版本已签发、没有 tv 的 token 按 0 处理；旧库没有 token_version 列时
     row.token_version 为 undefined → 0。签发阶段保留兜底，避免异步登录路由
     在临时 DB 抖动时产生未捕获异常；校验阶段仍严格比对 token_version。 */
  let tv = 0;
  try {
    const row = findUserById(user.id);
    tv = Number(row && row.token_version) || 0;
  } catch (e) { tv = 0; }
  const payload = { uid: user.id, t: user.type, tv };
  /* du = 钉钉 userid：一钉多身份切换时要靠它证明「这个钉钉号绑着哪些账号」 */
  if (extra && extra.du) payload.du = String(extra.du);
  return jwt.sign(payload, SECRET, { expiresIn: TTL });
}

/** 从 users 表取最新档案，并算出角色（与前端 isStore/isHq/... 一一对应） */
function loadActor(uid, opt) {
  const row = findUserById(uid);
  if (!row || !row.enabled) return null;
  const profile = JSON.parse(row.profile);

  /* 人员账号（2026-11-30，2026-12-10 扩成「一人一账号 + 多部门」）。
     🔴 关键：在门店部门时 actor.id = **当前门店 id**（ST01），任务/提交/提需/码表全按
     「actor.id 就是店」写的，一行都不用改；在「总部」部门时 id 回到人员 id、isHq=true。
     当前部门由前端请求头 X-CWSJ-Store 指定（值可以是 ST01，也可以是 HQ），
     不在自己名下就回落到主归属。 */
  if (row.type === 'staff') {
    const depts = safeArr(row.depts);                 // ['HQ','ST01',...]
    const hasHq = depts.indexOf('HQ') >= 0;
    const storeIds = depts.filter((x) => x !== 'HQ');
    const wanted = opt && opt.store ? String(opt.store) : '';
    const fallback = hasHq ? 'HQ' : (row.store_id || storeIds[0] || null);
    const current = (wanted && depts.indexOf(wanted) >= 0) ? wanted : fallback;
    const inHq = current === 'HQ';
    /* 门店名一起给前端：切换器直接渲染，不用等 state 里的门店列表 */
    const st0 = getState();
    const nameOf = new Map(((st0 && st0.state && st0.state.stores) || []).map((s) => [String(s.id), s.name]));
    const nameOfDept = (id) => (id === 'HQ' ? '总部' : (nameOf.get(id) || id));
    return {
      ...profile,
      du: (opt && opt.du) || '',
      id: inHq ? row.id : current,      // 门店里＝店 id；总部里＝人 id
      personId: row.id,                  // ← 人
      name: row.name,
      type: 'staff',
      role: row.role || '员工',
      tier: row.tier || '',
      position: row.position || '',
      storeId: current,
      storeIds: depts,                   // ← 可切换的全部部门（含 HQ）
      storeList: depts.map((id) => ({ id, name: nameOfDept(id) })),
      storeName: nameOfDept(current),
      title: row.title || '',
      mobile: row.mobile || '',
      account: row.account,
      enabled: !!row.enabled,
      isStore: !inHq && (row.role === '店长' || row.tier === '店长'),
      isMgmt: !inHq && (row.role === '管理组' || row.tier === '管理组'),
      isStaffRole: !inHq && (row.role === '员工' || row.tier === '店员'),
      isHq: inHq,
      /* 总部部门里才带管理能力；门店部门里一律没有 */
      isCommittee: inHq && !!profile.committee,
      isHR: inHq && (!!profile.admin || profile.dept === '人事部'),
      isAdmin: inHq && !!profile.admin,
    };
  }

  return {
    ...profile,
    du: (opt && opt.du) || '',
    id: row.id,
    type: row.type,
    account: row.account,
    enabled: !!row.enabled,
    isStore: row.type === 'store',
    isHq: row.type === 'hq',
    isCommittee: row.type === 'hq' && !!profile.committee,
    /* 人事权限并入管理员（2026-10-22 用户定）：管理员自带通讯录维护权，不再单独开关。
       部门为「人事部」的人仍自动具备，作为兜底。 */
    isHR: row.type === 'hq' && (!!profile.admin || profile.dept === '人事部'),
    isAdmin: row.type === 'hq' && !!profile.admin,
  };
}

/** 人员账号（staff）默认只读：除了改自己的密码、提交任务，一律不许写。
    2026-11-30：这是"员工只能看工作台"在服务端的第一道闸，
    不挂在路由上、挂在 requireAuth 里，免得以后新增接口忘了挂。
    2026-12-11：门店旧账号停用后，提交改由人员账号做（档位在接口里再判一次）。 */
/* 门店身份能写的接口白名单。2026-12-14 补 upload / inbox/read / record/revoke：
   人员账号接手门店提交后，图片、视频上传，「标已读」和「撤销提交」都被这道闸拦成 403。 */
const STAFF_WRITE_ALLOW = new Set([
  '/api/change-password', '/api/record/submit', '/api/demands', '/api/timing',
  '/api/record/revoke',
  '/api/upload', '/api/upload/video', '/api/upload/video/rotate', '/api/inbox/read',
]);

/* 需求动作是动态路径（/api/demands/:id/confirm、/reopen），不能只靠上面的精确集合；
   只放行门店本就能做的确认/退回，其余动作仍交给各路由里的角色校验。 */
function staffWriteAllowed(path) {
  if (STAFF_WRITE_ALLOW.has(path)) return true;
  return /^\/api\/demands\/[^/]+\/(?:confirm|reopen)$/.test(path);
}

/** 中间件：解析 Bearer token 并挂载 req.actor */
function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (req.query.token || '');
  if (!token) return res.status(401).json({ ok: false, code: 'NO_TOKEN', msg: '请先登录' });
  let payload;
  try {
    payload = jwt.verify(token, SECRET);
  } catch (e) {
    return res.status(401).json({ ok: false, code: 'BAD_TOKEN', msg: '登录已过期，请重新登录' });
  }
  const actor = loadActor(payload.uid, { store: req.headers['x-cwsj-store'], du: payload.du });
  if (!actor) return res.status(403).json({ ok: false, code: 'DISABLED', msg: '账号已停用，请联系管理员' });
  /* F4：改密/重置密码后 token_version 递增，旧 token 立即失效。
     旧 token 没有 tv 字段时按 0 处理，避免升级时把所有人踢下线。
     这里不做异常降级：数据库读不出来时宁可 500，也不能放行可能已吊销的 token。 */
  const current = findUserById(payload.uid);
  const currentTv = Number(current && current.token_version) || 0;
  const tokenTv = payload.tv === undefined ? 0 : Number(payload.tv);
  if (tokenTv !== currentTv) {
    return res.status(401).json({ ok: false, code: 'TOKEN_REVOKED', msg: '登录已失效，请重新登录' });
  }
  /* 人员账号默认只读；但在「总部」部门里就是总部身份，照旧可写（2026-12-10） */
  if (actor.type === 'staff' && !actor.isHq && req.method !== 'GET' && !staffWriteAllowed(req.path)) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '当前身份只能查看，不能修改' });
  }
  req.actor = actor;
  next();
}

/** 角色守卫 */
const need = (...roles) => (req, res, next) => {
  const a = req.actor;
  const pass = roles.some((r) => a[r]);
  if (!pass) return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '没有权限执行该操作' });
  next();
};

module.exports = { sign, requireAuth, need, loadActor, SECRET, staffWriteAllowed };
