'use strict';
/* =========================================================
   staff.js — 人员账号（2026-11-30）
   · 手机号即账号，初始密码统一 DEFAULT_STORE_PWD
   · 角色只有三档：店长 / 管理组 / 员工（钉钉职务只做参考，首次预填一次）
   · 职务含「区域」的一律不算门店身份（他们是总部的人）
   · 设备账号（工作手机 / 备用机 / 工作机）不建号
   · 一个账号只挂一家店；多店时取门店编号最小的那家，之后管理员可改
   ========================================================= */
const bcrypt = require('bcryptjs');
const { db, getState, DEFAULT_STORE_PWD } = require('./db');
const position = require('./position');

const ROLE = { BOSS: '店长', MGMT: '管理组', STAFF: '员工', HQ: '总部' };

/* 新老两套写法并存：
   · 新（2026-12-10）：档位来自钉钉角色 position.tierOfRoles，见 tierOfUser()
   · 老：按职务 title 猜三档，只在没有角色数据时兜底
   users.role 保留三档（店长/管理组/员工）给存量前端；users.tier 才是新口径。 */
const TIER_TO_LEGACY_ROLE = { 店长: '店长', 管理组: '管理组', 技术: '员工', 店员: '员工' };

/* 职务 → 角色（老口径，无角色数据时兜底）。顺序很重要：
   先判「区域」（跨店，算总部），再判「储备」（储备店长不能当成店长）。 */
function roleOfTitle(title) {
  const t = String(title || '').trim();
  if (!t) return ROLE.STAFF;
  if (t.includes('区域')) return ROLE.HQ;
  if (t.includes('储备')) return ROLE.MGMT;
  if (t.includes('店助')) return ROLE.MGMT;
  if (t === '店长') return ROLE.BOSS;
  return ROLE.STAFF;
}

/* 设备账号：名字/职务里带这些词的，不是人 */
function isDeviceAccount(name, title) {
  return position.isDeviceAccount(name, title);
}

/* 一个人的档位：优先用已同步的钉钉角色，没有角色再按职务兜底（逻辑在 position.js） */
function tierOfUser(person) {
  return position.tierOfUser(person);
}

function storeIndex() {
  const st = getState();
  const stores = (st && st.state && st.state.stores) || [];
  const byName = new Map();
  stores.forEach((s) => { if (s && s.name) byName.set(String(s.name).trim(), s); });
  return { stores, byName };
}

/* 从钉钉部门名里挑门店：命中多家时取编号最小的（ST01 < ST02） */
function resolveStore(deptNames, byName) {
  const hits = [];
  (deptNames || []).forEach((n) => {
    const s = byName.get(String(n || '').trim());
    if (s) hits.push(s);
  });
  if (!hits.length) return null;
  hits.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return hits[0];
}

/** 把钉钉人员同步成平台账号（2026-12-10 v2）
    · 档位来自钉钉角色（role_member），职务只在没角色时兜底、平时只做显示
    · 门店 = 部门：一个人在几个门店部门里就挂几个店，store_id 取编号最小的做主归属
    · 项目部（档位=不入）不建号；总部档暂时仍走 hq 账号，不建 staff
    · 已存在的只更新姓名/职务/部门/手机号，不动密码；resetRoles 时才按角色重算 role */
