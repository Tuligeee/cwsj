'use strict';
/* =========================================================
   people_api.js — 管理员维护人员 / 部门 / 职位（2026-12-11）
   口径：一个账号 = 一个人（手机号即账号），可挂多个部门（'HQ' + STxx）。
   档位只有五档：店长 / 管理组 / 技术 / 店员 / 总部。
   ========================================================= */
const bcrypt = require('bcryptjs');
const { db, getState, DEFAULT_STORE_PWD } = require('./db');

const TIERS = ['店长', '管理组', '技术', '店员', '总部'];
const TIER_TO_LEGACY = { 店长: '店长', 管理组: '管理组', 技术: '员工', 店员: '员工', 总部: '员工' };

function safeArr(s) {
  if (Array.isArray(s)) return s.map(String);
  try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch (e) { return []; }
}

function deptOptions() {
  const st = getState();
  const stores = ((st && st.state && st.state.stores) || []).filter((s) => s && s.id);
  /* 职位下拉的候选：库里已经出现过的具体职位（运营总监 / 采购主管 / 店助 …），按档位排序 */
  const seen = db.prepare("SELECT DISTINCT position FROM users WHERE type='staff' AND COALESCE(position,'') <> '' ORDER BY position").all().map((r) => r.position);
  return {
    depts: [{ id: 'HQ', name: '总部', kind: 'hq' }].concat(stores.map((s) => ({ id: s.id, name: s.name, kind: 'store' }))),
    tiers: TIERS.slice(),
    positions: seen,
  };
}

function allowedDeptIds() {
  return new Set(deptOptions().depts.map((d) => d.id));
}

function rowOut(u) {
  const depts = safeArr(u.depts);
  let prof = {};
  try { prof = JSON.parse(u.profile || '{}'); } catch (e) { prof = {}; }
  return {
    id: u.id, name: u.name, mobile: u.mobile, account: u.account,
    depts, tier: u.tier || '', position: u.position || '', roles: safeArr(u.roles), title: u.title || '',
    enabled: !!u.enabled, storeId: u.store_id || null, type: u.type,
    admin: !!prof.admin, committee: !!prof.committee,
  };
}

function list(q) {
  const o = q || {};
  const where = ["type = 'staff'"];
  const args = [];
  if (o.tier) { where.push('tier = ?'); args.push(String(o.tier)); }
  if (o.position) { where.push('position = ?'); args.push(String(o.position)); }
  if (o.dept) { where.push("depts LIKE ?"); args.push('%"' + String(o.dept) + '"%'); }
  if (o.enabled === '1') where.push('enabled = 1');
  if (o.enabled === '0') where.push('enabled = 0');
  if (o.q) { where.push('(name LIKE ? OR mobile LIKE ?)'); args.push('%' + o.q + '%', '%' + o.q + '%'); }
  const limit = Math.min(Number(o.limit) || 500, 1000);
  const rows = db.prepare(
    'SELECT id,name,mobile,account,depts,tier,position,roles,title,enabled,store_id,type,profile FROM users WHERE '
    + where.join(' AND ') + ' ORDER BY (depts LIKE \'%"HQ"%\') DESC, tier, name LIMIT ' + limit
  ).all(...args);
  return rows.map(rowOut);
}

function validate(body, current) {
  const b = body || {};
  const out = {};
  if (b.name !== undefined) {
    const n = String(b.name).trim();
    if (!n || n.length > 30) return { error: '姓名不能为空且不超过 30 字' };
    out.name = n;
  }
  if (b.mobile !== undefined) {
    const m = String(b.mobile).trim();
    if (!/^1\d{10}$/.test(m)) return { error: '手机号必须是 11 位' };
    const clash = db.prepare('SELECT id FROM users WHERE (mobile = ? OR account = ?) AND id <> ?').get(m, m, (current && current.id) || '');
    if (clash) return { error: '这个手机号已被 ' + clash.id + ' 使用' };
    out.mobile = m;
    out.account = m;
  }
  if (b.depts !== undefined) {
    if (!Array.isArray(b.depts) || !b.depts.length) return { error: '至少要挂一个部门' };
    const allowed = allowedDeptIds();
    const bad = b.depts.filter((d) => !allowed.has(String(d)));
    if (bad.length) return { error: '不认识的部门：' + bad.join(',') };
    const depts = Array.from(new Set(b.depts.map(String)));
    out.depts = JSON.stringify(depts);          // 列里存 JSON 字符串，别直接塞数组
    const stores = depts.filter((d) => d !== 'HQ');
    out.store_id = stores[0] || null;
  }
  if (b.tier !== undefined) {
    if (TIERS.indexOf(String(b.tier)) < 0) return { error: '档位只能是 ' + TIERS.join(' / ') };
    out.tier = String(b.tier);
    out.role = TIER_TO_LEGACY[out.tier] || '员工';
  }
  if (b.enabled !== undefined) out.enabled = b.enabled ? 1 : 0;
  if (b.position !== undefined) {
    const pz = String(b.position).trim();
    if (pz.length > 20) return { error: '职位名称最多 20 字' };
    out.position = pz;
  }
  return { patch: out };
}

