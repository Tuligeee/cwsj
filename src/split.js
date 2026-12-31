'use strict';
/* 拆表读写层（2026-10-30，仅测试环境启用）
   readState()      : 从各表拼回前端熟悉的结构（tasks/demands/records/contacts/stores + 配置）
   syncToTables()   : 把整份 state 同步回各表（写路径仍走 state_doc，这里做镜像）
   tableCounts()    : 核对用，返回各表条数 */

const path = require('path');
const S = require(path.join(__dirname, 'db.js'));
const db = S.db;
const timeliness = require('./timeliness');

const DDL = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT, cycle TEXT, status TEXT, dept TEXT, creator_id TEXT,
  start_date TEXT, stop_date TEXT, deadline TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, payload_json TEXT);
CREATE TABLE IF NOT EXISTS demands (
  id TEXT PRIMARY KEY, code TEXT, store_id TEXT, title TEXT, status TEXT, assign_to TEXT,
  archived_at TEXT, deleted_at TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT);
CREATE TABLE IF NOT EXISTS task_records (
  id TEXT PRIMARY KEY, task_id TEXT, store_id TEXT, occ_key TEXT, status TEXT,
  submitted_at TEXT, updated_at TEXT, payload_json TEXT);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY, name TEXT, dept TEXT, phone TEXT, title TEXT,
  updated_at TEXT, deleted_at TEXT, payload_json TEXT);
CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY, name TEXT, city TEXT, region_id TEXT, account TEXT, updated_at TEXT, payload_json TEXT);
CREATE TABLE IF NOT EXISTS config_kv (k TEXT PRIMARY KEY, v_json TEXT, updated_at TEXT);
`;

function ensureSchema() { db.exec(DDL); }

function hasTables() {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'").get();
  if (!row) return false;
  return db.prepare('SELECT COUNT(*) c FROM tasks').get().c > 0;
}

function getConfig(k, fallback) {
  const row = db.prepare('SELECT v_json FROM config_kv WHERE k = ?').get(k);
  if (!row) return fallback;
  try { return JSON.parse(row.v_json); } catch (e) { return fallback; }
}

/* 从表拼回原结构；payload_json 里存了完整对象，优先用它，保证字段不丢 */
function readState() {
  ensureSchema();
  const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };

  const tasks = db.prepare('SELECT payload_json FROM tasks ORDER BY created_at DESC').all()
    .map(r => parse(r.payload_json)).filter(Boolean);
  const demands = db.prepare('SELECT payload_json FROM demands ORDER BY created_at DESC').all()
    .map(r => parse(r.payload_json)).filter(Boolean);
  const records = db.prepare('SELECT payload_json FROM task_records').all()
    .map(r => parse(r.payload_json)).filter(Boolean);
  const contacts = db.prepare('SELECT payload_json FROM contacts ORDER BY name').all()
    .map(r => parse(r.payload_json)).filter(Boolean);
  const stores = db.prepare('SELECT payload_json FROM stores ORDER BY id').all()
    .map(r => parse(r.payload_json)).filter(Boolean);

  return {
    tasks: tasks,
    demands: demands,
    records: records,
    contacts: contacts,
    stores: stores,
    regions: getConfig('regions', []),
    departments: getConfig('departments', []),
    hq: getConfig('hq', []),
    assessCfg: getConfig('assessCfg', null),
  };
}

function upsert(table, cols, row) {
  const ph = cols.map(() => '?').join(',');
  const set = cols.filter(c => c !== 'id').map(c => c + '=excluded.' + c).join(',');
  db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${ph})
              ON CONFLICT(id) DO UPDATE SET ${set}`)
    .run(...cols.map(c => row[c] === undefined ? null : row[c]));
}

/* 整份同步：与 state 完全一致；记录表按差异 upsert，避免每次提交重写全部记录。
   opts.inTx=true 时复用外层事务（db.saveState 已把 state_doc 与镜像放进同一事务）。 */
