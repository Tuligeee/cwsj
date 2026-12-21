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

/* 手动排除：钉钉里有但不进平台的人。按钉钉 userid 识别，改名不影响。
   2026-12-20：James（运营联盟、无角色、无职务）确认不建号。 */
const EXCLUDED_DING_IDS = new Set(['013420484771338276']);

/* 2026-12-21 更新：HQ25-28（杨康、肖尧、徐成明、吴松）不再退出总部，保留 HQ。
   · 生产旧账号仍是 HQ25-28；
   · stg 当前已变成 P 账号，另按钉钉 userid 保留 HQ，避免换号后丢失。
   按门店部门继续挂多店，HQ 和门店同时保留。 */
const LEGACY_HQ_KEEP_IDS = new Set(['HQ24', 'HQ25', 'HQ26', 'HQ27', 'HQ28']);
const HQ_KEEP_DING_IDS = new Set([
  '2004024933844879',   // 杨康
  '23514852411044049',  // 肖尧
  '01410463041624314254', // 徐成明
  '0720271604694730',   // 吴松
]);

const ROLE = { BOSS: '店长', MGMT: '管理组', STAFF: '员工', HQ: '总部' };

/* 新老两套写法并存：
   · 新（2026-12-10）：档位来自钉钉角色 position.tierOfRoles，见 tierOfUser()
   · 老：按职务 title 猜三档，只在没有角色数据时兜底
   users.role 保留三档（店长/管理组/员工）给存量前端；users.tier 才是新口径。 */
const TIER_TO_LEGACY_ROLE = { 店长: '店长', 管理组: '管理组', 技术: '员工', 店员: '员工', 总部: '员工' };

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
    · 部门归属按钉钉部门树：运营联盟→HQ，门店部门→对应门店；角色只负责定档
    · 门店 = 部门：一个人在几个门店部门里就挂几个店，store_id 取编号最小的做主归属
    · 项目部（档位=不入）不建号；运营联盟无角色/无职务的人按普通总部账号建
    · 手动排除名单内的人不建号（当前：James）
    · 管理员/管委会仍由后台单独授权；已存在的只更新姓名/职务/部门/手机号，不动密码；
      2026-12-21 批次1 P1#18：每次同步都按当前 tier 重算 users.role，避免降级后旧角色残留 */
