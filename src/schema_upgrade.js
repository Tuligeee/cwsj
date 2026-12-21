'use strict';
/* =========================================================
   schema_upgrade.js — 账号体系升级（2026-11-30）
   目标：让"人"能独立于"门店账号"存在，手机号即账号。

   为什么必须重建 users 表：
     SQLite 的 CHECK 约束改不了，原表写死 type IN ('store','hq')，
     不加 'staff' 就插不进任何员工。库只有 45 行，重建是秒级操作。

   幂等：跑第二遍什么都不改。所有步骤包在一个事务里，
        中途失败自动回滚，不会留下半张表。
   ========================================================= */
const { db } = require('./db');

function tableSql(name) {
  const r = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name);
  return r ? String(r.sql || '') : '';
}
function hasTable(name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function hasCol(table, col) {
  try {
    return db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === col);
  } catch (e) { return false; }
}

const USERS_NEW = `CREATE TABLE users_new (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL CHECK (type IN ('store','hq','staff')),
  account     TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pwd_hash    TEXT NOT NULL,
  name        TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  profile     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  store_id    TEXT,
  role        TEXT,
  mobile      TEXT,
  ding_userid TEXT,
  title       TEXT,
  dept_ids    TEXT
)`;

/* ---------- 虚拟「总部」部门（2026-12-10） ----------
   总部在钉钉里不是部门（人员散在运营联盟/项目部），但账号模型要求「部门」可切换，
   所以平台侧建一个固定的 HQ 部门：总部人员挂它，切换器里显示「总部」。 */
function ensureHqDept() {
  const has = db.prepare("SELECT 1 FROM dept WHERE dept_id='HQ'").get();
  if (has) return { changed: false };
  db.prepare("INSERT INTO dept (dept_id,parent_id,name,kind,store_id,active,updated_at) VALUES ('HQ',NULL,'总部','hq',NULL,1,?)")
    .run(new Date().toISOString());
  return { changed: true };
}

/* ---------- position / user_position：钉钉角色镜像，人员档位来源（2026-12-10） ---------- */
function ensurePosition() {
  let changed = false;
  if (!hasTable('position')) {
    db.exec(`
      CREATE TABLE position (
        role_id      TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        group_name   TEXT,
        tier         TEXT,            -- 店长/管理组/技术/店员/总部/不入；NULL=身份标记
        member_count INTEGER,
        active       INTEGER NOT NULL DEFAULT 1,
        updated_at   TEXT
      );
      CREATE TABLE user_position (
        user_id   TEXT NOT NULL,
        role_id   TEXT NOT NULL,
        role_name TEXT,
        PRIMARY KEY (user_id, role_id)
      );
      CREATE INDEX ix_user_position_role ON user_position(role_id);
      /* 钉钉成员 id 维度的角色归属：人还没建号时也能先存，建号时直接取 */
      CREATE TABLE role_member (
        ding_userid TEXT NOT NULL,
        role_id     TEXT NOT NULL,
        role_name   TEXT,
        PRIMARY KEY (ding_userid, role_id)
      );
      CREATE INDEX ix_role_member_role ON role_member(role_id);
    `);
    changed = true;
  }
  /* users 增列：档位、多部门、角色名（冗余一份，列表页不用连表）
     2026-12-21 批次1 F4：token_version 用于改密/重置后吊销旧 JWT。 */
  [['tier', 'TEXT'], ['depts', 'TEXT'], ['roles', 'TEXT'], ['position', 'TEXT'], ['token_version', 'INTEGER NOT NULL DEFAULT 0']].forEach(([col, type]) => {
    if (!hasCol('users', col)) { db.exec('ALTER TABLE users ADD COLUMN ' + col + ' ' + type); changed = true; }
  });
  return { changed };
}