function provision(opts) {
  const o = opts || {};
  const resetRoles = o.resetRoles === true;
  const rows = db.prepare('SELECT * FROM ding_people WHERE COALESCE(active,1)=1').all();
  const defHash = bcrypt.hashSync(DEFAULT_STORE_PWD, 10);   // 统一初始密码，只算一次

  /* 角色（钉钉成员维度）与部门→门店映射，各查一次 */
  const rolesByDing = new Map();
  db.prepare('SELECT ding_userid, role_name FROM role_member').all().forEach((r) => {
    const k = String(r.ding_userid);
    if (!rolesByDing.has(k)) rolesByDing.set(k, []);
    rolesByDing.get(k).push(r.role_name);
  });
  const deptStore = new Map();
  db.prepare("SELECT dept_id, store_id FROM dept WHERE store_id IS NOT NULL AND COALESCE(active,1)=1").all()
    .forEach((d) => deptStore.set(String(d.dept_id), String(d.store_id)));

  const stat = {
    seen: 0, created: 0, updated: 0, enabled: 0, multiStore: 0, deviceDisabled: 0,
    skippedDevice: 0, skippedHq: 0, skippedProject: 0, skippedNoStore: 0, skippedNoMobile: 0,
    skippedAccount: 0, accountChanged: 0, accountClash: 0,
  };
  const skipped = { device: [], hq: [], project: [], noStore: [], noMobile: [], account: [] };

  const byDing = db.prepare('SELECT * FROM users WHERE ding_userid = ?');
  const byMobile = db.prepare('SELECT * FROM users WHERE mobile = ?');
  const byAccount = db.prepare('SELECT * FROM users WHERE account = ?');
  const ins = db.prepare(
    'INSERT INTO users (id,type,account,pwd_hash,name,enabled,profile,store_id,role,mobile,ding_userid,title,dept_ids,tier,depts,roles,position) '
    + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  );
  const upd = db.prepare(
    'UPDATE users SET name=?, title=?, dept_ids=?, store_id=?, mobile=?, tier=?, depts=?, roles=?, position=? WHERE id=?'
  );

  const tx = db.transaction(() => {
    for (const p of rows) {
      stat.seen++;
      if (isDeviceAccount(p.name, p.title)) {
        stat.skippedDevice++; skipped.device.push(p.name);
        /* 设备号按「店员」入册（2026-12-10 定），但不给人登录：enabled 恒为 0。
           已经有账号的（例如「保洁打卡使用」）就地改档，不再当人建新号。 */
        const dev = byDing.get(p.userid);
        if (dev) {
          if (dev.enabled) { db.prepare('UPDATE users SET enabled=0 WHERE id=?').run(dev.id); stat.deviceDisabled++; }
          db.prepare("UPDATE users SET tier='店员', roles='[]' WHERE id=?").run(dev.id);
        } else {
          const m = String(p.mobile || '').trim();
          if (/^1\d{10}$/.test(m) && !byMobile.get(m)) {
            const did = 'D' + p.userid;
            const dprof = { id: did, name: p.name, account: m, storeId: null, storeIds: [], role: '员工', tier: '店员', title: p.title || '', type: 'staff', dingUserId: p.userid, device: true };
            const deptIds = safeJson(p.dept_ids).map(String);
            const storeIds = Array.from(new Set(deptIds.map((id) => deptStore.get(id)).filter(Boolean))).sort();
            ins.run(did, 'staff', m, defHash, p.name, 0, JSON.stringify(dprof),
              storeIds[0] || null, '员工', m, p.userid, p.title || '', JSON.stringify(deptIds), '店员', JSON.stringify(storeIds), '[]', '店员');
            stat.deviceCreated = (stat.deviceCreated || 0) + 1;
          }
        }
        continue;
      }

      const roles = rolesByDing.get(String(p.userid)) || [];
      const tier = tierOfUser({ roles, title: p.title });
      const pos = position.positionOf(roles, p.title);
      if (tier === position.TIER.NONE) { stat.skippedProject++; skipped.project.push(`${p.name}(${p.title || '-'})`); continue; }
      if (tier === position.TIER.HQ) { stat.skippedHq++; skipped.hq.push(`${p.name}(${p.title || '-'})`); continue; }

      const deptIds = safeJson(p.dept_ids).map(String);
      const storeIds = Array.from(new Set(deptIds.map((id) => deptStore.get(id)).filter(Boolean))).sort();
      if (!storeIds.length) { stat.skippedNoStore++; skipped.noStore.push(p.name); continue; }
      if (storeIds.length > 1) stat.multiStore++;

      const mobile = String(p.mobile || '').trim();
      if (!/^1\d{10}$/.test(mobile)) { stat.skippedNoMobile++; skipped.noMobile.push(p.name); continue; }

      const storeId = storeIds[0];
      const legacyRole = TIER_TO_LEGACY_ROLE[tier] || '员工';
      const rolesJson = JSON.stringify(roles);
      const existing = byDing.get(p.userid) || byMobile.get(mobile) || byAccount.get(mobile);
      /* 已挂总部的人同步时别把 HQ 抹掉（2026-12-14 修复）；existing 先取再判（2026-12-16 修前置引用） */
      const keepHq = existing && existing.id && String(existing.id).indexOf('HQ') === 0;
      const deptsJson = JSON.stringify(keepHq ? ['HQ'].concat(storeIds) : storeIds);
      if (existing) {
        /* 已经有账号的人（总部账号 / 门店账号）不另建人员身份：
           手机号是账号的唯一键，同名会撞 UNIQUE。这类人本来就有一条登录路径。 */
        if (existing.type !== 'staff') {
          stat.skippedAccount++;
          skipped.account.push(`${p.name}(${p.title || '-'}) 已有 ${existing.id}`);
          continue;
        }
        /* 换手机号 = 换登录账号：account 与 mobile 一起改。
           新版号码若已被别人占用，保留旧账号，别把人锁在外面。 */
        if (String(existing.mobile || '') !== mobile || String(existing.account || '') !== mobile) {
          try {
            db.prepare('UPDATE users SET account = ? WHERE id = ?').run(mobile, existing.id);
            stat.accountChanged++;
          } catch (e) {
            stat.accountClash++;
            skipped.account.push(`${p.name} 新手机号 ${mobile} 已被占用`);
          }
        }
        upd.run(p.name, p.title || '', JSON.stringify(deptIds), storeId, mobile, tier, deptsJson, rolesJson, pos, existing.id);
        if (resetRoles) {
          db.prepare('UPDATE users SET role=? WHERE id=?').run(legacyRole, existing.id);
        }
        stat.updated++;
        continue;
      }

      /* 2026-12-12：一人一账号全面启用 —— 新同步进来的人默认可登录（设备号在上面已排除） */
      const enabled = 1;
      const profile = {
        id: null, name: p.name, account: mobile, storeId, storeIds,
        role: legacyRole, tier, title: p.title || '', type: 'staff', dingUserId: p.userid,
      };
      const id = 'P' + p.userid;
      profile.id = id;
      ins.run(id, 'staff', mobile, defHash, p.name, enabled, JSON.stringify(profile),
        storeId, legacyRole, mobile, p.userid, p.title || '', JSON.stringify(deptIds), tier, deptsJson, rolesJson, pos);
      stat.created++;
      if (enabled) stat.enabled++;
    }
  });
  tx();
  return { stat, skipped };
}

