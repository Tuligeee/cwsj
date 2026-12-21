'use strict';
/* Plan02：HQ 名单从 users 派生、字段映射、停用名单、noNotify。
   使用 DB_PATH 指向的测试库副本；不触网、不发通知。 */
const assert = require('assert');
const Database = require('better-sqlite3');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');

const db = new Database(DB_PATH);
const roster = require('../src/hq_roster');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}

const suffix = Date.now().toString(36).toUpperCase();
const fixtureId = 'HQMIG_' + suffix;
const fixtureAccount = 'hqmig_' + suffix;
const fixtureProfile = {
  id: fixtureId, name: '迁移测试总部', dept: '技术部', title: '旧总部标题',
  noNotify: true, admin: false, committee: false, type: 'hq'
};
db.prepare(
  'INSERT INTO users (id,type,account,pwd_hash,name,enabled,profile,mobile,depts,title,position,tier,role,roles) '
  + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
).run(
  fixtureId, 'staff', fixtureAccount, 'x', '迁移测试总部', 0, JSON.stringify(fixtureProfile),
  '13900000000', '["HQ"]', '钉钉标题', '岗位标题', '总部', '员工', '[]'
);

const active = roster.listHqUsers({ activeOnly: true });
const all = roster.listHqUsers();
const activeIds = new Set(active.map((u) => u.id));
const nonHq = db.prepare(
  "SELECT id FROM users WHERE type='staff' AND enabled=1 AND depts NOT LIKE '%\"HQ\"%' LIMIT 1"
).get();

t('活跃 HQ 名单从 users 派生，包含既有/新增总部账号', () => {
  assert(active.length > 0, 'active HQ empty');
  ['乐洪武', '紫水晶', '张文华', '杨康', '肖尧', '徐成明', '吴松'].forEach((name) => {
    assert(active.some((u) => u.name === name), 'missing active HQ ' + name);
  });
});
t('HQ 派生对象固定 type=staff、enabled 为布尔', () => {
  all.forEach((u) => {
    assert.strictEqual(u.type, 'staff', u.id + ' type');
    assert.strictEqual(typeof u.enabled, 'boolean', u.id + ' enabled');
  });
});
t('activeOnly 过滤停用账号，完整名单保留停用账号', () => {
  assert(!activeIds.has(fixtureId), 'disabled HQ should not be active');
  assert(all.some((u) => u.id === fixtureId), 'disabled HQ should stay in full roster');
});
t('findHqUser 能查停用账号；findHqUser 不把非 HQ 人员算进来', () => {
  const f = roster.findHqUser(fixtureId);
  assert(f && f.id === fixtureId, 'disabled HQ lookup failed');
  if (nonHq) assert.strictEqual(roster.findHqUser(nonHq.id), null, 'non-HQ must not be found');
});
t('findStaffUser 能查非 HQ 的 staff 账号', () => {
  assert(nonHq, 'no non-HQ staff fixture in DB');
  const u = roster.findStaffUser(nonHq.id);
  assert(u && u.id === nonHq.id, 'findStaffUser failed: ' + nonHq.id);
});
t('profile.title 优先，dept 为空默认总部', () => {
  const f = roster.findHqUser(fixtureId);
  assert.strictEqual(f.title, '旧总部标题', 'profile.title should win');
  assert.strictEqual(f.dept, '技术部', 'dept mapping');
  const lhw = all.find((u) => u.name === '乐洪武');
  assert(lhw, '乐洪武 missing');
  assert.strictEqual(lhw.dept, '总部', 'empty profile.dept should default 总部');
});
t('Boss 旧标题不因 users.title=0 丢失', () => {
  const andy = roster.findHqUser('HQ19');
  assert(andy, 'Andy missing');
  assert.strictEqual(andy.title, 'Boss', 'Andy title');
});
t('noNotify 从 users.profile 读取', () => {
  assert.strictEqual(roster.findHqUser('HQ19').noNotify, true, 'Andy noNotify');
  assert.strictEqual(roster.isNoNotify('HQ19'), true, 'isNoNotify Andy');
  assert.strictEqual(roster.findHqUser(fixtureId).noNotify, true, 'fixture noNotify');
  assert.strictEqual(roster.isNoNotify('HQ01'), false, 'HQ01 noNotify default false');
});
t('admin / committee 映射来自 profile', () => {
  const hq02 = roster.findHqUser('HQ02');
  assert(hq02, 'HQ02 missing');
  assert.strictEqual(hq02.admin, true, 'HQ02 admin');
  assert.strictEqual(hq02.committee, true, 'HQ02 committee');
});
t('停用账号不进入 activeOnly 可选名单', () => {
  assert(active.every((u) => u.enabled === true), 'activeOnly leaked disabled');
});

try { db.prepare('DELETE FROM users WHERE id = ?').run(fixtureId); } catch (e) {}
db.close();
console.log('\nHQ MIGRATION 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
if (fail) console.log(failures.join('\n'));
process.exit(fail ? 1 : 0);
