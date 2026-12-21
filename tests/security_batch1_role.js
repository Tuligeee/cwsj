'use strict';
/* 批次1 P1#18：自动同步每次按 tier 重算 role。使用测试副本，不触网。 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'batch1-role-test-secret';
const assert = require('assert');
const Database = require('better-sqlite3');
const DB_PATH = process.env.DB_PATH;
if (!DB_PATH) throw new Error('DB_PATH required');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}

let raw = new Database(DB_PATH);
raw.pragma('busy_timeout = 5000');
const sqlBase =
  "SELECT u.id, u.name, u.tier, u.ding_userid FROM users u " +
  "JOIN ding_people p ON p.userid = u.ding_userid AND COALESCE(p.active,1)=1 " +
  "WHERE u.type='staff' AND u.enabled=1 AND COALESCE(u.ding_userid,'') <> '' ";
/* 门店分支取非店长档，总部分支单独取，避免只测到 HQ 一个分支。 */
const storeCandidates = raw.prepare(sqlBase + "AND u.tier IN ('管理组','技术','店员') LIMIT 3").all();
const hqCandidates = raw.prepare(sqlBase + "AND u.tier='总部' LIMIT 3").all();
if (!storeCandidates.length || !hqCandidates.length) {
  console.error('role sync test needs both store and HQ candidates; store=' + storeCandidates.length + ' hq=' + hqCandidates.length);
  process.exit(2);
}
const candidates = storeCandidates.concat(hqCandidates);

/* 先制造明显错误：把这些人的 role 全部改成店长。 */
const setRole = raw.prepare('UPDATE users SET role = ? WHERE id = ?');
candidates.forEach((u) => setRole.run('店长', u.id));
raw.close();

const staff = require('../src/staff');
staff.provision({});
const auth = require('../src/auth');

raw = new Database(DB_PATH, { readonly: true });
const expected = { 店长: '店长', 管理组: '管理组', 技术: '员工', 店员: '员工', 总部: '员工' };
for (const old of candidates) {
  const now = raw.prepare('SELECT id, name, tier, role, profile FROM users WHERE id = ?').get(old.id);
  t('role 随 tier 同步：' + old.name + ' (' + old.tier + ')', () => {
    assert(now, 'missing user ' + old.id);
    assert.strictEqual(now.role, expected[now.tier] || '员工', JSON.stringify(now));
    let p = {};
    try { p = JSON.parse(now.profile || '{}'); } catch (e) {}
    assert.strictEqual(p.role, now.role, 'profile.role drift ' + JSON.stringify(p.role));
    assert.strictEqual(p.tier, now.tier, 'profile.tier drift ' + JSON.stringify(p.tier));
  });
  t('降级/角色修正后不再具备店长门店身份：' + old.name, () => {
    const actor = auth.loadActor(now.id);
    assert(actor, 'actor missing');
    assert.strictEqual(actor.isStore, false, JSON.stringify({ tier: actor.tier, role: actor.role, isStore: actor.isStore, isHq: actor.isHq }));
  });
}
raw.close();
console.log('\nBATCH1 ROLE 通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
if (fail) console.log(failures.join('\n'));
process.exit(fail ? 1 : 0);
