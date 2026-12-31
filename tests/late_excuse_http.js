'use strict';
/* 逾期理由 → 任务发布人审批：隔离库 HTTP 集成测试。
   不在正式库、不在共享测试库跑：由外层脚本复制一份临时数据目录并另起端口。
   运行示例：
     DB_PATH=/tmp/it/data/cwsj.db DATA_DIR=/tmp/it/data BASE_URL=http://127.0.0.1:8895 \
       NOTIFY_OFF=1 TZ=Asia/Shanghai node tests/late_excuse_http.js
   覆盖：权限、三态、原记录不可改写、重新提交旧批准失效、通知/收件箱、脱敏、拆表镜像。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const BASE = String(process.env.BASE_URL || 'http://127.0.0.1:8895').replace(/\/$/, '');
if (!process.env.DB_PATH) throw new Error('DB_PATH required (isolated database)');
const S = require('../src/db');
const auth = require('../src/auth');
const hqRoster = require('../src/hq_roster');
const notify = require('../src/notify');
const split = require('../src/split');
const db = S.db;
db.pragma('busy_timeout = 5000');

let pass = 0, fail = 0;
const failures = [];
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.log('FAIL ' + name + ' → ' + (e && e.message)); }
}
async function req(method, urlPath, body, token, mode) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (mode) headers['X-CWSJ-Store'] = mode;
  const r = await fetch(BASE + urlPath, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { status: r.status, body: data };
}
const rawState = () => S.getState().state;
const recOf = (taskId, storeId) => (rawState().records || []).find((r) => r.taskId === taskId && r.storeId === storeId);
const rawRows = (taskId) => db.prepare('SELECT * FROM task_records WHERE task_id = ?').all(taskId);
const inboxRows = async (token) => {
  const r = await req('GET', '/api/inbox?limit=200', undefined, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return (r.body && r.body.rows) || [];
};
const bootstrap = async (token, mode) => {
  const r = await req('GET', '/api/bootstrap', undefined, token, mode);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body && { msg: r.body.msg }));
  return r.body;
};

(async () => {
  /* ---------- 账号与测试数据（全部只在隔离副本里） ---------- */
  const hqs = hqRoster.listHqUsers({ activeOnly: true });
  const pub = hqs.find((u) => !u.admin && !u.committee) || hqs.find((u) => !u.admin) || hqs[0];
  const plainOther = hqs.find((u) => u.id !== pub.id && !u.admin);
  const adminOther = hqs.find((u) => u.id !== pub.id && u.admin);
  assert(pub && plainOther && adminOther, '隔离库需要发布人、普通总部、管理员三类账号');
  const adminsOrCommittee = hqs.filter((u) => u.id !== pub.id && (u.admin || u.committee));
  assert(adminsOrCommittee.length > 0, '需要非发布人的管理员/委员账号用于越权校验');

  const storeUsers = [];
  for (const row of db.prepare("SELECT id,name,type,enabled,role,tier,depts,store_id FROM users WHERE enabled=1 AND type='staff'").all()) {
    let depts = [];
    try { depts = JSON.parse(row.depts || '[]'); } catch (e) {}
    const pure = depts.filter((x) => x && x !== 'HQ');
    if (!depts.includes('HQ') && pure.length) storeUsers.push(Object.assign({}, row, { pure }));
  }
  const store = storeUsers.find((u) => u.tier === '店长' || u.tier === '管理组' || u.role === '店长' || u.role === '管理组');
  assert(store, '隔离库需要门店人员（店长/管理组）');
  const storeId = store.pure[0];
  assert((rawState().stores || []).some((s) => s.id === storeId), '测试门店 ' + storeId + ' 不在隔离库门店表');

  const pubToken = auth.sign({ id: pub.id, type: 'staff' });
  const plainToken = auth.sign({ id: plainOther.id, type: 'staff' });
  const storeToken = auth.sign({ id: store.id, type: 'staff' });
  const otherTokens = adminsOrCommittee.map((u) => ({ u, token: auth.sign({ id: u.id, type: 'staff' }) }));

  const nowMs = Date.now();
  function makeTask(id, title, deadline, extra) {
    return Object.assign({
      id, title, content: '集成测试专用，勿在生产使用', cycle: 'once', time: '23:59', weekday: 1, monthDay: 1,
      deadline, startDate: '2026-01-01', stopDate: null, status: 'active', priority: 3,
      remindBeforeMin: 120, remindOverdue: true, storeIds: [storeId],
      creatorId: pub.id, creatorName: pub.name, dept: '测试部',
      createdAt: '2026-01-01T00:00:00.000Z', images: [], links: [],
    }, extra || {});
  }
  const T1 = 'T_XC_APPROVE', T2 = 'T_XC_REJECT', T3 = 'T_XC_PLAIN', T4 = 'T_XC_LIMIT',
    T5 = 'T_XC_REVOKE', T6 = 'T_XC_ON', T7 = 'T_XC_SWAP';
  const past = new Date(nowMs - 3600000).toISOString();
  const future = new Date(nowMs + 86400000).toISOString();
  const st0 = S.getState();
  const state = st0.state;
  state.tasks = [
    makeTask(T1, '审批通过后视同按时', past),
    makeTask(T2, '审批驳回仍计逾期', past),
    makeTask(T3, '不填理由按普通逾期', past),
    makeTask(T4, '理由过长被拒', past),
    makeTask(T5, '撤销后申请消失', past),
    makeTask(T6, '按时提交不触发审批', future),
    makeTask(T7, '重交期间旧待审失效', past),
  ];
  state.records = [];
  state.demands = [];
  const saved0 = S.saveState(state, st0.version, 'late-excuse-test');
  assert(saved0.ok, 'fixture save failed: ' + JSON.stringify(saved0));
  split.verifyAndRepair();

  const submit = (taskId, excuseReason, extra) => req('POST', '/api/record/submit',
    Object.assign({ taskId, periodKey: 'once', text: '隔离库集成测试提交内容' }, excuseReason === undefined ? {} : { excuseReason }, extra || {}),
    storeToken, storeId);
  const decide = (taskId, excuseId, decision, token, mode) => req('POST', '/api/record/excuse',
    { taskId, storeId, periodKey: 'once', excuseId, decision }, token || pubToken, mode === undefined ? 'HQ' : mode);
  const latest = (taskId) => {
    const r = recOf(taskId, storeId);
    return r && Array.isArray(r.excuses) && r.excuses.length ? r.excuses[r.excuses.length - 1] : null;
  };
  const clearNotify = () => { db.prepare("DELETE FROM notify_log WHERE entity_id LIKE 'T_XC_%'").run(); db.prepare("DELETE FROM inbox WHERE entity_id LIKE 'T_XC_%'").run(); };
  clearNotify();

  let firstApproval = null;
  let firstSubmittedAt = '';

  await t('逾期提交 + 理由 → 200，生成 pending 申请；原始 late=true', async () => {
    const r = await submit(T1, '总部物料晚到，详见店内签收记录');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const rec = r.body.record;
    assert.strictEqual(rec.late, true);
    assert.strictEqual(rec.excuses.length, 1);
    assert.strictEqual(rec.excuses[0].status, 'pending');
    assert.strictEqual(rec.excuses[0].reason, '总部物料晚到，详见店内签收记录');
    assert.strictEqual(rec.excuses[0].submittedBy, store.id);
    assert.strictEqual(rec.excuses[0].submittedByName, store.name);
    assert(rec.firstSubmittedAt && rec.firstSubmittedAt === rec.doneAt);
    firstSubmittedAt = rec.firstSubmittedAt;
  });

  await t('待审批：只有发布人能审批；管理员/委员/门店一律 403，且记录仍 pending', async () => {
    const eid = latest(T1).id;
    for (const { u, token } of otherTokens) {
      const r = await decide(T1, eid, 'approve', token);
      assert.strictEqual(r.status, 403, u.id + ' 应被拒：' + JSON.stringify(r.body));
      assert(/只有这条任务的发布人/.test(r.body.msg || ''), r.body.msg);
    }
    assert.strictEqual((await decide(T1, eid, 'approve', storeToken, storeId)).status, 403);
    assert.strictEqual((await decide(T1, eid, 'approve', plainToken, 'HQ')).status, 403);
    assert.strictEqual(latest(T1).status, 'pending');
    assert.strictEqual(rawRows(T1)[0].status, 'late', '镜像口径：待审批仍为 late');
  });

  await t('参数校验：非法 decision / 缺 excuseId 400；陈旧 excuseId 409', async () => {
    const eid = latest(T1).id;
    let r = await decide(T1, eid, 'maybe');
    assert.strictEqual(r.status, 400);
    r = await req('POST', '/api/record/excuse', { taskId: T1, storeId, periodKey: 'once', decision: 'approve' }, pubToken, 'HQ');
    assert.strictEqual(r.status, 400);
    r = await decide(T1, 'E_NOT_THE_CURRENT_ID', 'approve');
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.code, 'STALE_EXCUSE');
    assert.strictEqual(latest(T1).status, 'pending');
  });

  await t('理由上限：501 字被 400 拒绝且不产生记录；500 字边界允许', async () => {
    let r = await submit(T4, '字'.repeat(501));
    assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    assert(/最多 500 字/.test(r.body.msg || ''));
    assert(!recOf(T4, storeId), '超长拒绝后不应写入记录');
    r = await submit(T4, '字'.repeat(500));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(latest(T4).reason.length, 500);
  });

  await t('隐私：发布人/提交门店看得到理由；无权重总部只拿到状态、看不到原文', async () => {
    const secretText = '总部物料晚到，详见店内签收记录';
    const bp = await bootstrap(pubToken, 'HQ');
    const pubRec = bp.state.records.find((r) => r.taskId === T1 && r.storeId === storeId);
    assert(pubRec && pubRec.excuses[0].reason === secretText, '发布人应看到原文');
    const bo = await bootstrap(plainToken, 'HQ');
    const otherRec = bo.state.records.find((r) => r.taskId === T1 && r.storeId === storeId);
    assert(otherRec, '普通总部仍拿到统计记录');
    assert.strictEqual(otherRec.late, true);
    assert.strictEqual(otherRec.excuses[0].status, 'pending');
    assert(!('reason' in otherRec.excuses[0]), '无权重总部不应收到理由字段');
    assert(JSON.stringify(otherRec.excuses).indexOf(secretText) < 0);
    const bs = await bootstrap(storeToken, storeId);
    const ownRec = bs.state.records.find((r) => r.taskId === T1 && r.storeId === storeId);
    assert(ownRec && ownRec.excuses[0].reason === secretText, '提交门店应看到自己的申请');
    /* /api/records 同样脱敏 */
    let rr = await req('GET', '/api/records?taskId=' + T1, undefined, plainToken, 'HQ');
    assert.strictEqual(rr.status, 200);
    assert(JSON.stringify(rr.body.records).indexOf(secretText) < 0, '/api/records 泄露了理由原文');
    rr = await req('GET', '/api/records?taskId=' + T1, undefined, pubToken, 'HQ');
    assert(rr.body.records.some((r) => r.excuses && r.excuses[0] && r.excuses[0].reason === secretText));
  });

  await t('统计紧凑接口：原始 late=1 + 审批状态独立一列 pending（不带原文）', async () => {
    const r = await req('GET', '/api/stats/records?days=180', undefined, pubToken, 'HQ');
    assert.strictEqual(r.status, 200);
    const rows = r.body.rows.filter((x) => r.body.t[x[1]] === T1 && r.body.s[x[0]] === storeId);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0][3], 1, '原始晚交事实');
    assert.strictEqual(rows[0][6], 'pending');
    assert(JSON.stringify(r.body).indexOf('总部物料晚到') < 0, '紧凑接口不应带理由原文');
  });

  await t('待审批只提醒发布人（A9，不带理由原文），不发普通 A5；站内信可达', async () => {
    const cands = notify.build(new Date(), { noWrite: true }).filter((x) => x.entityId === T1);
    const a9 = cands.filter((x) => x.scenario === 'A9');
    assert.strictEqual(a9.length, 1, JSON.stringify(cands.map((x) => x.scenario)));
    assert.strictEqual(a9[0].to.id, pub.id);
    assert.strictEqual(a9[0].hash, '#excuses=' + encodeURIComponent(latest(T1).id));
    assert(/待你审批/.test(a9[0].title));
    assert(a9[0].body.indexOf('总部物料晚到') < 0, '钉钉正文不应带可能敏感的理由原文');
    assert(!cands.some((x) => x.scenario === 'A5'), 'pending 应由 A9 提醒，不再重复发 A5');
    notify.scan({ dry: true });
    const ib = await inboxRows(pubToken);
    assert(ib.some((x) => x.scenario === 'A9' && x.entity_id === T1), '发布人站内信应有待审批');
  });

  await t('发布人点通过 → approved；原始 late 与首次提交时间不改写；重复点击 400', async () => {
    const eid = latest(T1).id;
    const r = await decide(T1, eid, 'approve');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.excuse.status, 'approved');
    assert.strictEqual(r.body.excuse.decidedBy, pub.id);
    assert.strictEqual(r.body.excuse.decidedByName, pub.name);
    assert(r.body.excuse.decidedAt);
    const rec = recOf(T1, storeId);
    assert.strictEqual(rec.late, true, '真实晚交仍是 true');
    assert.strictEqual(rec.firstSubmittedAt, firstSubmittedAt);
    assert.strictEqual(latest(T1).status, 'approved');
    firstApproval = Object.assign({}, latest(T1));
    const again = await decide(T1, eid, 'approve');
    assert.strictEqual(again.status, 400);
    assert.strictEqual(again.body.code, 'ALREADY_DECIDED');
    const flip = await decide(T1, eid, 'reject');
    assert.strictEqual(flip.status, 400);
    assert.strictEqual(latest(T1).status, 'approved', '通过后不可被驳回翻案');
  });

  await t('通过后：拆表镜像 status=done，payload 仍保留 late=true/approved；统计列变 approved', async () => {
    const rr = rawRows(T1);
    assert.strictEqual(rr.length, 1);
    assert.strictEqual(rr[0].status, 'done');
    const payload = JSON.parse(rr[0].payload_json);
    assert.strictEqual(payload.late, true);
    assert.strictEqual(payload.excuses[0].status, 'approved');
    const sr = await req('GET', '/api/stats/records?days=180', undefined, pubToken, 'HQ');
    const row = sr.body.rows.filter((x) => sr.body.t[x[1]] === T1 && sr.body.s[x[0]] === storeId)[0];
    assert.strictEqual(row[3], 1);
    assert.strictEqual(row[6], 'approved');
  });

  await t('通过后通知门店（A10）；待审批提醒消失、不再发普通 A5', async () => {
    clearNotify();
    const cands = notify.build(new Date(), { noWrite: true }).filter((x) => x.entityId === T1);
    assert(!cands.some((x) => x.scenario === 'A9'), '已处理不应再提示审批');
    assert(!cands.some((x) => x.scenario === 'A5'), '审批流程不应再补发普通 A5');
    const a10 = cands.filter((x) => x.scenario === 'A10');
    assert.strictEqual(a10.length, 1, JSON.stringify(cands.map((x) => x.scenario)));
    assert(/按正常提交计/.test(a10[0].body));
    const toRow = db.prepare('SELECT id,type FROM users WHERE id = ?').get(a10[0].to.id);
    assert(toRow, '结果收件人必须存在');
    notify.scan({ dry: true });
    const ib = await inboxRows(auth.sign(toRow));
    assert(ib.some((x) => x.scenario === 'A10' && x.entity_id === T1), '门店应收到通过回执');
  });

  await t('发布人点驳回 → rejected；仍按逾期，镜像仍为 late，回执 A11', async () => {
    let r = await submit(T2, '门店忘记提交，申请补交');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const eid = latest(T2).id;
    r = await decide(T2, eid, 'reject');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.excuse.status, 'rejected');
    assert.strictEqual(recOf(T2, storeId).late, true);
    assert.strictEqual(latest(T2).status, 'rejected');
    assert.strictEqual(rawRows(T2)[0].status, 'late');
    const again = await decide(T2, eid, 'approve');
    assert.strictEqual(again.status, 400, '驳回后不可再审批通过');
    assert.strictEqual(again.body.code, 'ALREADY_DECIDED');
    const cands = notify.build(new Date(), { noWrite: true }).filter((x) => x.entityId === T2);
    assert(!cands.some((x) => x.scenario === 'A9' || x.scenario === 'A5'));
    const a11 = cands.filter((x) => x.scenario === 'A11');
    assert.strictEqual(a11.length, 1);
    assert(/按逾期提交计/.test(a11[0].body));
  });

  await t('逾期不填理由 / 纯空白 → 普通逾期，不生成申请、不提示审批', async () => {
    let r = await submit(T3);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.record.late, true);
    assert(!r.body.record.excuses || r.body.record.excuses.length === 0);
    assert(!notify.build(new Date(), { noWrite: true }).some((x) => x.entityId === T3 && x.scenario === 'A9'));
    r = await submit(T3, '   \n  ', undefined);
    assert.strictEqual(r.status, 200);
    assert(!recOf(T3, storeId).excuses || recOf(T3, storeId).excuses.length === 0);
    assert.strictEqual(rawRows(T3)[0].status, 'late');
  });

  await t('按时提交即使带了理由也不生成申请（只对逾期生效）', async () => {
    const r = await submit(T6, '按时但顺便写个理由不应触发审批');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.record.late, false);
    assert(!r.body.record.excuses || r.body.record.excuses.length === 0);
    assert.strictEqual(rawRows(T6)[0].status, 'done');
    assert(!notify.build(new Date(), { noWrite: true }).some((x) => x.entityId === T6 && x.scenario === 'A9'));
  });

  await t('修改提交＝新版本：旧批准 superseded（保留原审批时间），新 pending 重新待审，首次提交时间不变', async () => {
    assert.strictEqual(latest(T1).status, 'approved');
    const r = await submit(T1, '补充了新凭证，重新申请审批', { text: '修改后的完成内容' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const rec = recOf(T1, storeId);
    assert.strictEqual(rec.excuses.length, 2);
    assert.strictEqual(rec.excuses[0].status, 'superseded');
    assert.strictEqual(rec.excuses[0].supersededFrom, 'approved');
    assert.strictEqual(rec.excuses[0].decidedAt, firstApproval.decidedAt, '原审批时间保留');
    assert.strictEqual(rec.excuses[1].status, 'pending');
    assert.strictEqual(rec.excuses[1].reason, '补充了新凭证，重新申请审批');
    assert.strictEqual(rec.firstSubmittedAt, firstSubmittedAt);
    assert(rec.doneAt !== firstSubmittedAt, '最近提交时间已更新');
    assert.strictEqual(rec.late, true);
    assert.strictEqual(rawRows(T1)[0].status, 'late');
    assert(!notify.build(new Date(), { noWrite: true }).some((x) => x.entityId === T1 && x.scenario === 'A5'));
  });

  await t('旧批准不能用于新提交；用旧 id 点通过 409，新 pending id 才可审批', async () => {
    const oldId = firstApproval.id;
    const newId = latest(T1).id;
    assert.notStrictEqual(oldId, newId);
    let r = await decide(T1, oldId, 'approve');
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.code, 'STALE_EXCUSE');
    assert.strictEqual(latest(T1).status, 'pending');
    r = await decide(T1, newId, 'approve');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(latest(T1).status, 'approved');
    assert.strictEqual(rawRows(T1)[0].status, 'done');
  });

  await t('已批准后再次修改且清空理由 → 旧批准归档、无新申请、恢复按逾期', async () => {
    const r = await submit(T1, '', { text: '又修改了一次，这次不申请延期' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const rec = recOf(T1, storeId);
    assert.strictEqual(rec.excuses.length, 2, '不新增空理由申请，只归档旧批准');
    assert.strictEqual(rec.excuses[1].status, 'superseded');
    assert.strictEqual(rec.excuses[1].supersededFrom, 'approved');
    assert.strictEqual(rec.firstSubmittedAt, firstSubmittedAt);
    assert.strictEqual(rawRows(T1)[0].status, 'late');
    assert(!notify.build(new Date(), { noWrite: true }).some((x) => x.entityId === T1 && x.scenario === 'A9'));
  });

  await t('待审中重新提交：旧 pending 被 superseded，不能审旧申请；新 pending 可审', async () => {
    let r = await submit(T7, '第一次理由：等待总部确认');
    assert.strictEqual(r.status, 200);
    const oldId = latest(T7).id;
    r = await submit(T7, '第二次理由：修正了说明');
    assert.strictEqual(r.status, 200);
    const rec = recOf(T7, storeId);
    assert.strictEqual(rec.excuses.length, 2);
    assert.strictEqual(rec.excuses[0].status, 'superseded');
    assert.strictEqual(rec.excuses[0].supersededFrom, 'pending');
    assert.strictEqual(rec.excuses[1].status, 'pending');
    const stale = await decide(T7, oldId, 'approve');
    assert.strictEqual(stale.status, 409);
    const ok = await decide(T7, rec.excuses[1].id, 'reject');
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(latest(T7).status, 'rejected');
  });

  await t('撤销提交：记录连同待审申请一并移除，旧申请不可再审批、不再出现 A9', async () => {
    let r = await submit(T5, '待审批期间门店撤销');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const eid = latest(T5).id;
    r = await req('POST', '/api/record/revoke', { taskId: T5, periodKey: 'once' }, storeToken, storeId);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert(!recOf(T5, storeId));
    const late = await decide(T5, eid, 'approve');
    assert.strictEqual(late.status, 404);
    assert(!notify.build(new Date(), { noWrite: true }).some((x) => x.entityId === T5 && x.scenario === 'A9'));
  });

  await t('接口确实落库：重开数据库仍读到审批结果和原始事实', async () => {
    S.db.close();
    const Database = require('better-sqlite3');
    const db2 = new Database(process.env.DB_PATH, { readonly: true });
    const row = db2.prepare("SELECT payload_json,status FROM task_records WHERE task_id=?").get(T1);
    const p = JSON.parse(row.payload_json);
    assert.strictEqual(p.late, true);
    assert.strictEqual(p.excuses[0].status, 'superseded');
    assert.strictEqual(p.excuses[1].status, 'superseded');
    assert.strictEqual(row.status, 'late');
    const t2 = JSON.parse(db2.prepare("SELECT payload_json FROM task_records WHERE task_id=?").get(T2).payload_json);
    assert.strictEqual(t2.excuses[0].status, 'rejected');
    assert.strictEqual(t2.excuses[0].decidedBy, pub.id);
    db2.close();
  });

  console.log('\n通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + (pass + fail));
  if (fail) console.log(failures.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
