'use strict';
/* =========================================================
   hq_roster.js — 总部人员：唯一数据源是 users
   口径：type='staff' 且部门数组含 HQ；停用账号保留，供历史记录和名称解析，
   下拉/派发等可选人再按 activeOnly 过滤。
   ========================================================= */
const { db } = require('./db');

function safeArr(v) {
  if (Array.isArray(v)) return v.map(String);
  try {
    const a = JSON.parse(v || '[]');
    return Array.isArray(a) ? a.map(String) : [];
  } catch (e) { return []; }
}

function profileOf(row) {
  try { return JSON.parse((row && row.profile) || '{}') || {}; } catch (e) { return {}; }
}

function pickTitle(row, prof) {
  /* 旧总部档案的显示标题在 profile.title；users.title 是钉钉职务，个别账号是 "0"。
     仍把 users.title/position 作为新账号的兜底，避免丢掉同步来的标题。 */
  const vals = [prof.title, row.title, row.position];
  for (const v of vals) {
    const s = String(v || '').trim();
    if (s) return s;
  }
  return '';
}

function derive(row) {
  const prof = profileOf(row);
  return {
    id: row.id,
    name: row.name || '',
    account: row.account || '',
    enabled: !!row.enabled,
    dept: String(prof.dept || '').trim() || '总部',
    title: pickTitle(row, prof),
    committee: !!prof.committee,
    admin: !!prof.admin,
    noNotify: prof.noNotify === true,
    dingUserId: String(row.ding_userid || ''),
    phone: String(row.mobile || ''),
    type: 'staff',
    depts: safeArr(row.depts),
    hiddenContacts: !!prof.hiddenContacts,
  };
}

function isHqRow(row) {
  return !!(row && row.type === 'staff' && safeArr(row.depts).includes('HQ'));
}

function listHqUsers(opts) {
  const activeOnly = !!(opts && opts.activeOnly);
  const rows = db.prepare(
    "SELECT id,type,name,account,enabled,depts,title,position,profile,ding_userid,mobile FROM users WHERE type='staff' ORDER BY id"
  ).all();
  return rows
    .filter(isHqRow)
    .filter((row) => !activeOnly || !!row.enabled)
    .map(derive);
}

function findHqUser(id) {
  const key = String(id || '');
  if (!key) return null;
  const row = db.prepare(
    "SELECT id,type,name,account,enabled,depts,title,position,profile,ding_userid,mobile FROM users WHERE id = ? AND type='staff'"
  ).get(key);
  return isHqRow(row) ? derive(row) : null;
}

function findStaffUser(id) {
  const key = String(id || '');
  if (!key) return null;
  const row = db.prepare(
    "SELECT id,type,name,account,enabled,depts,title,position,profile,ding_userid,mobile FROM users WHERE id = ? AND type='staff'"
  ).get(key);
  return row ? derive(row) : null;
}

function isNoNotify(id) {
  const key = String(id || '');
  if (!key) return false;
  const row = db.prepare('SELECT profile FROM users WHERE id = ?').get(key);
  return profileOf(row).noNotify === true;
}

module.exports = { listHqUsers, findHqUser, findStaffUser, isNoNotify };