function mount(app, deps) {
  const requireAuth = deps.requireAuth;
  const log = deps.log || (() => {});
  const adminOnly = deps.adminOnly;

  app.get('/api/admin/people/options', requireAuth, (req, res) => {
    if (!adminOnly(req, res)) return;
    res.json(Object.assign({ ok: true }, deptOptions()));
  });

  app.get('/api/admin/people', requireAuth, (req, res) => {
    if (!adminOnly(req, res)) return;
    res.json({ ok: true, rows: list(req.query), tiers: TIERS });
  });

  app.patch('/api/admin/people/:id', requireAuth, (req, res) => {
    if (!adminOnly(req, res)) return;
    const id = String(req.params.id || '');
    const row = db.prepare("SELECT * FROM users WHERE id = ? AND type = 'staff'").get(id);
    if (!row) return res.status(404).json({ ok: false, msg: '人员不存在' });
    const v = validate(req.body, row);
    if (v.error) return res.status(400).json({ ok: false, msg: v.error });
    const p = v.patch;
    const cols = Object.keys(p);
    /* 只改「管理员/管委会」开关时没有表字段，交给下面的 profile 分支处理 */
    const onlyFlags = !cols.length && (req.body.admin !== undefined || req.body.committee !== undefined);
    if (!cols.length && !onlyFlags) return res.status(400).json({ ok: false, msg: '没有要改的字段' });
    if (cols.length) {
      db.prepare('UPDATE users SET ' + cols.map((c) => c + ' = ?').join(', ') + ' WHERE id = ?')
        .run(...cols.map((c) => p[c]), id);
    }
    /* profile 里也留一份姓名/部门，前端旧页面读 profile 的地方不会错位 */
    try {
      const prof = JSON.parse(row.profile || '{}');
      if (p.name) prof.name = p.name;
      if (p.account) prof.account = p.account;
      if (p.depts) {
        const arr = safeArr(p.depts);
        prof.storeIds = arr.filter((d) => d !== 'HQ');
        prof.storeId = p.store_id;
      }
      if (p.tier) prof.tier = p.tier;
      /* 管理员 / 管委会是「总部身份」的开关，存在 profile 里（2026-12-11 从「总部」页挪过来） */
      if (req.body && req.body.admin !== undefined) prof.admin = !!req.body.admin;
      if (req.body && req.body.committee !== undefined) prof.committee = !!req.body.committee;
      db.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(prof), id);
    } catch (e) { /* profile 坏了不影响主表 */ }
    log(req.actor.id, 'people.update', id + ' ' + row.name + ' ' + JSON.stringify(p));
    res.json({ ok: true, row: rowOut(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  });

  /* 删除人员：真删。从钉钉同步来的账号会被下次同步重建，前端要提示这一点。 */
  app.delete('/api/admin/people/:id', requireAuth, (req, res) => {
    if (!adminOnly(req, res)) return;
    const id = String(req.params.id || '');
    const row = db.prepare("SELECT id, name, ding_userid FROM users WHERE id = ? AND type = 'staff'").get(id);
    if (!row) return res.status(404).json({ ok: false, msg: '人员不存在' });
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    log(req.actor.id, 'people.delete', id + ' ' + row.name);
    res.json({ ok: true, fromDing: !!row.ding_userid });
  });

  app.post('/api/admin/people', requireAuth, (req, res) => {
    if (!adminOnly(req, res)) return;
    const v = validate(req.body, null);
    if (v.error) return res.status(400).json({ ok: false, msg: v.error });
    const p = v.patch;
    if (!p.name || !p.mobile) return res.status(400).json({ ok: false, msg: '姓名和手机号必填' });
    if (!p.depts) return res.status(400).json({ ok: false, msg: '至少要挂一个部门' });
    const id = 'M' + Date.now().toString(36).toUpperCase();
    const deptArr = safeArr(p.depts);
    const profile = {
      id, name: p.name, account: p.account, storeId: p.store_id || null,
      storeIds: deptArr.filter((d) => d !== 'HQ'),
      role: p.role || '员工', tier: p.tier || '店员', title: '', type: 'staff', manual: true,
    };
    if (req.body && req.body.admin) profile.admin = true;
    if (req.body && req.body.committee) profile.committee = true;
    db.prepare(
      'INSERT INTO users (id,type,account,pwd_hash,name,enabled,profile,store_id,role,mobile,tier,depts,roles,position) '
      + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(id, 'staff', p.mobile, bcrypt.hashSync(DEFAULT_STORE_PWD, 10), p.name,
      p.enabled === undefined ? 1 : p.enabled, JSON.stringify(profile),
      p.store_id || null, p.role || '员工', p.mobile, p.tier || '店员', p.depts, '[]', p.position || p.tier || '店员');
    log(req.actor.id, 'people.create', id + ' ' + p.name + ' ' + p.mobile);
    res.json({ ok: true, row: rowOut(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  });
}

module.exports = { mount, list, deptOptions, TIERS };
