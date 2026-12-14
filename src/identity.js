'use strict';
/* =========================================================
   identity.js — 一钉多身份切换（2026-12-10）
   场景：一个钉钉号绑了多个平台账号（张文华 = 总部管理员 + 南昌一店店长 + 南昌二店店长），
   登录后可以随意切，不用退出重登。

   怎么认人：ding_map 里 ding_userid → 多个 user_id。以「当前账号」为起点找回同一个钉钉号，
   再列出它绑的全部账号（只列 enabled 的）。切换 = 校验目标在自己名下 + 重签 token。
   ========================================================= */
const { db } = require('./db');

function duOf(userId) {
  const r = db.prepare('SELECT ding_userid FROM ding_map WHERE user_id = ?').get(String(userId || ''));
  return r ? String(r.ding_userid || '') : '';
}

function identitiesOf(userId) {
  const du = duOf(userId);
  if (!du) return [];
  return db.prepare(
    'SELECT u.id, u.type, u.name, u.account, u.store_id, u.role, u.tier '
    + 'FROM ding_map m JOIN users u ON u.id = m.user_id '
    + 'WHERE m.ding_userid = ? AND u.enabled = 1 ORDER BY u.type DESC, u.id'
  ).all(du).map((x) => ({ id: x.id, type: x.type, name: x.name, label: label(x) }));
}

function label(row) {
  if (row.type === 'store') return row.name + ' · 门店店长';
  if (row.type === 'hq') return '总部 · ' + (row.name || '');
  return (row.name || '') + (row.tier ? ' · ' + row.tier : '');
}

function mount(app, deps) {
  const sign = deps.sign;
  const requireAuth = deps.requireAuth;
  const log = deps.log || (() => {});

  app.get('/api/me/identities', requireAuth, (req, res) => {
    const rows = identitiesOf(req.actor.id);
    res.json({ ok: true, current: req.actor.id, rows });
  });

  app.post('/api/auth/switch', requireAuth, (req, res) => {
    const id = String((req.body || {}).id || '');
    const list = identitiesOf(req.actor.id);
    const hit = list.find((x) => x.id === id);
    if (!hit) return res.status(403).json({ ok: false, msg: '这个身份不属于当前钉钉号' });
    const token = sign({ id: hit.id, type: hit.type }, { du: duOf(hit.id) });
    log(hit.id, 'identity.switch', (req.actor.id + ' → ' + hit.id));
    res.json({ ok: true, token, id: hit.id, type: hit.type, name: hit.name });
  });
}

module.exports = { mount, identitiesOf, duOf, label };
