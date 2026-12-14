'use strict';
/* =========================================================
   migrate_hq_staff.js — 总部账号并入人员（2026-12-10）
   目标：一人一个账号（手机号），账号可挂多个部门；总部 = 虚拟部门 'HQ'。

   做法：把现有的 type='hq' 账号就地改成 type='staff'（保留 id 与历史），
        depts = ['HQ', ...他在钉钉里的门店部门]，
        profile 里的 dept/title/admin/committee 原样保留（总部后台靠它们）。

   幂等：已经是 staff 的跳过；重复跑不改结果。
   用法：node scripts/migrate_hq_staff.js [--apply]   默认只打印计划（dry-run）
   ========================================================= */
const { db, getState } = require('../src/db');
const position = require('../src/position');

const APPLY = process.argv.indexOf('--apply') >= 0;

function deptStoreMap() {
  const m = new Map();
  db.prepare("SELECT dept_id, store_id FROM dept WHERE store_id IS NOT NULL AND COALESCE(active,1)=1").all()
    .forEach((d) => m.set(String(d.dept_id), String(d.store_id)));
  return m;
}

function rolesOf(dingUserId) {
  if (!dingUserId) return [];
  return db.prepare('SELECT role_name FROM role_member WHERE ding_userid = ?').all(String(dingUserId)).map((r) => r.role_name);
}

function plan() {
  const dm = deptStoreMap();
  const rows = db.prepare("SELECT id,type,account,name,profile,store_id,enabled,ding_userid,mobile FROM users WHERE type='hq' ORDER BY id").all();
  const out = [];
  for (const r of rows) {
    let p = {};
    try { p = JSON.parse(r.profile || '{}'); } catch (e) { p = {}; }
    const phone = String(p.phone || r.account || '').trim();
    const ding = phone ? db.prepare('SELECT userid,name,mobile,dept_ids FROM ding_people WHERE mobile = ?').get(phone) : null;
    let deptIds = [];
    try { deptIds = JSON.parse((ding && ding.dept_ids) || '[]'); } catch (e) { deptIds = []; }
    const storeIds = Array.from(new Set(deptIds.map((id) => dm.get(String(id))).filter(Boolean))).sort();
    const roles = rolesOf(ding && ding.userid);
    /* 总部账号没有角色的，档位一律按「总部」，别掉成店员 */
    const tier = roles.length ? position.tierOfRoles(roles).tier : '总部';
    const depts = ['HQ'].concat(storeIds);
    out.push({
      id: r.id, name: r.name, phone, dingUserId: ding ? String(ding.userid) : '',
      depts, storeId: storeIds[0] || null, tier, roles,
      admin: !!p.admin, committee: !!p.committee,
    });
  }
  return out;
}

function apply(list) {
  const upd = db.prepare(
    "UPDATE users SET type='staff', account=?, mobile=?, depts=?, dept_ids=?, tier=?, store_id=?, ding_userid=COALESCE(NULLIF(ding_userid,''),?) WHERE id=?"
  );
  const tx = db.transaction(() => {
    for (const x of list) {
      /* 手机号被别人占了就不动，留给人看（唯一约束） */
      const clash = db.prepare('SELECT id FROM users WHERE mobile = ? AND id <> ?').get(x.phone, x.id)
        || db.prepare('SELECT id FROM users WHERE account = ? AND id <> ?').get(x.phone, x.id);
      if (clash) { x.skipped = '手机号已被 ' + clash.id + ' 占用'; continue; }
      upd.run(x.phone, x.phone, JSON.stringify(x.depts), JSON.stringify(x.depts.filter((d) => d !== 'HQ')), x.tier, x.storeId, x.dingUserId, x.id);
    }
  });
  tx();
}

const list = plan();
list.forEach((x) => {
  console.log([x.id, x.name, x.phone, x.depts.join('+'), 'tier=' + x.tier, x.admin ? 'admin' : '', x.dingUserId ? '' : '(无钉钉)'].join(' | '));
});
console.log('TOTAL', list.length);
if (APPLY) {
  apply(list);
  console.log('APPLIED');
  list.filter((x) => x.skipped).forEach((x) => console.log('SKIP', x.id, x.name, x.skipped));
  console.log('NOW', JSON.stringify(db.prepare("SELECT type, count(*) c FROM users GROUP BY type").all()));
} else {
  console.log('（dry-run，加 --apply 才写库）');
}