/* ---------- users：加 staff 类型与人员字段 ---------- */
function upgradeUsers() {
  const sql = tableSql('users');
  if (!sql) return { changed: false, reason: 'no users table' };
  const needType = !/staff/.test(sql);
  const needCols = !hasCol('users', 'store_id');
  if (!needType && !needCols) return { changed: false };

  const oldCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const pick = (c) => (oldCols.includes(c) ? c : 'NULL');

  const tx = db.transaction(() => {
    /* 顺序不能错：新建表叫 users_new，先把老表改名腾出 users 这个名字，
       灌完数据再把 users_new 改名回 users。直接 INSERT INTO users 会报 no such table。 */
    db.exec('ALTER TABLE users RENAME TO users_old');
    db.exec(USERS_NEW);
    db.exec(
      'INSERT INTO users_new (id,type,account,pwd_hash,name,enabled,profile,created_at,'
      + 'store_id,role,mobile,ding_userid,title,dept_ids) '
      + 'SELECT id,type,account,pwd_hash,name,enabled,profile,' + pick('created_at') + ','
      + 'NULL,NULL,' + pick('mobile') + ',' + pick('ding_userid') + ',' + pick('title') + ',NULL '
      + 'FROM users_old'
    );
    db.exec('DROP TABLE users_old');
    db.exec('ALTER TABLE users_new RENAME TO users');
  });
  tx();
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_users_mobile ON users(mobile) WHERE mobile IS NOT NULL');
  db.exec('CREATE INDEX IF NOT EXISTS ix_users_store ON users(store_id)');
  db.exec('CREATE INDEX IF NOT EXISTS ix_users_ding ON users(ding_userid)');
  return { changed: true };
}

/* ---------- dept：钉钉部门树镜像 ---------- */
function ensureDept() {
  if (hasTable('dept')) return { changed: false };
  db.exec(`
    CREATE TABLE dept (
      dept_id      TEXT PRIMARY KEY,
      parent_id    TEXT,
      name         TEXT NOT NULL,
      kind         TEXT,            -- group / region / store / function / project
      store_id     TEXT,            -- 门店部门 → STxx
      manager_ding TEXT,            -- 钉钉部门主管 userid（仅核对用）
      member_count INTEGER,
      active       INTEGER NOT NULL DEFAULT 1,
      updated_at   TEXT
    );
    CREATE INDEX ix_dept_parent ON dept(parent_id);
    CREATE INDEX ix_dept_store  ON dept(store_id);
  `);
  return { changed: true };
}

/* ---------- ding_people：补手机号 / 部门 id / 停用标记 ---------- */
function upgradeDingPeople() {
  if (!hasTable('ding_people')) return { changed: false, reason: 'no ding_people' };
  const add = [];
  if (!hasCol('ding_people', 'mobile')) add.push('ALTER TABLE ding_people ADD COLUMN mobile TEXT');
  if (!hasCol('ding_people', 'dept_ids')) add.push('ALTER TABLE ding_people ADD COLUMN dept_ids TEXT');
  if (!hasCol('ding_people', 'active')) add.push('ALTER TABLE ding_people ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
  add.forEach((s) => db.exec(s));
  return { changed: add.length > 0 };
}

/* ---------- stores：补钉钉部门 id ---------- */
function upgradeStores() {
  if (!hasTable('stores') || hasCol('stores', 'ding_dept_id')) return { changed: false };
  db.exec('ALTER TABLE stores ADD COLUMN ding_dept_id TEXT');
  return { changed: true };
}

function ensure() {
  const out = {};
  try {
    out.users = upgradeUsers();
    out.position = ensurePosition();
    out.dept = ensureDept();
    out.hqDept = ensureHqDept();
    out.dingPeople = upgradeDingPeople();
    out.stores = upgradeStores();
  } catch (e) {
    console.error('[schema_upgrade] 失败：', e.message);
    throw e;
  }
  const changed = Object.keys(out).some((k) => out[k] && out[k].changed);
  if (changed) console.log('[schema_upgrade] 已升级：', JSON.stringify(out));
  return out;
}

module.exports = { ensure, upgradeUsers, ensurePosition, ensureHqDept, ensureDept, upgradeDingPeople, upgradeStores, hasCol };