function syncToTables(state, opts) {
  ensureSchema();
  const now = new Date().toISOString();
  const run = () => {
    const tasks = state.tasks || [];
    const ids = tasks.map(t => t.id);
    if (ids.length) {
      db.prepare(`DELETE FROM tasks WHERE id NOT IN (${ids.map(() => '?').join(',')})`).run(...ids);
    } else {
      db.prepare('DELETE FROM tasks').run();
    }
    tasks.forEach(t => upsert('tasks',
      ['id', 'title', 'cycle', 'status', 'dept', 'creator_id', 'start_date', 'stop_date', 'deadline', 'created_at', 'updated_at', 'deleted_at', 'payload_json'],
      {
        id: t.id, title: t.title, cycle: t.cycle, status: t.status, dept: t.dept,
        creator_id: t.creatorId, start_date: t.startDate || null, stop_date: t.stopDate || null,
        deadline: t.deadline || null, created_at: t.createdAt || null,
        updated_at: t.updatedAt || now, deleted_at: t.deletedAt || null,
        payload_json: JSON.stringify(t),
      }));

    const demands = state.demands || [];
    const dids = demands.map(d => d.id);
    if (dids.length) {
      db.prepare(`DELETE FROM demands WHERE id NOT IN (${dids.map(() => '?').join(',')})`).run(...dids);
    } else {
      db.prepare('DELETE FROM demands').run();
    }
    demands.forEach(d => upsert('demands',
      ['id', 'code', 'store_id', 'title', 'status', 'assign_to', 'archived_at', 'deleted_at', 'created_at', 'updated_at', 'payload_json'],
      {
        id: d.id, code: d.code || null, store_id: d.storeId || null, title: d.title || null,
        status: d.status || null, assign_to: (d.assign && d.assign.toId) || null,
        archived_at: d.archivedAt || null, deleted_at: d.deletedAt || null,
        created_at: d.createdAt || null, updated_at: d.updatedAt || now,
        payload_json: JSON.stringify(d),
      }));

    /* 记录表：按 id 增量同步，避免每次提交整表 DELETE + 万行 upsert。
       payload_json 完全相同且索引列已对齐的记录直接跳过；首轮会把旧镜像的
       occ_key/status/submitted_at 一次性修正。 */
    const records = state.records || [];
    const desired = new Map();
    records.forEach(r => {
      const id = r.id || (r.taskId + '|' + r.storeId + '|' + (r.periodKey || r.key || ''));
      desired.set(id, {
        id, task_id: r.taskId, store_id: r.storeId,
        occ_key: r.periodKey || r.key || null,
        /* 镜像给报表/查询的状态用考核口径：只有当前申请已批准的延期才按正常完成；
           payload_json 保留原始 late 与完整审批轨迹。 */
        status: timeliness.isEffectiveLate(r) ? 'late' : 'done',
        submitted_at: r.doneAt || r.submittedAt || r.at || null,
        updated_at: r.updatedAt || now,
        payload_json: JSON.stringify(r),
      });
    });
    const oldRows = db.prepare('SELECT id,occ_key,status,submitted_at,payload_json FROM task_records').all();
    const oldMap = new Map(oldRows.map(x => [x.id, x]));
    const missing = [];
    oldRows.forEach(x => { if (!desired.has(x.id)) missing.push(x.id); });
    for (let i = 0; i < missing.length; i += 400) {
      const chunk = missing.slice(i, i + 400);
      db.prepare(`DELETE FROM task_records WHERE id IN (${chunk.map(() => '?').join(',')})`).run(...chunk);
    }
    const recUpsert = db.prepare(`INSERT INTO task_records
      (id,task_id,store_id,occ_key,status,submitted_at,updated_at,payload_json)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET task_id=excluded.task_id, store_id=excluded.store_id,
        occ_key=excluded.occ_key, status=excluded.status, submitted_at=excluded.submitted_at,
        updated_at=excluded.updated_at, payload_json=excluded.payload_json`);
    desired.forEach(row => {
      const old = oldMap.get(row.id);
      if (old && old.payload_json === row.payload_json && old.occ_key === row.occ_key
        && old.status === row.status && old.submitted_at === row.submitted_at) return;
      recUpsert.run(row.id, row.task_id, row.store_id, row.occ_key, row.status,
        row.submitted_at, row.updated_at, row.payload_json);
    });

    const contacts = state.contacts || [];
    const cids = contacts.map(c => c.id);
    if (cids.length) {
      db.prepare(`DELETE FROM contacts WHERE id NOT IN (${cids.map(() => '?').join(',')})`).run(...cids);
    } else {
      db.prepare('DELETE FROM contacts').run();
    }
    contacts.forEach(c => upsert('contacts',
      ['id', 'name', 'dept', 'phone', 'title', 'updated_at', 'deleted_at', 'payload_json'],
      {
        id: c.id, name: c.name || null, dept: c.dept || null, phone: c.phone || c.tel || null,
        title: c.title || null, updated_at: c.updatedAt || now, deleted_at: c.deletedAt || null,
        payload_json: JSON.stringify(c),
      }));

    const stores = state.stores || [];
    const sids = stores.map(s => s.id);
    if (sids.length) {
      db.prepare(`DELETE FROM stores WHERE id NOT IN (${sids.map(() => '?').join(',')})`).run(...sids);
    } else {
      db.prepare('DELETE FROM stores').run();
    }
    stores.forEach(s => upsert('stores',
      ['id', 'name', 'city', 'region_id', 'account', 'updated_at', 'payload_json'],
      {
        id: s.id, name: s.name || null, city: s.city || null, region_id: s.regionId || null,
        account: s.account || null, updated_at: s.updatedAt || now,
        payload_json: JSON.stringify(s),
      }));

    const kv = {
      assessCfg: state.assessCfg, departments: state.departments, regions: state.regions,
      hq: state.hq, meta: { syncedAt: now },
    };
    Object.keys(kv).forEach(k => {
      db.prepare(`INSERT INTO config_kv (k, v_json, updated_at) VALUES (?,?,?)
                  ON CONFLICT(k) DO UPDATE SET v_json=excluded.v_json, updated_at=excluded.updated_at`)
        .run(k, JSON.stringify(kv[k] === undefined ? null : kv[k]), now);
    });
  };
  if (opts && opts.inTx) run();
  else db.transaction(run)();
}

