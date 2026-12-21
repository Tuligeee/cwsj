'use strict';
/* 批次1 F1 纯单测：登录失败限速。无需数据库/网络。 */
process.env.LOGIN_MAX_FAILS = '5';
process.env.LOGIN_FAIL_WINDOW_MS = '1200';
process.env.LOGIN_LOCK_MS = '1000';
const guard = require('../src/login_guard');

let pass = 0, fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log('PASS ' + name);
  } catch (e) {
    fail++;
    console.log('FAIL ' + name + ' → ' + e.message);
  }
}
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg || '') + ' expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}

t('初始不锁定', () => {
  guard.reset();
  eq(guard.check('13800000000').locked, false);
});

t('前4次失败不锁，第5次锁定，账号归一化', () => {
  guard.reset();
  for (let i = 1; i <= 4; i++) eq(guard.fail('13800000000').locked, false, 'fail #' + i);
  eq(guard.check('13800000000').locked, false);
  eq(guard.fail(' 13800000000 ').locked, true);
  const c = guard.check('13800000000');
  eq(c.locked, true);
  if (!(c.retryAfter >= 1)) throw new Error('retryAfter missing');
});

t('不同账号互不影响', () => {
  guard.reset();
  for (let i = 0; i < 5; i++) guard.fail('13800000003');
  eq(guard.check('13800000003').locked, true);
  eq(guard.check('13800000004').locked, false);
});

t('成功登录清零计数', () => {
  guard.reset();
  for (let i = 0; i < 4; i++) guard.fail('13800000001');
  guard.success('13800000001');
  eq(guard.check('13800000001').locked, false);
  eq(guard.fail('13800000001').fails, 1);
});

(async () => {
  guard.reset();
  for (let i = 0; i < 5; i++) guard.fail('13800000005');
  eq(guard.check('13800000005').locked, true);
  await new Promise((r) => setTimeout(r, 1100));
  t('锁定过期后恢复', () => eq(guard.check('13800000005').locked, false));

  guard.reset();
  for (let i = 0; i < 4; i++) guard.fail('13800000006');
  await new Promise((r) => setTimeout(r, 1300));
  t('失败窗口过期后计数重置', () => eq(guard.fail('13800000006').fails, 1));

  console.log('\n通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