/** 同步后：钉钉里已经查不到的人（离职/被移除），把账号停用。
    只认"整棵树里没有"，不认"换了部门"——调店不该把人锁在外面。 */
function deactivateMissing(activeDingIds) {
  const ids = (activeDingIds || []).filter(Boolean).map(String);
  if (!ids.length) return { changes: 0, names: [] };
  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(
    "SELECT id,name,store_id FROM users WHERE type='staff' AND COALESCE(ding_userid,'') <> '' "
    + 'AND enabled = 1 AND ding_userid NOT IN (' + marks + ')'
  ).all(...ids);
  if (rows.length) {
    const off = db.prepare('UPDATE users SET enabled = 0 WHERE id = ?');
    const tx = db.transaction(() => rows.forEach((r) => off.run(r.id)));
    tx();
  }
  return { changes: rows.length, names: rows.map((r) => r.name) };
}

function safeJson(s) {
  if (Array.isArray(s)) return s;
  try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}

function list(opts) {
  const o = opts || {};
  const where = ["type = 'staff'"];
  const args = [];
  if (o.storeId) { where.push('store_id = ?'); args.push(o.storeId); }
  if (o.role) { where.push('role = ?'); args.push(o.role); }
  if (o.enabled === '1' || o.enabled === 1) where.push('enabled = 1');
  if (o.enabled === '0' || o.enabled === 0) where.push('enabled = 0');
  if (o.q) { where.push('(name LIKE ? OR mobile LIKE ?)'); args.push('%' + o.q + '%', '%' + o.q + '%'); }
  const sql = 'SELECT id,name,mobile,store_id,role,title,enabled,ding_userid,tier,depts,roles FROM users WHERE '
    + where.join(' AND ') + ' ORDER BY store_id, role DESC, name';
  return db.prepare(sql).all(...args);
}

function stats() {
  return db.prepare(
    "SELECT store_id, role, COUNT(*) c, SUM(enabled) en FROM users WHERE type='staff' GROUP BY store_id, role ORDER BY store_id, role"
  ).all();
}

module.exports = { ROLE, roleOfTitle, tierOfUser, isDeviceAccount, provision, deactivateMissing, list, stats, resolveStore };