function tableCounts() {
  ensureSchema();
  const one = (t) => db.prepare('SELECT COUNT(*) c FROM ' + t).get().c;
  return {
    tasks: one('tasks'), demands: one('demands'), records: one('task_records'),
    contacts: one('contacts'), stores: one('stores'), config: one('config_kv'),
  };
}

/** 启动对账：镜像数量/记录索引与 state_doc 不一致时自动重建；state_doc 始终是唯一真相。 */
function verifyAndRepair() {
  ensureSchema();
  const st = S.getState();
  if (!st || !st.state) return { repaired: false, reason: 'no-state' };
  const state = st.state;
  const want = {
    tasks: (state.tasks || []).length, demands: (state.demands || []).length,
    records: (state.records || []).length, contacts: (state.contacts || []).length,
    stores: (state.stores || []).length,
  };
  const have = tableCounts();
  const badOcc = db.prepare('SELECT COUNT(*) c FROM task_records WHERE occ_key IS NULL').get().c;
  const mismatch = ['tasks', 'demands', 'records', 'contacts', 'stores'].some((k) => want[k] !== have[k]);
  if (!mismatch && !(want.records > 0 && badOcc > 0)) return { repaired: false, ...have };
  const why = mismatch ? 'count-mismatch' : 'record-index-null';
  console.log('[cwsj] split 镜像不一致（' + why + '），从 state_doc 重建', JSON.stringify({ want, have, badOcc }));
  db.transaction(() => syncToTables(state, { inTx: true }))();
  return { repaired: true, reason: why, before: have, after: tableCounts() };
}

module.exports = { readState, syncToTables, tableCounts, hasTables, ensureSchema, verifyAndRepair };
