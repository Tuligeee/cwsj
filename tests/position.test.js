'use strict';
/* =========================================================
   position.test.js — 职位档位纯函数单测（2026-12-10）
   跑法：node tests/position.test.js
   不碰数据库、不连钉钉：只验「角色 → 档位」「职务兜底」「设备号识别」。
   用例取自钉钉真实数据（263 人里挑的典型），不是编的。
   ========================================================= */
const p = require('../src/position');
const { TIER } = p;

let pass = 0;
let fail = 0;
const rows = [];
function t(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; rows.push(['PASS', name, '']); }
  else { fail++; rows.push(['FAIL', name, '实际=' + JSON.stringify(got) + ' 期望=' + JSON.stringify(want)]); }
}
const tier = (roles, title) => p.tierOfUser({ roles, title });

/* ---------- 真实人物：钉钉角色 → 档位 ---------- */
t('张文华：主管+店总/店长 → 店长（主管是标记不是职务）', tier(['主管', '店总/店长'], '店长'), TIER.BOSS);
t('陈方：主管+店总/店长 → 店长（但职务写的是储备店长）', tier(['主管', '店总/店长'], '储备店长'), TIER.BOSS);
t('李康：店助+门店财务专员 → 管理组', tier(['店助', '门店财务专员'], '店助'), TIER.MGMT);
t('徐诗瑶：店助+储备店长 → 管理组', tier(['店助', '储备店长'], '储备店长'), TIER.MGMT);
t('杨康：区域技术经理 → 技术', tier(['区域技术经理'], '区域技术经理'), TIER.TECH);
t('徐成明：门店技术主管+区域技术经理 → 技术', tier(['门店技术主管', '区域技术经理'], '技术主管兼区域技术经理'), TIER.TECH);
t('施运明：职务保洁、角色游乐教练 → 角色优先，店员', tier(['游乐教练'], '保洁'), TIER.STAFF);
t('孙建峰：主管理员+主管+运营总监 → 总部', tier(['主管理员', '主管', '运营总监'], '运营总监'), TIER.HQ);
t('王海缘：技术经理（总部技术负责人）→ 总部，不是门店技术', tier(['技术经理'], '技术经理'), TIER.HQ);
t('Caly：子管理员+主管+管理层 → 总部', tier(['子管理员', '主管', '管理层'], ''), TIER.HQ);
t('项目组编剧 → 不入', tier(['编剧'], '编剧'), TIER.NONE);
t('项目组组员 → 不入', tier(['组员'], ''), TIER.NONE);

/* ---------- 多角色取最高 ---------- */
t('店长+技术 → 店长', tier(['店总/店长', '技术员'], ''), TIER.BOSS);
t('管理组+技术 → 管理组', tier(['店助', '技术员'], ''), TIER.MGMT);
t('技术+店员 → 技术', tier(['技术员', '游乐教练'], ''), TIER.TECH);

/* ---------- 没有角色时的职务兜底 ---------- */
t('无角色、职务保洁 → 店员', tier([], '保洁'), TIER.STAFF);
t('无角色、职务店长 → 店长', tier([], '店长'), TIER.BOSS);
t('无角色、职务区域技术经理 → 总部（区域算总部，老口径）', tier([], '区域技术经理'), TIER.HQ);
t('无角色、职务储备店长 → 管理组', tier([], '储备店长'), TIER.MGMT);
t('无角色、职务空 → 店员兜底', tier([], ''), TIER.STAFF);

/* ---------- 表外角色：走关键字兜底，且能报出来 ---------- */
t('表外「维修技师」→ 技术（含技术）', p.roleTier('维修技师'), TIER.TECH);
t('表外「店总助理」→ 是关键兜底不到，返回 undefined', p.roleTier('店总助理'), undefined);
const unk = p.tierOfRoles(['不存在的角色']);
t('全判不出时档位兜底为店员', unk.tier, TIER.STAFF);
t('全判不出时进 unmatched，不静默', unk.unmatched, ['不存在的角色']);
t('标记类角色（主管）进 marks，不参与判定', p.tierOfRoles(['主管']).marks, ['主管']);

/* ---------- 设备号 ---------- */
t('工作手机1 → 设备', p.isDeviceAccount('工作手机1', '工作手机'), true);
t('余干店备用机1号 → 设备', p.isDeviceAccount('余干店备用机1号', ''), true);
t('沐影（工作号）→ 设备', p.isDeviceAccount('沐影', '工作号'), true);
t('保洁打卡使用 → 设备', p.isDeviceAccount('保洁打卡使用', '保洁'), true);
t('李康 → 不是设备', p.isDeviceAccount('李康', '店助'), false);

/* ---------- 老板 / 管委会标签 ---------- */
t('Andy 是老板+管委会', p.flagsOf('Andy'), { boss: true, committee: true });
t('Caly 是老板+管委会', p.flagsOf('Caly'), { boss: true, committee: true });
t('孙建峰 只算管委会', p.flagsOf('孙建峰'), { boss: false, committee: true });
t('李康 都不是', p.flagsOf('李康'), { boss: false, committee: false });

/* ---------- 主归属 ---------- */
t('多店取编号最小做主归属', p.pickPrimaryStore(['ST05', 'ST01', 'ST03']), 'ST01');
t('没有门店返回 null', p.pickPrimaryStore([]), null);

/* ---------- 输出 ---------- */
const pad = (s, n) => String(s).padEnd(n, ' ');
rows.forEach((r) => console.log(pad(r[0], 5) + ' ' + r[1] + (r[2] ? '  ← ' + r[2] : '')));
console.log('\n通过 ' + pass + ' / 共 ' + (pass + fail));
process.exit(fail ? 1 : 0);