function provision(opts) {
  const o = opts || {};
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

  /* 2026-12-20：账号部门按钉钉部门树判断，不再只按角色档位。
     · 运营联盟分支 -> 平台虚拟总部 HQ
     · 门店部门 -> 对应 STxx
     · 纯项目部 -> 不入
     角色只负责定档。无角色/无职务的运营联盟人员，如果只按角色会落到店员，
     再因没有门店被跳过；James、紫水晶就是这次漏掉的两个人。 */
  const deptInfo = new Map();
  db.prepare('SELECT dept_id, parent_id, name FROM dept').all()
    .forEach((d) => deptInfo.set(String(d.dept_id), d));
  const inHqDepartment = (deptIds) => {
    for (const id of deptIds) {
      let d = deptInfo.get(String(id));
      let guard = 0;
      while (d && guard++ < 20) {
        if (d.name === '运营联盟') return true;
        if (!d.parent_id) break;
        d = deptInfo.get(String(d.parent_id));
      }
    }
    return false;
  };

  const stat = {
    seen: 0, created: 0, updated: 0, enabled: 0, multiStore: 0, deviceDisabled: 0,
    skippedDevice: 0, skippedManual: 0, skippedHq: 0, skippedProject: 0, skippedNoStore: 0, skippedNoMobile: 0,
    skippedAccount: 0, accountChanged: 0, accountClash: 0, hqCreated: 0, hqUpdated: 0,
  };
  const skipped = { device: [], manual: [], hq: [], project: [], noStore: [], noMobile: [], account: [] };

  const byDing = db.prepare('SELECT * FROM users WHERE ding_userid = ?');
  const byMobile = db.prepare('SELECT * FROM users WHERE mobile = ?');
  const byAccount = db.prepare('SELECT * FROM users WHERE account = ?');
  const byId = db.prepare('SELECT * FROM users WHERE id = ?');
  const ins = db.prepare(
    'INSERT INTO users (id,type,account,pwd_hash,name,enabled,profile,store_id,role,mobile,ding_userid,title,dept_ids,tier,depts,roles,position) '
    + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  );
  const upd = db.prepare(
    'UPDATE users SET name=?, title=?, dept_ids=?, store_id=?, mobile=?, tier=?, depts=?, roles=?, position=?, role=?, profile=? WHERE id=?'
  );
  /* P1#18：profile 里的 role/tier 是冗余副本，旧前端/审计可能读它；同步覆盖但保留管理员等权限。 */
  const mergeProfile = (row, legacyRole, tier) => {
    let p = {};
    try { p = JSON.parse((row && row.profile) || '{}') || {}; } catch (e) { p = {}; }
    p.role = legacyRole;
    p.tier = tier;
    return JSON.stringify(p);
  };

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

      /* 手动排除的人不建号、不更新。需要删除既有账号时由管理员单独处理。 */
      if (EXCLUDED_DING_IDS.has(String(p.userid))) {
        stat.skippedManual++;
        skipped.manual.push(p.name);
        continue;
      }

      const roles = rolesByDing.get(String(p.userid)) || [];
      const pos = position.positionOf(roles, p.title);
      const deptIds = safeJson(p.dept_ids).map(String);
      const storeIds = Array.from(new Set(deptIds.map((id) => deptStore.get(id)).filter(Boolean))).sort();
      const hqDept = inHqDepartment(deptIds);
      let tier = tierOfUser({ roles, title: p.title });
      /* 运营联盟成员无角色时，角色兜底会得到店员；如果旗下没有门店，就会误落在
         skippedNoStore。按部门口径把纯运营联盟的人定为总部档，与部门的 HQ 对应。 */
      if (hqDept && !storeIds.length && tier !== position.TIER.NONE) tier = position.TIER.HQ;
      if (tier === position.TIER.NONE) { stat.skippedProject++; skipped.project.push(`${p.name}(${p.title || '-'})`); continue; }

      /* 总部档：默认自动建普通总部账号（管理员/管委会仍由管理员后台再授予）。
         2026-12-19：此前总部档直接跳过，新总部人员会卡在“钉钉登录未绑定平台账号”。
         现有总部账号仍走更新，只补资料/ding_userid，不动 profile 里的管理员、管委会等权限。 */
      if (tier === position.TIER.HQ) {
        const mobile = String(p.mobile || '').trim();
        if (!/^1\d{10}$/.test(mobile)) {
          stat.skippedNoMobile++;
          skipped.noMobile.push(`${p.name}(${p.title || '-'})`);
          continue;
        }
        const rolesJson = JSON.stringify(roles);
        const legacyRole = TIER_TO_LEGACY_ROLE[tier] || '员工';
        const dingOwner = byDing.get(p.userid);
        const mobileOwner = byMobile.get(mobile) || byAccount.get(mobile);
        if (dingOwner && mobileOwner && dingOwner.id !== mobileOwner.id) {
          stat.skippedHq++;
          skipped.hq.push(`${p.name}(${p.title || '-'}) 钉钉号与手机号对应两个账号`);
          continue;
        }
        const existing = dingOwner || mobileOwner || byId.get('P' + p.userid);
        if (existing) {
          if (existing.type !== 'staff' || !safeJson(existing.depts).includes('HQ')) {
            stat.skippedAccount++;
            skipped.account.push(`${p.name}(${p.title || '-'}) 已有非总部账号 ${existing.id}`);
            continue;
          }
          if (String(existing.ding_userid || '') && String(existing.ding_userid) !== String(p.userid)) {
            stat.skippedHq++;
            skipped.hq.push(`${p.name}(${p.title || '-'}) 已绑其他钉钉号 ${existing.id}`);
            continue;
          }
          if (String(existing.mobile || '') !== mobile || String(existing.account || '') !== mobile) {
            try {
              db.prepare('UPDATE users SET account = ? WHERE id = ?').run(mobile, existing.id);
              stat.accountChanged++;
            } catch (e) {
              stat.accountClash++;
              skipped.account.push(`${p.name} 新手机号 ${mobile} 已被占用`);
            }
          }
          const mergedDepts = Array.from(new Set(
            ['HQ'].concat(storeIds).concat(safeJson(existing.depts).map(String))
          ));
          const existingStoreId = storeIds[0] || existing.store_id || null;
          upd.run(p.name, p.title || '', JSON.stringify(deptIds), existingStoreId, mobile, tier,
            JSON.stringify(mergedDepts), rolesJson, pos, legacyRole, mergeProfile(existing, legacyRole, tier), existing.id);
          if (!existing.ding_userid) {
            db.prepare('UPDATE users SET ding_userid = ? WHERE id = ?').run(p.userid, existing.id);
          }
          stat.updated++;
          stat.hqUpdated++;
          continue;
        }
        const id = 'P' + p.userid;
        const profile = {
          id, name: p.name, account: mobile, storeId: storeIds[0] || null, storeIds,
          role: '员工', tier, title: p.title || '', type: 'staff', dingUserId: p.userid,
        };
        ins.run(id, 'staff', mobile, defHash, p.name, 1, JSON.stringify(profile),
          storeIds[0] || null, '员工', mobile, p.userid, p.title || '', JSON.stringify(deptIds), tier,
          JSON.stringify(['HQ'].concat(storeIds)), rolesJson, pos);
        stat.created++;
        stat.enabled++;
        stat.hqCreated++;
        continue;
      }

      if (!storeIds.length) { stat.skippedNoStore++; skipped.noStore.push(p.name); continue; }
      if (storeIds.length > 1) stat.multiStore++;

      const mobile = String(p.mobile || '').trim();
      if (!/^1\d{10}$/.test(mobile)) { stat.skippedNoMobile++; skipped.noMobile.push(p.name); continue; }

      const storeId = storeIds[0];
      const legacyRole = TIER_TO_LEGACY_ROLE[tier] || '员工';
      const rolesJson = JSON.stringify(roles);
      const existing = byDing.get(p.userid) || byMobile.get(mobile) || byAccount.get(mobile);
      /* 同时挂运营联盟和门店的人，部门里保留 HQ；
         旧 HQ 账号只保留明确名单内的账号（当前只有张文华）。
         existing 先取再判（2026-12-16 修前置引用）。 */
      const keepHq = hqDept
        || (existing && LEGACY_HQ_KEEP_IDS.has(String(existing.id)))
        || HQ_KEEP_DING_IDS.has(String(p.userid));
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
        upd.run(p.name, p.title || '', JSON.stringify(deptIds), storeId, mobile, tier, deptsJson, rolesJson, pos, legacyRole, mergeProfile(existing, legacyRole, tier), existing.id);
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
