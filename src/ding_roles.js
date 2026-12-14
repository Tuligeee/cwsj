'use strict';
/* =========================================================
   ding_roles.js — 钉钉企业角色同步（2026-12-10）
   角色的唯一来源。职务 title 只做显示，不进档位判定。

   拉法：role/list 拿全量角色 → 每个角色 role/simplelist 拿成员。
   51 个角色 / 52 次调用，比逐人 user/get（263 次）省一个数量级。
   ========================================================= */
const ding = require('./ding');
const { db } = require('./db');
const position = require('./position');

const OAPI = 'https://oapi.dingtalk.com';

async function fetchRoles() {
  const tok = await ding.getToken();
  const post = async (p, body) => {
    const url = OAPI + p + '?access_token=' + encodeURIComponent(tok);
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const j = await r.json().catch(() => ({}));
    if (j.errcode !== 0) throw new Error(p + ' 失败：' + (j.errmsg || j.errcode));
    return j.result || {};
  };

  const list = await post('/topapi/role/list', { size: 100 });
  const roles = [];
  for (const g of (list.list || [])) {
    for (const r of (g.roles || [])) {
      roles.push({ id: String(r.id), name: String(r.name || ''), group: r.groupName || g.groupName || '' });
    }
  }
  for (const r of roles) {
    const s = await post('/topapi/role/simplelist', { role_id: r.id, size: 100, offset: 0 });
    r.members = (s.list || [])
      .map((u) => String(u.userid || u.userId || ''))
      .filter(Boolean);
  }
  return roles;
}

/**
 * 把角色落库，并按角色重算每个人的档位。
 * @returns {{roles:number,inUse:number,empty:number,users:number,unmatched:string[]}}
 */
function sync(roles) {
  const now = new Date().toISOString();
  const upPos = db.prepare(
    'INSERT INTO position (role_id,name,group_name,tier,member_count,active,updated_at) VALUES (?,?,?,?,?,1,?) '
    + 'ON CONFLICT(role_id) DO UPDATE SET name=excluded.name, group_name=excluded.group_name, '
    + 'tier=excluded.tier, member_count=excluded.member_count, active=1, updated_at=excluded.updated_at'
  );
  const delLinks = db.prepare('DELETE FROM user_position');
  const delMembers = db.prepare('DELETE FROM role_member');
  const insMember = db.prepare(
    'INSERT OR IGNORE INTO role_member (ding_userid, role_id, role_name) VALUES (?,?,?)'
  );
  const insLink = db.prepare(
    'INSERT OR IGNORE INTO user_position (user_id, role_id, role_name) VALUES (?,?,?)'
  );

  const stat = { roles: roles.length, inUse: 0, empty: 0, users: 0, unmatched: [], marks: 0 };

  const tx = db.transaction(() => {
    const seen = new Set();
    for (const r of roles) {
      seen.add(r.id);
      const tier = position.roleTier(r.name);
      if (tier === undefined) stat.unmatched.push(r.name);
      if (tier === null) stat.marks++;
      if (r.members.length) stat.inUse++; else stat.empty++;
      upPos.run(r.id, r.name, r.group || '', tier === undefined ? null : tier, r.members.length, now);
    }
    /* 钉钉里删掉的角色：标停用，不物理删（权限表可能还引用） */
    const all = db.prepare('SELECT role_id FROM position').all();
    const off = db.prepare('UPDATE position SET active=0, member_count=0, updated_at=? WHERE role_id=?');
    all.forEach((x) => { if (!seen.has(x.role_id)) off.run(now, x.role_id); });

    /* 人↔角色全量重建：先记钉钉成员维度，再映射到已建号的人 */
    delLinks.run();
    delMembers.run();
    for (const r of roles) {
      for (const dingId of r.members) insMember.run(dingId, r.id, r.name);
    }

    const users = db.prepare("SELECT id, ding_userid FROM users WHERE COALESCE(ding_userid,'') <> ''").all();
    const byDing = new Map(users.map((u) => [String(u.ding_userid), u.id]));
    const byUser = new Map();
    for (const r of roles) {
      for (const dingId of r.members) {
        const uid = byDing.get(dingId);
        if (!uid) continue;
        insLink.run(uid, r.id, r.name);
        if (!byUser.has(uid)) byUser.set(uid, []);
        byUser.get(uid).push(r.name);
      }
    }

    /* 按角色重算 tier + 具体职位 + roles 冗余列 */
    const upd = db.prepare('UPDATE users SET tier=?, roles=?, position=? WHERE id=?');
    for (const [uid, names] of byUser) {
      const t = position.tierOfRoles(names);
      upd.run(t.tier, JSON.stringify(t.matched), position.positionOf(names, ''), uid);
      stat.users++;
    }
  });
  tx();
  return stat;
}

/** 一次完整刷新：拉钉钉 → 落库 → 返回统计 */
async function refresh() {
  const roles = await fetchRoles();
  return sync(roles);
}

module.exports = { fetchRoles, sync, refresh };
