/* =========================================================
   server.js — 门店任务管理平台 · 后端
   阶段 1 目标：登录 + 读到同一份数据（多设备共享）
   接口：
     GET  /api/health
     POST /api/login            {account,pwd,role}
     GET  /api/bootstrap        登录后拉取全量数据
     PUT  /api/state            {version,data} 乐观锁
     POST /api/change-password  {oldPwd,newPwd}
   ========================================================= */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const _zlib = require('zlib');
const express = require('express');
const bcrypt = require('bcryptjs');

const {
  db, seedIfEmpty, getState, getStateMeta, saveState, findUserByAccount, findUserById,
  setPassword, log, DB_PATH, DEFAULT_STORE_PWD, listAudit } = require('./db');
const { sign, requireAuth, need } = require('./auth');
const split = require('./split');
const staff = require('./staff');
const dingRoles = require('./ding_roles');
const loginGuard = require('./login_guard');
const passwordVerify = require('./password_verify');
const hqRoster = require('./hq_roster');
const periods = require('./periods');
const timeliness = require('./timeliness');

/* 账号体系升级（2026-11-30）：users 加 staff 类型、建 dept 表、ding_people 补列。
   幂等，跑第二遍不改任何东西。放在这里＝进程启动即完成，不需要手工迁移脚本。 */
require('./schema_upgrade').ensure();

const PORT = Number(process.env.PORT || 8789);
/* 前端静态目录：默认取 cwsj-server/web（与 src 同级）。
   早期版本误写成 '..','..','门店任务管理平台'，解析到不存在目录，首页必 404。 */
const WEB_DIR = process.env.WEB_DIR || path.resolve(__dirname, '..', 'web');
/* 门店实拍图落盘目录，与 SQLite 同盘，备份时整目录带走 */
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.resolve(__dirname, '..', 'data', 'uploads');
/* 🔴 上传接口只返回**不带前缀**的路径（/uploads/xxx）。
   前缀由前端 web/js/api.js 的 `BASE + r.url` 统一拼 —— 只有一处负责，
   本地（BASE=''）与线上（BASE='/cwsj'）都正确。
   2026-10-22 踩过：服务端也拼了 BASE_PATH，结果变成 /cwsj/cwsj/uploads/... → 图片全 404。
   注意：nginx 的 `proxy_pass http://127.0.0.1:8789/`（带尾斜杠）会把 /cwsj/uploads/x 剥成
   /uploads/x，所以后端这里挂 /uploads 就够，不需要知道挂载前缀。 */

const app = express();
app.use(express.json({ limit: '12mb' }));

/* 简单的访问日志（PM2 会收进日志文件） */
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api/')) {
      console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - t0}ms ${req.actor ? req.actor.id : '-'}`);
    }
  });
  next();
});

/* 2026-12-21 进系统慢：域名反代不转发 Accept-Encoding，API JSON 一直没压缩，
   /api/bootstrap 有 3.7MB（9872 条提交记录），手机下载要好几秒。
   前端给自己的 GET 加 _gzip=1 作为显式开关（反代会转发 query），
   同时保留 Accept-Encoding 兼容直连 IP；只压 200 的大 JSON，小响应和错误不动。 */
app.use(function (req, res, next) {
  if (req.method !== 'GET') return next();
  const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  if (req.query._gzip !== '1' && !acceptsGzip) return next();
  const json = res.json.bind(res);
  res.json = function (body) {
    if (res.statusCode !== 200 || res.getHeader('Content-Encoding')) return json(body);
    let raw;
    try { raw = Buffer.from(JSON.stringify(body)); } catch (e) { return json(body); }
    if (raw.length < 2048) return json(body);
    _zlib.gzip(raw, { level: 6 }, function (err, out) {
      if (err || res.headersSent) return json(body);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', String(out.length));
      res.setHeader('Vary', 'Accept-Encoding');
      res.end(out);
    });
    return res;
  };
  next();
});

/* ---------------- 健康检查 ---------------- */
app.get('/api/health', (req, res) => {
  /* 2026-12-22 审计：健康检查只读版本元数据，不再解析整份 3.6MB 状态 JSON；
     也不向未认证请求暴露数据库绝对路径。 */
  const meta = getStateMeta();
  res.json({ ok: true, version: meta ? meta.version : null, updatedAt: meta ? meta.updatedAt : null });
});

/* ---------------- 登录 ---------------- */
/* 不要求前端选身份：账号在库里全局唯一，服务端查出是门店还是管理公司 */
app.post('/api/login', async (req, res) => {
  const { account, pwd } = req.body || {};
  if (!account || !pwd) return res.status(400).json({ ok: false, msg: '请输入账号和密码' });

  const key = String(account).trim();
  const row = findUserByAccount(key);
  if (!row) return res.status(401).json({ ok: false, msg: '账号或密码错误' });
  if (!row.enabled) return res.status(403).json({ ok: false, msg: '该账号已被停用，请联系管理员' });

  /* 2026-12-21 批次1 F1：先过失败限速，再做 bcrypt（异步，不阻塞事件循环）。 */
  const gate = loginGuard.check(key);
  if (gate.locked) {
    res.set('Retry-After', String(gate.retryAfter));
    return res.status(429).json({ ok: false, code: 'LOGIN_LOCKED', retryAfter: gate.retryAfter, msg: '密码错误次数过多，请稍后再试' });
  }
  let pass = false;
  try {
    pass = await verifyPassword(String(pwd), row.pwd_hash);
  } catch (e) {
    return res.status(500).json({ ok: false, msg: '登录失败，请稍后重试' });
  }
  if (!pass) {
    const g = loginGuard.fail(key);
    log(row.id, 'login.fail', `账号 ${key}`);
    if (g.locked) {
      res.set('Retry-After', String(g.retryAfter));
      return res.status(429).json({ ok: false, code: 'LOGIN_LOCKED', retryAfter: g.retryAfter, msg: '密码错误次数过多，请稍后再试' });
    }
    return res.status(401).json({ ok: false, msg: '账号或密码错误' });
  }
  loginGuard.success(key);

  const profile = JSON.parse(row.profile);
  const token = sign({ id: row.id, type: row.type });
  const { loadActor } = require('./auth');
  /* 人员账号（staff）返回的 me 必须和 bootstrap 里那份同构：
     id 是门店 id、带 personId/role/caps，前端才知道该进哪个界面。 */
  const meOut = row.type === 'staff' ? loadActor(row.id) : { ...profile, id: row.id, type: row.type, account: row.account };
  log(row.id, 'login.ok', `${row.name}`);
  res.json({
    ok: true,
    token,
    user: meOut,
    mustChangePwd: row.pwd_hash.startsWith('$2a$10$') ? isDefaultPwd(String(pwd)) : false,
  });
});

function isDefaultPwd(plain) {
  return plain === (require('./db').DEFAULT_STORE_PWD) || plain === '123456';
}

/* F1：正常路径走 worker；只有 worker 不可用时才退回 bcrypt.compare。
   退回路径仍不会像 compareSync 那样一次性卡死，但会失去“主线程完全不参与哈希”的隔离。 */
async function verifyPassword(plain, hash) {
  try {
    return await passwordVerify.verify(plain, hash);
  } catch (e) {
    console.error('[cwsj] password worker 不可用，退回主线程校验：' + (e.message || e));
    return bcrypt.compare(plain, hash);
  }
}

/* ---------------- 钉钉登录（2026-11-24） ----------------
   只换"拿 token 的方式"，登录后的会话与权限判定完全复用 /api/login 那套。
   回调只认域名（DING_LOGIN_BASE），IP 直连不可用。
   ticket 5 分钟、token 不进 URL。路由集中写在 src/ding_login.js，便于单测。 */
require('./ding_login').mount(app, { sign, log });
/* 一钉多身份切换（张文华三身份，2026-12-10） */
require('./identity').mount(app, { sign, requireAuth, log });
/* 管理员维护人员 / 部门 / 职位（2026-12-11） */
require('./people_api').mount(app, { requireAuth, log, adminOnly });

/* ---------------- 拉取全量数据 ---------------- */
/* 按角色裁剪提需（2026-10-29）：门店只看本店；普通总部只看到派给自己的；
   管委会/管理员看全部。注意：PUT 时必须合并回去，见下方 scopeMerge。 */
function trimDemands(actor, all) {
  if (!Array.isArray(all)) return [];
  if (actor.isCommittee || actor.isAdmin) return all;
  if (actor.isStore) return all.filter(d => d.storeId === actor.id);
  return all.filter(d => (d.assign && d.assign.toId === actor.id) || d.deletedBy === actor.id);
}

/* 隐私任务的可见性判定与脱敏：规则与实现都在 src/privacy.js（纯函数，有单测） */
const { canSeeTask, redactTask, stripRecord } = require('./privacy');

/** 延期理由的查看范围：申请门店、任务发布人、管理员。其他人只拿审批状态，够算考核即可。 */
function canReadExcuseReason(actor, task, recStoreId) {
  if (!actor) return false;
  if (actor.isAdmin) return true;
  if (task && task.creatorId && task.creatorId === actor.id) return true;
  if (actor.type === 'store' && actor.id === recStoreId) return true;
  if (actor.type === 'staff' && !actor.isHq) {
    const mine = Array.isArray(actor.storeIds) ? actor.storeIds : [];
    return mine.indexOf(recStoreId) >= 0 || actor.storeId === recStoreId;
  }
  return false;
}

/** 公开任务里，无权看理由的人仍可以看完成内容；只把 excuses 压成审批状态。 */
function maskExcuseReasons(rec) {
  if (!rec || !Array.isArray(rec.excuses) || !rec.excuses.length) return rec;
  return Object.assign({}, rec, { excuses: rec.excuses.map((e) => ({ status: e && e.status })) });
}

/* 哪些人能编辑任务：发布人 / 管理员 / 管委会；隐私任务只允许发布人和管理员。
   必须和 tasks_api.js 的 ownerOrAdmin 保持同一口径，否则整份 PUT 会绕过单条接口的权限。 */
function canEditTaskState(actor, t) {
  if (!actor || !t) return false;
  if (t.privacy) return !!(actor.isAdmin || t.creatorId === actor.id);
  return !!(actor.isAdmin || actor.isCommittee || t.creatorId === actor.id);
}

/* 「职务」写 boss 就是老板：不显示在通讯录、也不收钉钉提醒。
   2026-11-25 用户定：部门保持原样（管委会），只靠职务这个字段标记。 */
function isBoss(u) {
  if (!u) return false;
  if (u.hiddenContacts) return true;
  return String(u.title || '').trim().toLowerCase() === 'boss';
}

/* 通讯录可见性统一入口：Boss/隐藏联系人不能下发给任何门店视角；字段只留页面展示所需。
   2026-12-22 审计：staff bootstrap 原来直接返回 base.contacts，绕过这里。 */
function visibleContacts(base) {
  const all = Array.isArray(base && base.contacts) ? base.contacts : [];
  const hqUsers = hqRoster.listHqUsers();
  const bossIds = new Set(
    [].concat(hqUsers || [], (base && base.stores) || []).filter(isBoss).map((u) => u.id)
  );
  return all.filter((c) => !(c.refId && bossIds.has(c.refId)));
}
function staffContactView(list) {
  return (list || []).map((c) => ({
    id: c.id, name: c.name, dept: c.dept, title: c.title, duty: c.duty,
    phone: c.phone, wechat: c.wechat, email: c.email,
  }));
}

/* 返回给浏览器的作品视图：旧 state.hq 只留数据库备份，不下发；总部名单统一用 users 派生。 */
function clientState(base) {
  const state = Object.assign({}, base || {});
  delete state.hq;
  state.hqUsers = hqRoster.listHqUsers();
  state.contacts = visibleContacts(state);
  return state;
}

app.get('/api/bootstrap', requireAuth, (req, res) => {
  const st = getState();
  if (!st) return res.status(500).json({ ok: false, msg: '数据未初始化' });
  /* 拆表读取（测试环境）：表里有数据就从表拼，读失败自动回退到 state_doc */
  let base = st.state;
  try {
    if (split.hasTables()) base = Object.assign({}, st.state, split.readState());
  } catch (e) {
    log(req.actor.id, 'split.read.fail', e.message);
  }
  /* 人员账号（staff）：只给自己、本店、工具清单，别的什么都不给。
     🔴 不做这一步，前端藏菜单等于没藏 —— 员工拿 token 直接调这个接口就能拿到全部任务。
     管理组能看本店任务（只读），员工只有工作台。权限暂写成 caps 数组，后面接矩阵表。 */
  if (req.actor.type === 'staff' && !req.actor.isHq) {
    const sid = req.actor.storeId;
    const store = (base.stores || []).find((s) => s && s.id === sid) || null;
    const seenAsStore = Object.assign({}, req.actor, { isStore: true });   // 隐私任务按"本店"判
    /* 2026-12-14：门店侧五档人都有「我的任务」，但列表按任务的可见身份（lookTiers）过滤；
       看得见就能提交（包括被勾选的技术员 / 店员）。店长仍多提需/统计/日志三页。 */
    const tier = req.actor.tier || '';
    const pos = String(req.actor.position || '');
    const myStores = (req.actor.storeIds && req.actor.storeIds.length) ? req.actor.storeIds : [sid];
    const myTasks = (base.tasks || []).filter(
      (t) => Array.isArray(t.storeIds) && t.storeIds.some((x) => myStores.indexOf(x) >= 0) && canSeeTask(seenAsStore, t)
    );
    const ids = new Set(myTasks.map((t) => t.id));
    /* 统计页要看这家店的全部提交记录（不只当前在跑的任务） */
    let myRecords = (base.records || []).filter((r) => myStores.indexOf(r.storeId) >= 0 && ids.has(r.taskId));
    /* 首屏只带「每个任务 × 每店最新一期」（2026-12-12 从正式合并），历史明细走 /api/records。
       2026-12-14：按任务去重会把多店人员另一家店的记录挤掉（切到二店看不到二店的提交），
       改成任务 + 门店一起做键。 */
    {
      const latest = {};
      myRecords.forEach((r) => {
        const lk = r.taskId + '@' + r.storeId;
        const cur = latest[lk];
        if (!cur || String(r.periodKey || '') > String(cur.periodKey || '')) latest[lk] = r;
      });
      myRecords = Object.keys(latest).map((k) => latest[k]);
    }
    const caps = ['workbench', 'store.tasks.view', 'store.tasks.submit'];
    if (tier === '店长') caps.push('store.demand', 'store.stats', 'store.log', 'contacts');
    else if (tier === '管理组' || /主管|经理/.test(pos)) caps.push('contacts');
    return res.json({
      ok: true,
      version: st.version,
      updatedAt: st.updatedAt,
      me: Object.assign({}, req.actor, { caps }),
      state: {
        meta: base.meta || {}, regions: [], departments: [],
        stores: store ? [store] : [], hqUsers: [],
        tasks: myTasks, records: myRecords,
        /* 提需：店长能看本店的（trimDemands 按 isStore 过滤）；其他人给空 */
        demands: caps.indexOf('store.demand') >= 0 ? trimDemands(seenAsStore, base.demands) : [],
        contacts: caps.indexOf('contacts') >= 0 ? staffContactView(visibleContacts(base)) : [],
        assessCfg: caps.indexOf('store.stats') >= 0 ? (base.assessCfg || {}) : {},
      },
    });
  }

  const visible = trimDemands(req.actor, base.demands);
  /* 隐私任务：看不到的换成脱敏存根；对应的提交记录去掉内容和图片。
     门店只看得到自己店的记录（2026-11-16 顺手修的越权）。 */
  const privIds = new Set();
  const tasks = (base.tasks || []).map((t) => {
    if (canSeeTask(req.actor, t)) return t;
    privIds.add(t.id);
    return redactTask(t);
  });
  const taskById = new Map((base.tasks || []).map((t) => [t.id, t]));
  const records = (base.records || []).map((r) => {
    if (privIds.has(r.taskId)) return stripRecord(r);
    if (req.actor.isStore && r.storeId !== req.actor.id) return stripRecord(r);
    if (canReadExcuseReason(req.actor, taskById.get(r.taskId), r.storeId)) return r;
    /* 理由可能含门店内部情况：公开任务的其他总部人员只拿状态，不拿原文。 */
    return maskExcuseReasons(r);
  });
  const state = clientState(Object.assign({}, base, { demands: visible, tasks: tasks, records: records }));
  res.json({ ok: true, version: st.version, updatedAt: st.updatedAt, state: state, me: req.actor });
});

/* ---------------- 保存全量数据（乐观锁） ---------------- */
app.put('/api/state', requireAuth, (req, res) => {
  const { version, data } = req.body || {};
  if (!data || typeof data !== 'object') return res.status(400).json({ ok: false, msg: '数据格式错误' });
  if (version === undefined) return res.status(400).json({ ok: false, msg: '缺少版本号' });

  /* 服务端兜底：门店账号不允许改考核规则与门店名单 */
  if (req.actor.isStore) {
    const cur = getState();
    if (cur && data.assessCfg && JSON.stringify(data.assessCfg) !== JSON.stringify(cur.state.assessCfg)) {
      log(req.actor.id, 'state.deny', '门店账号试图修改考核规则');
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '门店账号无权修改考核规则' });
    }
  }

  /* records 只能通过 /api/record/* 原子接口改。整份 PUT 一律沿用服务端现值，
     否则任何人下一次「整份保存」都会把别人刚提交的记录冲掉 —— 这正是并发丢数据的根因。
     例外：管理员显式带 forceRecords:true（仅供测试夹具 reset 使用）。 */
  const cur = getState();
  /* 2026-12-21 Plan02：旧 hq 只留数据库备份，不接受客户端回写；hqUsers 是派生数据不落库。 */
  if (cur && cur.state) {
    if (cur.state.hq !== undefined) data.hq = cur.state.hq;
    else delete data.hq;
  }
  delete data.hqUsers;
  if (cur && !(req.body && req.body.forceRecords === true && req.actor.isAdmin)) {
    data.records = cur.state.records;
  }
  /* 2026-12-22 审计：需求状态机只允许 /api/demands 维护，整份 PUT 不再改需求集合。 */
  if (cur && Array.isArray(cur.state.demands)) data.demands = cur.state.demands;

  /* 非管理员保存整份数据时，组织/通讯录等受保护集合一律沿用服务端现值。
     这些字段有各自的管理接口；整份 PUT 不能再当绕过权限的后门。 */
  if (cur) {
    const old = cur.state;
    const preserve = (key, allowed) => {
      if (!allowed && old && old[key] !== undefined) data[key] = old[key];
    };
    const admin = !!(req.actor.isAdmin);
    preserve('stores', admin);
    preserve('regions', admin);
    preserve('departments', admin);
    preserve('contacts', admin || req.actor.isCommittee || req.actor.isHR);
  }

  /* 隐私任务回写合并（2026-11-16）：看不到的任务一律沿用服务端版本，
     否则别的总部保存一次整份数据，就会把发布人的隐私任务连同提交记录一起删掉。 */
  if (cur && Array.isArray(cur.state.tasks)) {
    const prevTasks = cur.state.tasks;
    const inTasks = Array.isArray(data.tasks) ? data.tasks : [];
    const inMap = new Map(inTasks.map((t) => [t && t.id, t]));
    const merged = prevTasks.map((old) => {
      if (!canSeeTask(req.actor, old)) return old;       // 看不到 → 一律服务端说了算
      if (!canEditTaskState(req.actor, old)) return old; // 能看但不能改 → 也不许整份覆盖
      const nt = inMap.get(old.id);
      if (!nt || nt.redacted) return old;                // 没带 / 带回来的是脱敏存根 → 保留原文
      /* 2026-12-21 批次1 F5：整份 PUT 也不能改任务归属字段。 */
      return Object.assign({}, nt, {
        id: old.id, creatorId: old.creatorId, creatorName: old.creatorName,
        dept: old.dept, createdAt: old.createdAt,
      });
    });
    inTasks.forEach((nt) => {
      if (!nt || nt.redacted || !nt.id) return;
      if (prevTasks.some((p) => p.id === nt.id)) return;
      /* 新增任务只允许总部身份，且归属由服务端身份决定，不能信任客户端 creatorId。 */
      if (req.actor.isHq && (req.actor.isAdmin || nt.creatorId === req.actor.id)) {
        merged.unshift(Object.assign({}, nt, {
          creatorId: req.actor.id, creatorName: req.actor.name || '',
          dept: req.actor.dept || '总部', createdAt: new Date().toISOString(),
        }));
      }
    });
    data.tasks = merged;
  }

  /* 被新加进「可见人」的人收一条站内消息（规则见 visibility.js） */
  try {
    if (cur && Array.isArray(cur.state.tasks) && Array.isArray(data.tasks)) {
      const oldMap = new Map(cur.state.tasks.map((t) => [t.id, t]));
      const vis = require('./visibility');
      data.tasks.forEach((nt) => vis.notifyNewVisible(oldMap.get(nt && nt.id), nt));
    }
  } catch (e) { console.error('visibility.hook', e.message); }

  /* 需求删除校验（2026-10-29）：软删除 + 权限 + 状态限制 + 审计 */
  {
    /* 客户端拿到的是裁剪后的 demands，回写时若直接采用会覆盖别家数据。
       这里把提交内容合并回服务端的完整数组：自己没有权限改的条目一律沿用服务端版本。 */
    {
      const prevArr = (cur && cur.state && cur.state.demands) || [];
      const inArr = Array.isArray(data.demands) ? data.demands : [];
      const canEdit = (d) => {
        if (!d) return false;
        if (req.actor.isCommittee || req.actor.isAdmin) return true;
        if (req.actor.isStore) return d.storeId === req.actor.id;
        return !!(d.assign && d.assign.toId === req.actor.id);
      };
      const inMap = new Map(inArr.map(d => [d.id, d]));
      const merged = [];
      const used = new Set();
      prevArr.forEach(od => {
        const nd = inMap.get(od.id);
        if (!nd) { merged.push(od); return; }
        merged.push(canEdit(od) ? nd : od);
        used.add(od.id);
      });
      inArr.forEach(nd => {
        if (used.has(nd.id)) return;
        if (canEdit(nd)) merged.push(nd);
      });
      data.demands = merged;
    }
    const prevD = (cur && cur.state && cur.state.demands) || [];
    const nextD = Array.isArray(data.demands) ? data.demands : [];
    const prevMap = new Map(prevD.map(d => [d.id, d]));
    const nextMap = new Map(nextD.map(d => [d.id, d]));
    for (const id of prevMap.keys()) {
      if (!nextMap.has(id)) {
        log(req.actor.id, 'demand.harddelete.deny', String(id));
        return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '需求不允许物理删除' });
      }
    }
    for (const [id, nd] of nextMap) {
      const od = prevMap.get(id);
      if (!od) continue;
      if (!od.deletedAt && nd.deletedAt) {
        const isOwner = req.actor.isStore && od.storeId === req.actor.id;
        if (!req.actor.isAdmin && !isOwner) {
          log(req.actor.id, 'demand.delete.deny', (od.code || id) + ' 非本人非管理员');
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '无权删除该需求' });
        }
        if (od.status !== 'pending' && od.status !== 'rejected') {
          log(req.actor.id, 'demand.delete.deny', (od.code || id) + ' 状态' + od.status);
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '该状态的需求不允许删除' });
        }
        log(req.actor.id, 'demand.delete', (od.code || id) + ' ' + (od.title || ''));
      }
      if (!od.archivedAt && nd.archivedAt) {
        if (!(req.actor.isCommittee || req.actor.isAdmin)) {
          log(req.actor.id, 'demand.archive.deny', (od.code || id) + ' 非管委会非管理员');
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有管委会或管理员可以归档' });
        }
        if (od.status !== 'completed' && od.status !== 'confirmed') {
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有已完成的需求可以归档' });
        }
        log(req.actor.id, 'demand.archive', (od.code || id) + ' ' + (od.title || ''));
      }
      if (od.archivedAt && !nd.archivedAt && !(req.actor.isCommittee || req.actor.isAdmin)) {
        return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有管委会或管理员可以取消归档' });
      }
      /* 四个动作的服务端校验（2026-10-29）：评估 / 派发 / 处理完成 / 门店确认 */
      const sameJson = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
      if (!sameJson(od.review, nd.review)) {
        if (!req.actor.isCommittee) {
          log(req.actor.id, 'demand.review.deny', (od.code || id) + ' 非管委会');
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有管委会可以评估需求' });
        }
        if (od.status !== 'pending') {
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有待评估的需求可以评估' });
        }
      }
      if (!sameJson(od.assign, nd.assign)) {
        if (!req.actor.isCommittee && !req.actor.isAdmin) {
          log(req.actor.id, 'demand.assign.deny', (od.code || id) + ' 非管委会');
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有管委会可以派发需求' });
        }
        if (od.status !== 'approved') {
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有已通过的需求可以派发' });
        }
        if (nd.assign && !nd.assign.toId) {
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '派发必须指定责任人' });
        }
      }
      if (!sameJson(od.complete, nd.complete)) {
        if (!od.assign || od.assign.toId !== req.actor.id) {
          log(req.actor.id, 'demand.complete.deny', (od.code || id) + ' 非责任人');
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有该需求的责任人可以提交处理结果' });
        }
        if (od.status !== 'assigned') {
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有处理中的需求可以提交结果' });
        }
      }
      if (!sameJson(od.confirm, nd.confirm)) {
        if (!req.actor.isStore || od.storeId !== req.actor.id) {
          log(req.actor.id, 'demand.confirm.deny', (od.code || id) + ' 非提出门店');
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有提出需求的门店可以确认完成' });
        }
        if (od.status !== 'completed') {
          return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有已完成的待确认需求可以确认' });
        }
      }
      if (od.deletedAt && !nd.deletedAt && !req.actor.isAdmin) {
        return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有管理员可以恢复已删除的需求' });
      }
    }
  }

  let _beforeState = null;
  try { _beforeState = require('./changelog').capture(getState().state); } catch (e) {}
  const r = saveState(data, version, req.actor.id);
  if (r.ok && _beforeState) { try { require('./changelog').commit(_beforeState, data, req.actor.id); } catch (e) { console.error('changelog.fail', e.message); } }
  if (r.ok) { try { require('./snapshots').snapshot(data, r.version, req.actor.id, (req.body && req.body.summary) || '页面保存'); } catch (e) {} }
  if (!r.ok && r.code === 'VERSION_CONFLICT') {
    const st = getState();
    return res.status(409).json({
      ok: false, code: 'VERSION_CONFLICT', version: st.version, state: clientState(st.state),
      msg: '数据已被他人更新，已为你载入最新版本，请重试刚才的操作',
    });
  }
  if (!r.ok) return res.status(500).json({ ok: false, msg: '保存失败' });
  log(req.actor.id, 'state.save', `v${r.version}`);
  res.json({ ok: true, version: r.version });
});

/* ---------------- 钉钉提醒（仅管理员） ---------------- */
const ding = require('./ding');

function adminOnly(req, res) {
  if (!req.actor || !req.actor.isAdmin) {
    res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有管理员可以管理钉钉提醒' });
    return false;
  }
  return true;
}

/* ---------------- 真实用户测速（2026-12-12，从正式合并） ---------------- */
const TIMING_LOG = path.join(path.dirname(require('./db').DB_PATH), 'timing.log');
app.post('/api/timing', requireAuth, (req, res) => {
  const b = req.body || {};
  const ms = Math.min(600000, Math.max(0, Math.round(Number(b.ms) || 0)));
  if (!ms) return res.json({ ok: false });
  const rec = {
    t: new Date().toLocaleString('sv-SE'),
    uid: req.actor.id,
    role: req.actor.isStore ? 'store' : (req.actor.isHq ? 'hq' : 'staff'),
    ms: ms,
    dcl: Math.round(Number(b.dcl) || 0),
    vw: Math.round(Number(b.vw) || 0),
    net: String(b.net || '').slice(0, 12),
    ua: String(b.ua || '').slice(0, 90),
  };
  try { fs.appendFileSync(TIMING_LOG, JSON.stringify(rec) + '\n'); } catch (e) {}
  res.json({ ok: true });
});

app.get('/api/ding/list', requireAuth, (req, res) => {
  if (!adminOnly(req, res)) return;
  const users = db.prepare('SELECT id, type, name FROM users WHERE enabled = 1 ORDER BY type, id').all();
  const maps = db.prepare('SELECT * FROM ding_map').all();
  const mm = new Map(maps.map(m => [m.user_id, m]));
  const rows = users.map(u => {
    const m = mm.get(u.id) || {};
    return {
      userId: u.id, name: u.name, type: u.type,
      dingName: m.ding_name || '', dingUserid: m.ding_userid || '',
      source: m.source || '', updatedAt: m.updated_at || '',
    };
  });
  const cnt = new Map();
  rows.forEach(r => { if (r.dingUserid) cnt.set(r.dingUserid, (cnt.get(r.dingUserid) || 0) + 1); });
  rows.forEach(r => { r.dup = !!(r.dingUserid && cnt.get(r.dingUserid) > 1); });
  const snap = db.prepare('SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM ding_people').get() || {};
  res.json({ ok: true, rows: rows, peopleCount: snap.c || 0, snapshotAt: snap.m || '' });
});

app.get('/api/ding/people', requireAuth, (req, res) => {
  if (!adminOnly(req, res)) return;
  const q = String(req.query.q || '').trim();
  const like = '%' + q + '%';
  const rows = db.prepare('SELECT userid, name, title, depts FROM ding_people '
    + 'WHERE (? = \'\' OR name LIKE ? OR depts LIKE ?) ORDER BY name LIMIT 60').all(q, like, like);
  res.json({ ok: true, rows: rows });
});

app.post('/api/ding/bind', requireAuth, (req, res) => {
  if (!adminOnly(req, res)) return;
  const userId = String((req.body || {}).userId || '');
  const dingUserid = String((req.body || {}).dingUserid || '');
  if (!userId) return res.status(400).json({ ok: false, msg: '缺少账号' });
  if (!dingUserid) {
    db.prepare('DELETE FROM ding_map WHERE user_id = ?').run(userId);
    log(req.actor.id, 'ding.unbind', userId);
    return res.json({ ok: true, cleared: true });
  }
  const p = db.prepare('SELECT userid, name FROM ding_people WHERE userid = ?').get(dingUserid);
  if (!p) return res.status(400).json({ ok: false, msg: '钉钉通讯录里没有这个 userid，请先刷新快照' });
  db.prepare('INSERT INTO ding_map (user_id, ding_userid, ding_name, source, updated_by, updated_at) '
    + 'VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET ding_userid=excluded.ding_userid, '
    + 'ding_name=excluded.ding_name, source=excluded.source, updated_by=excluded.updated_by, updated_at=excluded.updated_at')
    .run(userId, p.userid, p.name, 'manual', req.actor.id, new Date().toISOString());
  log(req.actor.id, 'ding.bind', userId + ' -> ' + p.name + '(' + p.userid + ')');
  res.json({ ok: true, dingName: p.name });
});

/* 批量自动绑定：把「账号就是手机号、但还没绑钉钉」的账号一次性补上（仅管理员） */
app.post('/api/ding/autobind', requireAuth, async (req, res) => {
  if (!adminOnly(req, res)) return;
  const rows = db.prepare('SELECT u.id, u.account, u.name FROM users u '
    + 'LEFT JOIN ding_map m ON m.user_id = u.id WHERE m.user_id IS NULL').all()
    .filter(r => /^1\d{10}$/.test(String(r.account || '')));
  const bound = [], skipped = [];
  for (const r of rows) {
    try {
      const x = await require('./ding_login').bindByMobile(r.id, r.account);
      if (x.ok) bound.push({ id: r.id, name: r.name, ding: x.dingName || x.dingUserid });
      else skipped.push({ id: r.id, name: r.name, reason: x.reason });
    } catch (e) {
      skipped.push({ id: r.id, name: r.name, reason: e.message });
    }
  }
  log(req.actor.id, 'ding.autobind.batch', bound.length + '/' + rows.length);
  res.json({ ok: true, total: rows.length, bound, skipped });
});

app.post('/api/ding/test', requireAuth, async (req, res) => {
  if (!adminOnly(req, res)) return;
  const userId = String((req.body || {}).userId || '');
  const m = db.prepare('SELECT * FROM ding_map WHERE user_id = ?').get(userId);
  if (!m || !m.ding_userid) return res.status(400).json({ ok: false, msg: '这个账号还没绑定钉钉' });
  const text = '【纯玩世界 · 门店任务管理】这是一条测试提醒：绑定正常，后续该账号的相关提醒会发到这里。收到即成功。';
  const r = await ding.sendSingle(m.ding_userid, text);
  log(req.actor.id, r.ok ? 'ding.test' : 'ding.test.fail', userId + ' ' + (r.key || r.reason || ''));
  res.json(r.ok ? { ok: true, key: r.key } : { ok: false, msg: r.reason });
});

/* 钉钉名册/角色/建号同步。
   手动按钮与每日定时任务共用这一份实现；internal=true 时由服务内部调用，不做管理员校验。 */
let _dingRefreshRunning = false;
async function handleDingRefresh(req, res, internal) {
  if (!internal && !adminOnly(req, res)) return;
  if (_dingRefreshRunning) {
    if (internal) return;
    return res.status(409).json({ ok: false, msg: '钉钉同步正在进行，请稍后再试' });
  }
  _dingRefreshRunning = true;
  try {
  try {
    const out = await ding.fetchAllPeople();
    const now = new Date().toISOString();
    const st0 = getState();
    const stores0 = (st0 && st0.state && st0.state.stores) || [];
    const byName = new Map(stores0.map(s => [String(s.name).trim(), s]));

    /* 部门树镜像：kind 按名字判，store_id 靠门店名精确匹配（门店名与部门名一致，已核 20/20） */
    const upDept = db.prepare('INSERT INTO dept (dept_id,parent_id,name,kind,store_id,active,updated_at) VALUES (?,?,?,?,?,1,?) '
      + 'ON CONFLICT(dept_id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, '
      + 'kind=excluded.kind, store_id=excluded.store_id, active=1, updated_at=excluded.updated_at');
    const txDept = db.transaction(list => list.forEach(d => {
      const s = byName.get(String(d.name || '').trim());
      let kind = 'function';
      if (s) kind = 'store';
      else if (/^[一二三四五六七八九十]+区$/.test(String(d.name || ''))) kind = 'region';
      else if (['联盟门店', '运营联盟', '项目部'].indexOf(d.name) >= 0) kind = 'group';
      upDept.run(String(d.id), d.parent_id ? String(d.parent_id) : null, d.name, kind, s ? s.id : null, now);
    }));
    txDept(out.depts || []);

    /* 人员快照：补手机号与部门 id；本次没出现的标 active=0（不删，留痕） */
    const up = db.prepare('INSERT INTO ding_people (userid,name,title,mobile,depts,dept_ids,active,updated_at) VALUES (?,?,?,?,?,?,1,?) '
      + 'ON CONFLICT(userid) DO UPDATE SET name=excluded.name, title=excluded.title, mobile=excluded.mobile, '
      + 'depts=excluded.depts, dept_ids=excluded.dept_ids, active=1, updated_at=excluded.updated_at');
    const tx = db.transaction(list => list.forEach(p => up.run(p.userid, p.name, p.title || '', p.mobile || '',
      JSON.stringify(p.depts || []), JSON.stringify(p.deptIds || []), now)));
    tx(out.people);

    let deactivated = 0;
    const seenIds = out.people.map(p => p.userid);
    if (seenIds.length) {
      const marks = seenIds.map(() => '?').join(',');
      deactivated = db.prepare('UPDATE ding_people SET active=0 WHERE userid NOT IN (' + marks + ') AND COALESCE(active,1)=1')
        .run(...seenIds).changes;
    }

    log(req.actor.id, 'ding.refresh', out.people.length + ' 人 / ' + (out.depts || []).length + ' 部门 / 停用 ' + deactivated);

    /* 角色同步（2026-12-10）：钉钉企业角色 → position / role_member。
       必须先跑这一步再建号 —— 档位是拿角色判的，不是拿职务 title 猜的。
       拉失败不阻断名册刷新，但会在响应里带上 roleError。 */
    let roleStat = null;
    let roleError = null;
    if ((req.body || {}).roles !== false) {
      try { roleStat = await dingRoles.refresh(); }
      catch (e) { roleError = e.message; }
    }

    /* 默认带建号：点一次「同步」= 名册更新 + 角色刷新 + 新入职建号 + 离职停用。
       要只刷名册不碰账号，传 provision:false。 */
    const doProv = (req.body || {}).provision !== false;
    let provision = null;
    let offboarded = null;
    if (doProv) {
      provision = staff.provision({ resetRoles: (req.body || {}).resetRoles === true });
      offboarded = staff.deactivateMissing(out.people.map((p) => p.userid));
      log(req.actor.id, 'staff.provision', JSON.stringify(provision.stat) + ' / 停用 ' + offboarded.changes);
    }
    res.json({
      ok: true, count: out.people.length, depts: (out.depts || []).length, deactivated,
      provision, offboarded, roles: roleStat, roleError, at: now,
    });
  } catch (e) {
    log(req.actor.id, 'ding.refresh.fail', e.message);
    res.status(500).json({ ok: false, msg: e.message });
  }
  } finally {
    _dingRefreshRunning = false;
  }
}
app.post('/api/ding/refresh', requireAuth, (req, res) => handleDingRefresh(req, res, false));

/* ---- 从钉钉同步「新门店」：钉钉里建了部门（名字以「店」结尾）→ 平台里补一家店 ----
   2026-12-11：以前只能「同步人员」，新门店得手工在部门页建。
   口径：只认名字以「店」结尾、且平台里还没有同名门店的部门；项目部/联盟/职能不动。
   apply=false 只返回候选清单，前端让管理员确认后再建。 */
function dingStoreCandidates(depts) {
  const st = getState();
  const stores = (st && st.state && st.state.stores) || [];
  const have = new Set(stores.map((s) => String(s.name || '').trim()));
  const out = [];
  (depts || []).forEach((d) => {
    const name = String(d.name || '').trim();
    if (!/店$/.test(name)) return;
    if (/项目部|联盟|供应链|总部/.test(name)) return;
    if (have.has(name)) return;
    /* 城市：把结尾的「X店 / XX店 / 一店」去掉，剩下当城市（苏州五店 → 苏州） */
    const city = name.replace(/[一二三四五六七八九十百0-9]+店$/, '').replace(/店$/, '').trim() || name;
    out.push({ deptId: String(d.id), name, city });
  });
  return out;
}

app.post('/api/admin/sync/stores', requireAuth, async (req, res) => {
  if (!adminOnly(req, res)) return;
  const body = req.body || {};
  try {
    const out = await ding.fetchAllPeople();
    const cands = dingStoreCandidates(out.depts || []);
    if (!body.apply) return res.json({ ok: true, apply: false, candidates: cands });

    /* 建店：读「合并后」的状态（拆表为准），改完按 /api/state 那套写：saveState + split 双写 */
    const cur = getState();
    if (!cur) return res.status(500).json({ ok: false, msg: '数据未初始化' });
    let merged = cur.state;
    try { merged = Object.assign({}, cur.state, split.readState()); } catch (e) { /* 拆表不可用就用 state_doc */ }
    const state = JSON.parse(JSON.stringify(merged));
    state.stores = state.stores || [];
    const created = [];
    cands.forEach((c) => {
      if (state.stores.some((s) => String(s.name || '').trim() === c.name)) return;
      let n = 1;
      while (state.stores.some((s) => s.id === 'ST' + String(n).padStart(2, '0'))) n++;
      const id = 'ST' + String(n).padStart(2, '0');
      const row = {
        id, name: c.name, city: c.city, addr: '', mgr: '', phone: '',
        account: id, code: id, regionId: null, enabled: true,
        createdAt: new Date().toISOString(), fromDing: true, deptId: c.deptId,
      };
      state.stores.push(row);
      created.push({ id, name: c.name, deptId: c.deptId });
    });
    if (created.length) {
      const sr = saveState(state, cur.version, req.actor.id);
      if (!sr.ok) return res.status(409).json({ ok: false, msg: '数据刚被别人改过，请重试', code: sr.code });
      /* 立刻把「钉钉部门 → 门店」的映射补上，否则紧接着建号会找不到店 */
      created.forEach((c) => {
        db.prepare("UPDATE dept SET store_id = ?, kind = 'store', active = 1, updated_at = ? WHERE dept_id = ?")
          .run(c.id, new Date().toISOString(), String(c.deptId));
      });
      log(req.actor.id, 'store.sync.ding', created.map((x) => x.id + ' ' + x.name).join(', '));
    }

    /* 建完店立刻再同步一次，让 dept.store_id 指上新店、人员也把号建出来 */
    let provision = null;
    try {
      provision = staff.provision({ resetRoles: false });
    } catch (e) { provision = { error: e.message }; }
    res.json({ ok: true, apply: true, created, provision });
  } catch (e) {
    log(req.actor.id, 'store.sync.ding.fail', e.message);
    res.status(500).json({ ok: false, msg: e.message });
  }
});

/* ---------------- 人员账号（staff）：2026-11-30 ---------------- */
/* 手机号即账号；角色只有 店长 / 管理组 / 员工。建号走钉钉同步，改角色走这里。 */
app.get('/api/staff/list', requireAuth, (req, res) => {
  if (!adminOnly(req, res)) return;
  res.json({
    ok: true,
    rows: staff.list({ storeId: req.query.store || '', role: req.query.role || '', enabled: req.query.enabled, q: req.query.q || '' }),
    stats: staff.stats(),
  });
});

app.post('/api/staff/provision', requireAuth, (req, res) => {
  if (!adminOnly(req, res)) return;
  try {
    const r = staff.provision({ resetRoles: (req.body || {}).resetRoles === true });
    log(req.actor.id, 'staff.provision', JSON.stringify(r.stat));
    res.json(Object.assign({ ok: true }, r));
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

/* 职位表（钉钉角色镜像）：给人员页筛选用，也是档位口径的唯一来源 */
app.get('/api/staff/positions', requireAuth, (req, res) => {
  if (!adminOnly(req, res)) return;
  const rows = db.prepare('SELECT role_id,name,group_name,tier,member_count,active FROM position ORDER BY active DESC, member_count DESC').all();
  const byTier = db.prepare("SELECT COALESCE(tier,'(非职务)') tier, COUNT(*) c, SUM(member_count) m FROM position WHERE active=1 GROUP BY tier ORDER BY c DESC").all();
  res.json({ ok: true, rows, byTier });
});

/* 只刷角色（不碰名册/账号），排错时单独用 */
app.post('/api/staff/roles/refresh', requireAuth, async (req, res) => {
  if (!adminOnly(req, res)) return;
  try {
    const stat = await dingRoles.refresh();
    log(req.actor.id, 'staff.roles', JSON.stringify(stat));
    res.json(Object.assign({ ok: true }, stat));
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

app.post('/api/staff/role', requireAuth, (req, res) => {
  if (!adminOnly(req, res)) return;
  const b = req.body || {};
  const id = String(b.id || '');
  const role = String(b.role || '');
  if (!['店长', '管理组', '员工'].includes(role)) {
    return res.status(400).json({ ok: false, msg: '角色只能是 店长 / 管理组 / 员工' });
  }
  const row = db.prepare("SELECT id,name,role,enabled,tier,depts,profile FROM users WHERE id=? AND type='staff'").get(id);
  if (!row) return res.status(404).json({ ok: false, msg: '人员不存在' });
  const enabled = b.enabled === undefined ? row.enabled : (b.enabled ? 1 : 0);
  /* 2026-12-22 审计：旧接口同时维护 tier/profile，并保留最后一个管理员保护。 */
  const newTier = role === '店长' ? '店长' : role === '管理组' ? '管理组'
    : (row.tier === '总部' || row.tier === '技术' ? row.tier : '店员');
  let prof = {};
  try { prof = JSON.parse(row.profile || '{}'); } catch (e) { prof = {}; }
  if (!enabled && prof.admin) {
    const others = db.prepare("SELECT id,type,enabled,depts,profile FROM users WHERE enabled=1 AND id<>? AND type IN ('staff','hq')").all(id)
      .filter((u) => {
        try {
          const p = JSON.parse(u.profile || '{}');
          if (!p.admin) return false;
          if (u.type === 'hq') return true;
          let d = []; try { d = JSON.parse(u.depts || '[]'); } catch (e) {}
          return Array.isArray(d) && d.includes('HQ');
        } catch (e) { return false; }
      }).length;
    if (others === 0) return res.status(400).json({ ok: false, msg: '这是最后一个管理员，不能停用' });
  }
  prof.role = role; prof.tier = newTier;
  db.prepare('UPDATE users SET role=?, tier=?, enabled=?, profile=? WHERE id=?')
    .run(role, newTier, enabled, JSON.stringify(prof), id);
  log(req.actor.id, 'staff.role', id + ' ' + row.name + ' ' + row.role + '→' + role + ' tier=' + newTier + ' enabled=' + enabled);
  res.json({ ok: true, id, role, tier: newTier, enabled });
});


/* ---------------- 钉钉提醒引擎（默认预演，不发送） ---------------- */
const notify = require('./notify');

app.get('/api/notify/preview', requireAuth, (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, msg: '只有管理员可以查看提醒' });
  /* 2026-12-22 审计：预览只做纯计算，不写 notify_log / inbox，也不放行 deferred。 */
  const now = new Date();
  const rows = notify.build(now, { noWrite: true });
  const h = now.getHours();
  res.json({ ok: true, total: rows.length, queued: 0, quiet: (h >= 22 || h < 8), rows, cfg: notify.cfg(), stats: notify.stats() });
});

/* 提醒记录：管理员 + 管委会可看（只读，不含重发） */
function canSeeNotifyLog(actor) { return !!(actor && (actor.isAdmin || actor.isCommittee)); }

function queryNotifyLog(q, actor) {
  const cond = [];
  const args = [];
  if (q.status && q.status !== 'all') { cond.push('status = ?'); args.push(String(q.status)); }
  if (q.scenario) { cond.push('scenario = ?'); args.push(String(q.scenario)); }
  if (q.person) { cond.push('person_id = ?'); args.push(String(q.person)); }
  /* 隐私任务通知正文（title/body）只对能看到该任务的人可检索，避免 LIKE 侧信道。 */
  if (actor && !actor.isAdmin) {
    const base = _baseState();
    if (base) {
      const hidden = (base.tasks || []).filter((t) => t.privacy && !canSeeTask(actor, t)).map((t) => t.id);
      if (hidden.length) {
        cond.push('(entity_id IS NULL OR entity_id NOT IN (' + hidden.map(() => '?').join(',') + '))');
        hidden.forEach((id) => args.push(String(id)));
      }
    }
  }
  if (q.q) { cond.push('(title LIKE ? OR body LIKE ? OR entity_id LIKE ?)'); const k = '%' + q.q + '%'; args.push(k, k, k); }
  if (q.days) {
    const d = Math.max(1, Math.min(365, Number(q.days) || 7));
    cond.push("coalesce(sent_at, created_at) >= datetime('now', ?)");
    args.push('-' + d + ' days');
  }
  const where = cond.length ? (' WHERE ' + cond.join(' AND ')) : '';
  const lim = Math.min(Math.max(Number(q.limit) || 100, 1), 1000);
  const rows = S_prepare(`SELECT event_key, person_id, scenario, entity_id, title, status, created_at, sent_at, reason
                          FROM notify_log${where} ORDER BY coalesce(sent_at, created_at) DESC LIMIT ?`, args.concat([lim]));
  const total = S_prepare(`SELECT COUNT(*) c FROM notify_log${where}`, args)[0].c;
  return { rows, total };
}
/* 小工具：直接借 notify 模块里的 db 句柄，避免重复 require */
const S_db = require('./db.js').db;
function S_prepare(sql, args) { return S_db.prepare(sql).all(...(args || [])); }

app.get('/api/notify/log', requireAuth, (req, res) => {
  if (!canSeeNotifyLog(req.actor)) return res.status(403).json({ ok: false, msg: '只有管理员或管委会可以查看提醒记录' });
  const r = queryNotifyLog(req.query || {}, req.actor);
  res.json({ ok: true, rows: r.rows, total: r.total, cfg: notify.cfg(), stats: notify.stats(), me: { admin: req.actor.isAdmin, committee: req.actor.isCommittee } });
});

app.get('/api/notify/export', requireAuth, (req, res) => {
  if (!canSeeNotifyLog(req.actor)) return res.status(403).json({ ok: false, msg: '无权限' });
  const r = queryNotifyLog(Object.assign({}, req.query, { limit: 1000 }), req.actor);
  const head = ['时间', '收件人ID', '场景', '标题', '状态', '失败原因'];
  const esc = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  const lines = [head.map(esc).join(',')];
  r.rows.forEach(x => lines.push([x.sent_at || x.created_at, x.person_id, x.scenario, x.title, x.status, x.reason || ''].map(esc).join(',')));
  const csv = '\ufeff' + lines.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="notify-log-' + new Date().toISOString().slice(0, 10) + '.csv"');
  res.send(csv);
});

app.post('/api/notify/config', requireAuth, (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, msg: '只有管理员可以修改提醒配置' });
  const b = req.body || {};
  const patch = {};
  if (b.dry !== undefined) patch.dry = b.dry ? 1 : 0;
  if (b.enabled !== undefined) patch.enabled = b.enabled ? 1 : 0;
  if (b.maxPerDay !== undefined) patch.max_per_day = Number(b.maxPerDay) || 10;
  notify.setCfg(patch);
  log(req.actor.id, 'notify.config', JSON.stringify(patch));
  res.json({ ok: true, cfg: notify.cfg() });
});

app.post('/api/notify/clear-dry', requireAuth, (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, msg: '只有管理员可以清理预演记录' });
  const n = notify.clearDry();
  log(req.actor.id, 'notify.clearDry', String(n));
  res.json({ ok: true, cleared: n });
});

app.post('/api/notify/flush', requireAuth, async (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, msg: '只有管理员可以发送' });
  const r = await notify.flush();
  log(req.actor.id, 'notify.flush', JSON.stringify(r));
  res.json(r);
});

/* 定时扫描：默认关闭（enabled=0），开启后每分钟跑一次 */
let _ticking = false;
setInterval(async () => {
  if (_ticking) return;
  _ticking = true;
  try {
    /* 1) 扫描：生成站内消息（始终） + 钉钉待发队列（dry=false 时） */
    notify.scan({});
    /* 2) 发送：只有开启且非预演才真发，避免定时器空转 */
    const cfg2 = notify.cfg();
    if (cfg2.enabled && !cfg2.dry) {
      const r = await notify.flush();
      if (r && (r.sent || r.failed)) console.log('notify.flush', JSON.stringify(r));
    }
  } catch (e) { console.error('notify.tick', e.message); }
  finally { _ticking = false; }
}, 120000);

/* D1「昨日任务未完成」：每天 10:00 把昨天该做没做的发到群（2026-11-16） */
const groupDaily = require('./group_daily');
groupDaily.register(app, requireAuth);
groupDaily.start();

/* ---------------- 任务资源接口（测试环境拆表第一步） ---------------- */
require('./tasks_api').register(app, requireAuth, log);
require('./demands_api').register(app, requireAuth, log);
require('./contacts_api').register(app, requireAuth, log);
require('./snapshots').register(app, requireAuth, log);
require('./changelog').register(app, requireAuth, log);
require('./inbox').register(app, requireAuth);

/* ---------------- 操作日志（仅管理员） ---------------- */
app.get('/api/audit', requireAuth, (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有管理员可以查看操作日志' });
  const r = listAudit(req.query.limit, req.query.offset, {
    from: req.query.from || '', to: req.query.to || '',
    user: req.query.user || '', q: req.query.q || '',
    actions: req.query.actions ? String(req.query.actions).split(',').filter(Boolean) : [],
  });
  res.json({ ok: true, total: r.total, rows: r.rows });
});


/* ---------------- 记录按需拉（2026-12-10，从正式合并） ----------------
   门店/人员账号只能拉自己店的；总部可指定 storeId 或看全部。 */
function _pad2(n) { return String(n).padStart(2, '0'); }
function _ymdLocal(d) { return d.getFullYear() + '-' + _pad2(d.getMonth() + 1) + '-' + _pad2(d.getDate()); }
function _baseState() {
  const st = getState();
  if (!st) return null;
  let base = st.state;
  try { if (split.hasTables()) base = Object.assign({}, st.state, split.readState()); } catch (_) {}
  return base;
}
function _actorStores(a) {
  if (!a) return [];
  if (a.type === 'store') return [a.id];
  if (a.type === 'staff') {
    if (a.isHq) return null;
    return (a.storeIds || []).filter((x) => x !== 'HQ');
  }
  return null;   /* 总部：不限 */
}

app.get('/api/records', requireAuth, (req, res) => {
  const base = _baseState();
  if (!base) return res.status(500).json({ ok: false, msg: '数据未初始化' });
  const taskId = String(req.query.taskId || '');
  const task = (base.tasks || []).find((t) => t.id === taskId);
  if (!task) return res.status(404).json({ ok: false, msg: '任务不存在' });
  const seenAsStore = Object.assign({}, req.actor, { isStore: true });
  if (!canSeeTask(seenAsStore, task)) return res.json({ ok: true, records: [] });
  const mine = _actorStores(req.actor);
  const want = mine || (req.query.storeId ? [String(req.query.storeId)] : null);
  const records = (base.records || []).filter(
    (r) => r.taskId === taskId && (!want || want.indexOf(r.storeId) >= 0)
  ).map((r) => (canReadExcuseReason(req.actor, task, r.storeId) ? r : maskExcuseReasons(r)));
  res.json({ ok: true, records: records });
});

app.get('/api/stats/records', requireAuth, (req, res) => {
  const base = _baseState();
  if (!base) return res.status(500).json({ ok: false, msg: '数据未初始化' });
  /* 门店侧统计页仅店长（与 caps.store.stats 一致）；总部按任务可见性过滤。 */
  const storeSide = req.actor.type === 'store' || (req.actor.type === 'staff' && !req.actor.isHq);
  if (storeSide && !(req.actor.isAdmin || req.actor.tier === '店长')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', msg: '只有店长可以查看本店统计' });
  }
  const days = Math.max(1, Math.min(180, Number(req.query.days) || 30));
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - (days - 1));
  const fromKey = _ymdLocal(from);
  const lookFrom = new Date(from);
  lookFrom.setDate(lookFrom.getDate() - 31);
  const lookKey = _ymdLocal(lookFrom);
  const mine = _actorStores(req.actor);
  const seenAsStore = Object.assign({}, req.actor, { isStore: true });
  const tasks = new Map((base.tasks || []).map((t) => [t.id, t]));
  const sIdx = {}, tIdx = {}, sList = [], tList = [], rows = [];
  (base.records || []).forEach((r) => {
    if (String(r.periodKey || '') < lookKey) return;
    if (mine && mine.indexOf(r.storeId) < 0) return;
    const task = tasks.get(r.taskId);
    /* 2026-12-22 审计：隐藏/隐私任务的记录不能通过统计接口泄露元数据与判定理由。 */
    if (!task || !canSeeTask(storeSide ? seenAsStore : req.actor, task)) return;
    if (sIdx[r.storeId] === undefined) { sIdx[r.storeId] = sList.length; sList.push(r.storeId); }
    if (tIdx[r.taskId] === undefined) { tIdx[r.taskId] = tList.length; tList.push(r.taskId); }
    const ex = timeliness.currentExcuse(r);
    /* 第 4 列仍是实际是否晚交（原始事实）；第 7 列只带最新审批状态，不带理由。
       客户端据此派生「考核是否逾期」：approved 才视同按时。 */
    rows.push([sIdx[r.storeId], tIdx[r.taskId], r.periodKey || '', r.late ? 1 : 0, r.doneAt || '',
      Array.isArray(r.verdicts) ? r.verdicts : [], ex ? ex.status : '']);
  });
  res.json({ ok: true, days: days, from: fromKey, s: sList, t: tList, rows: rows });
});

/* 门店日志：店长只能看自己店的（2026-12-11）
   口径：动作发起人是这家店的人（人员账号按 depts 判断），或发起人就是这家店的老账号 id。
   不给全量日志：别家店的提交、别家店的需求一概看不到。 */
app.get('/api/store/audit', requireAuth, (req, res) => {
  const a = req.actor;
  const sid = a.isStore ? a.id : (a.type === 'staff' && !a.isHq ? a.storeId : null);
  if (!sid) return res.status(403).json({ ok: false, msg: '只有门店身份可以查看本店日志' });
  if (!(a.isAdmin || a.tier === '店长')) return res.status(403).json({ ok: false, msg: '只有店长可以查看本店日志' });
  const ids = [String(sid)];
  db.prepare("SELECT id FROM users WHERE type = 'staff' AND (store_id = ? OR depts LIKE ?)")
    .all(sid, '%"' + sid + '"%')
    .forEach((u) => ids.push(String(u.id)));
  const r = listAudit(req.query.limit || 200, req.query.offset || 0, {
    from: req.query.from || '', to: req.query.to || '',
    q: req.query.q || '',
    actions: req.query.actions ? String(req.query.actions).split(',').filter(Boolean) : [],
    userIds: ids,
    includePrefixes: ['record.', 'demand.'],
  });
  res.json({ ok: true, total: r.total, rows: r.rows, storeId: sid });
});

/* ---------------- 改密码 ---------------- */
app.post('/api/change-password', requireAuth, async (req, res) => {
  const { oldPwd, newPwd } = req.body || {};
  if (!newPwd || String(newPwd).length < 6) return res.status(400).json({ ok: false, msg: '新密码至少 6 位' });
  const row = findUserByAccount(req.actor.account, req.actor.type);
  if (!row) return res.status(404).json({ ok: false, msg: '账号不存在' });
  let ok = false;
  try {
    if (oldPwd) ok = await verifyPassword(String(oldPwd), row.pwd_hash);
  } catch (e) { ok = false; }
  if (!ok) return res.status(401).json({ ok: false, msg: '原密码错误' });
  /* 必须写回找到的那条账号行：staff 在门店部门时 actor.id 是店号（STxx），不是本人 */
  setPassword(row.id, String(newPwd));
  /* F4：旧 token 全部失效；本次操作返回一枚新 token，保证当前登录仍然有效。 */
  const token = sign({ id: row.id, type: row.type }, { du: req.actor.du });
  log(row.id, 'pwd.change', '');
  res.json({ ok: true, msg: '密码已修改', token });
});

/* ---------------- 图片上传 ---------------- */
/* 前端已用 canvas 压缩到 1080px / quality 0.72 的 JPEG，这里只做解码落盘。
   不收原始大文件：单张上限 3MB，超了直接 413，避免 state 被 base64 撑爆。 */
const MAX_IMG_BYTES = 3 * 1024 * 1024;
const IMG_EXT = { jpeg: 'jpg', jpg: 'jpg', png: 'png', webp: 'webp' };

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true, fallthrough: false, index: false }));
/* 缩略图：/thumbs/240/<同样的相对路径>.webp，由 scripts/make_thumb.py 生成。
   上传时异步补一张，历史图用 scripts/make_thumbs.py 批量补。
   生成失败不报错——前端 onerror 会回退原图。 */
const THUMB_DIR = process.env.THUMB_DIR || path.resolve(__dirname, '..', 'data', 'thumbs');
if (!fs.existsSync(THUMB_DIR)) fs.mkdirSync(THUMB_DIR, { recursive: true });
app.use('/thumbs', express.static(THUMB_DIR, { maxAge: '30d', immutable: true, fallthrough: false, index: false }));

function makeThumb(sub, name) {
  try {
    const src = path.join(UPLOAD_DIR, sub, name);
    const dst = path.join(THUMB_DIR, '240', sub, name.replace(/\.(jpe?g|png|webp)$/i, '.webp'));
    const cp = require('child_process').spawn('/usr/bin/python3',
      [path.join(__dirname, '..', 'scripts', 'make_thumb.py'), src, dst, '240'],
      { stdio: 'ignore', detached: true });
    cp.on('error', function () {});
    cp.unref();
  } catch (_) { /* 出图失败不影响上传 */ }
}

app.post('/api/upload', requireAuth, (req, res) => {
  const dataUrl = (req.body || {}).dataUrl;
  if (typeof dataUrl !== 'string') return res.status(400).json({ ok: false, msg: '缺少图片数据' });

  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) return res.status(400).json({ ok: false, msg: '仅支持 jpeg / png / webp 图片' });

  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch (_) { return res.status(400).json({ ok: false, msg: '图片数据损坏' }); }
  if (buf.length < 128) return res.status(400).json({ ok: false, msg: '图片内容为空' });
  if (buf.length > MAX_IMG_BYTES) return res.status(413).json({ ok: false, msg: '图片过大（上限 3MB）' });

  const now = new Date();
  const sub = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  const dir = path.join(UPLOAD_DIR, sub);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const name = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}.${IMG_EXT[m[1]]}`;
  fs.writeFileSync(path.join(dir, name), buf);
  makeThumb(sub, name);

  const url = `/uploads/${sub}/${name}`;
  log(req.actor.id, 'img.upload', `${url} ${Math.round(buf.length / 1024)}KB`);
  res.json({ ok: true, url, size: buf.length });
});

/* ---------------- 视频上传（2026-12-03） ----------------
   与图片不同，视频走裸流直传：前端 POST application/octet-stream，文件名/类型放请求头。
   理由：仓库没有 multer 依赖，base64 会把 200MB 撑成 267MB 并整块进内存。
   拿到原片后：ffprobe 校验时长 → ffmpeg 转 720p H.264 → 截首帧做封面 → 删原片。
   服务器只有 2 核 1.6G，转码全局串行 1 个；排队超过 5 个直接让门店稍后再传。 */
const TMP_DIR = process.env.TMP_DIR || path.resolve(__dirname, '..', 'data', 'tmp');
const VIDEO_MAX_SRC = 200 * 1024 * 1024;
/* 2026-12-21：60 → 180 秒；每条提交最多 1 → 3 个视频（和 web/js/ui.js 的常量保持一致）。
   单位时间转码开销约 1/3（60 秒约 20 秒），3 分钟一片约 1 分钟；串行队列上限 5 不动。 */
const VIDEO_MAX_SEC = 180;
const VIDEO_MAX_COUNT = 3;
const FFMPEG = process.env.FFMPEG_BIN || '/usr/bin/ffmpeg';
const FFPROBE = process.env.FFPROBE_BIN || '/usr/bin/ffprobe';
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

let _vBusy = 0;
const _vQueue = [];
function videoSlot(fn) {
  return new Promise(function (resolve, reject) {
    const run = function () {
      _vBusy++;
      Promise.resolve().then(fn).then(resolve, reject).finally(function () {
        _vBusy--;
        const n = _vQueue.shift();
        if (n) n();
      });
    };
    /* 排队上限 5：再多就别让门店干等了，直接说"稍后再传" */
    if (_vBusy === 0 && !_vQueue.length) run();
    else if (_vQueue.length >= 5) reject(Object.assign(new Error('前面还有 5 个视频在转，请稍后再传'), { code: 'VIDEO_BUSY' }));
    else _vQueue.push(run);
  });
}

function ffrun(bin, args) {
  return new Promise(function (resolve, reject) {
    const cp = require('child_process').spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    cp.stdout.on('data', function (d) { out += d; });
    cp.stderr.on('data', function (d) { err += d; });
    cp.on('error', function (e) { reject(e); });
    cp.on('close', function (code) {
      if (code === 0) return resolve(out);
      reject(new Error((err || out || ('ffmpeg 退出码 ' + code)).slice(-300)));
    });
  });
}

function probeDuration(file) {
  return ffrun(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file])
    .then(function (out) { const d = parseFloat(String(out).trim()); return isFinite(d) ? d : 0; });
}

/* 读容器里的旋转矩阵（度）。读不到就当 0 —— 手机片子可能没有这一项。 */
function probeRotation(file) {
  return ffrun(FFPROBE, ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream_side_data=rotation', '-of', 'default=nw=1:nk=1', file])
    .then(function (out) {
      const lines = String(out).split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      const n = parseFloat(lines[0]);
      return isFinite(n) ? n : 0;
    })
    .catch(function () { return 0; });
}

app.post('/api/upload/video', requireAuth,
  express.raw({ type: ['video/*', 'application/octet-stream'], limit: '210mb' }),
  function (req, res) {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 1024) return res.status(400).json({ ok: false, msg: '视频内容为空' });
    /* 磁盘兜底：剩不到 2G 就别再收视频了。没配额的情况下，这是唯一能挡住"写到爆盘"的闸。 */
    try {
      const st = fs.statfsSync(TMP_DIR);
      if (st.bavail * st.bsize < 2 * 1024 * 1024 * 1024) {
        return res.status(507).json({ ok: false, msg: '服务器存储空间不足，视频暂时无法上传，请联系管理员' });
      }
    } catch (_) { /* 取不到就放行，别把正常上传卡死 */ }
    if (buf.length > VIDEO_MAX_SRC) return res.status(413).json({ ok: false, msg: '视频超过 200MB，请拍短一点' });

    const stamp = Date.now().toString(36) + crypto.randomUUID().slice(0, 8);
    const src = path.join(TMP_DIR, stamp + '.src');
    try { fs.writeFileSync(src, buf); } catch (e) { return res.status(500).json({ ok: false, msg: '临时文件写入失败' }); }

    (async function () {
      const cleanup = function () { try { if (fs.existsSync(src)) fs.unlinkSync(src); } catch (_) {} };
      try {
        const dur = await probeDuration(src).catch(function () { return 0; });
        if (!dur) return res.status(400).json({ ok: false, msg: '读不出视频时长，请用手机相册重拍（或换个格式）' });
        if (dur > VIDEO_MAX_SEC + 1) {
          return res.status(400).json({ ok: false, msg: '视频 ' + Math.round(dur) + ' 秒，超过 ' + VIDEO_MAX_SEC + ' 秒，请重拍' });
        }

        const now = new Date();
        const sub = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
        const dir = path.join(UPLOAD_DIR, sub);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const name = stamp + '.mp4';
        const dst = path.join(dir, name);
        const poster = path.join(dir, stamp + '.jpg');

        await videoSlot(async function () {
          /* scale=-2 保证高度偶数；autorotate 默认开，iPhone 竖拍不会躺倒 */
          await ffrun(FFMPEG, [
            '-hide_banner', '-loglevel', 'error', '-y', '-i', src,
            '-vf', "scale='min(1280,iw)':-2",
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27',
            '-profile:v', 'high', '-level', '4.0', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '64k', '-ac', '1',
            '-movflags', '+faststart', dst,
          ]);
          await ffrun(FFMPEG, [
            '-hide_banner', '-loglevel', 'error', '-y', '-ss', '0.3', '-i', dst,
            '-frames:v', '1', '-vf', "scale='min(640,iw)':-2", poster,
          ]).catch(function () { /* 封面失败不算失败，前端退化成黑块 + 时长 */ });
        });

        const size = fs.statSync(dst).size;
        const url = `/uploads/${sub}/${name}`;
        log(req.actor.id, 'video.upload',
          `${url} ${Math.round(buf.length / 1048576)}MB→${Math.round(size / 1048576)}MB ${Math.round(dur)}s`);
        res.json({ ok: true, url, poster: `/uploads/${sub}/${stamp}.jpg`, duration: Math.round(dur * 10) / 10, size });
      } catch (e) {
        const busy = e && e.code === 'VIDEO_BUSY';
        console.error('video.upload.fail', (e && e.message) || e);
        res.status(busy ? 429 : 500).json({ ok: false, msg: busy ? e.message : '视频处理失败，请重试或换个视频' });
      } finally {
        cleanup();
      }
    })();
  });

/* 旋转已上传的视频（2026-12-03）：手机上偶尔拍出"像素倒着但没写旋转元数据"的片子，
   ffmpeg 无从判断哪边是上，只能让人点一下。
   做法：按 90/180/270 重新转一份**新文件名**的视频（同 URL 会撞 30 天强缓存），
   旧文件不动，等 45 天清理收走。不重新上传，只重转。 */
app.post('/api/upload/video/rotate', requireAuth, function (req, res) {
  const url = String((req.body && req.body.url) || '');
  const deg = Number(req.body && req.body.deg);
  if ([90, 180, 270].indexOf(deg) < 0) return res.status(400).json({ ok: false, msg: '旋转角度只能是 90 / 180 / 270' });

  const rel = url.replace(/^\/+/, '');
  if (!/^uploads\/\d{6}\/[A-Za-z0-9_-]+\.mp4$/.test(rel)) {
    return res.status(400).json({ ok: false, msg: '不是本站的视频' });
  }
  const src = path.resolve(UPLOAD_DIR, rel.slice('uploads/'.length));
  if (src.indexOf(path.resolve(UPLOAD_DIR) + path.sep) !== 0) {
    return res.status(400).json({ ok: false, msg: '路径非法' });
  }
  if (!fs.existsSync(src)) return res.status(404).json({ ok: false, msg: '视频不存在或已过保留期' });

  const sub = path.basename(path.dirname(src));
  const dir = path.dirname(src);
  const stamp = Date.now().toString(36) + crypto.randomUUID().slice(0, 8);
  const dst = path.join(dir, stamp + '.mp4');
  const poster = path.join(dir, stamp + '.jpg');

  (async function () {
    try {
      /* 只改容器里的旋转矩阵，`-c copy` 不重编码：画面一帧没动，画质零损失，几十毫秒完成。
         这是相机、手机相册和播放器通用的做法（视频流本来就带方向元数据）。
         重复点就是角度累加：读当前矩阵 + deg，写回绝对值。 */
      const cur = await probeRotation(src);
      let next = (((cur + deg) % 360) + 360) % 360;
      if (next > 180) next -= 360;
      await videoSlot(async function () {
        await ffrun(FFMPEG, [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-display_rotation', String(next), '-i', src,
          '-c', 'copy', '-movflags', '+faststart', dst,
        ]);
        /* 封面要按"显示方向"出图：ffmpeg 解码时会自己套用矩阵（autorotate），所以这一步是正的 */
        await ffrun(FFMPEG, [
          '-hide_banner', '-loglevel', 'error', '-y', '-ss', '0.3', '-i', dst,
          '-frames:v', '1', '-vf', "scale='min(640,iw)':-2", poster,
        ]).catch(function () {});
      });
      const dur = await probeDuration(dst).catch(function () { return 0; });
      const outUrl = `/uploads/${sub}/${stamp}.mp4`;
      log(req.actor.id, 'video.rotate', `${rel} → ${outUrl} ${deg}°`);
      res.json({ ok: true, url: outUrl, poster: `/uploads/${sub}/${stamp}.jpg`, duration: Math.round(dur * 10) / 10, size: fs.statSync(dst).size });
    } catch (e) {
      try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (_) {}
      try { if (fs.existsSync(poster)) fs.unlinkSync(poster); } catch (_) {}
      const busy = e && e.code === 'VIDEO_BUSY';
      console.error('video.rotate.fail', (e && e.message) || e);
      res.status(busy ? 429 : 500).json({ ok: false, msg: busy ? e.message : '旋转失败，请重试' });
    }
  })();
});

/* ---------------- 管理员后台：门店与人员账号 ----------------
   后台 UI 早就有「+ 新增门店 / + 新增人员账号」和登录账号、登录密码输入框，
   但旧实现只把数据 push 进前端 state，users 表里没有记录 → 新建的号根本登不进去。
   这里把保存动作落到 users 表，并与 state_doc 在同一事务里保持一致。 */
const ACCOUNT_RE = /^[A-Za-z0-9._@-]{2,32}$/;
const withoutPwd = (o) => { const c = Object.assign({}, o); delete c.pwd; delete c.password; return c; };

function nextSerialId(box, prefix) {
  let max = 0;
  const re = new RegExp('^' + prefix + '(\\d+)$');
  for (const x of box) { const m = re.exec(x.id || ''); if (m) max = Math.max(max, Number(m[1])); }
  /* 同时看 users 表：state 与 users 可能不同步（异常中断、外部改库、清理不彻底），
     只按 state 算会生成已存在的 id → UNIQUE constraint failed: users.id → 500。
     （2026-10-22 实测：残留两个孤儿账号后，新增门店直接 500） */
  try {
    for (const r of db.prepare('SELECT id FROM users').all()) {
      const m = re.exec(r.id || '');
      if (m) max = Math.max(max, Number(m[1]));
    }
  } catch (_) { /* 表还没建时忽略 */ }
  return prefix + String(max + 1).padStart(2, '0');
}

/* ---------- 账号 ↔ 通讯录联动 ----------
   通讯录要「默认就有所有有账号的人」，所以账号一建就落一条联系人；
   之后改姓名/职务/电话也跟着更新（负责工作 duty 保留人工填写，不被覆盖）。
   联系人用 refId 反指账号，不用姓名匹配（重名会串）。 */
function contactFromAccount(type, row) {
  if (type === 'store') {
    if (!row.mgr) return null;
    return {
      refId: row.id, name: row.mgr, dept: '门店', title: row.name + ' 店长',
      duty: '本店事务对接', phone: row.phone || '', account: row.account, source: 'account',
    };
  }
  return {
    refId: row.id, name: row.name, dept: row.dept || '总部', title: row.title || '',
    duty: '待补充', phone: row.phone || '', account: row.account, source: 'account',
  };
}
function removeAutoContact(state, refId) {
  if (!Array.isArray(state.contacts)) return;
  state.contacts = state.contacts.filter((c) => !(c.refId === refId && c.source === 'account'));
}
function syncContact(state, type, row) {
  if (!Array.isArray(state.contacts)) state.contacts = [];
  /* 标记为「不在通讯录显示」的账号（boss 部门或 hiddenContacts）：撤掉自动联系人，改账号也不会再冒出来 */
  if (row && isBoss(row)) { removeAutoContact(state, row.id); return; }
  const fresh = contactFromAccount(type, row);
  /* 门店没填店长（或账号被清空）→ 撤掉自动联系人，别留一条空壳 */
  if (!fresh) { removeAutoContact(state, row && row.id); return; }
  const exist = state.contacts.find((c) => c.refId === row.id);
  if (exist) {
    Object.assign(exist, { name: fresh.name, dept: fresh.dept, title: fresh.title, phone: fresh.phone, account: fresh.account });
  } else {
    state.contacts.push(Object.assign({ id: 'C' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }, fresh));
  }
}

/** 新增 / 编辑 / 删除账号；返回 { ok, code, msg, version, state } */
function saveAccount(actor, kind, mode, id, patch) {
  if (kind !== 'store') return { ok: false, code: 410, msg: '旧总部账号维护已停用，请到人员页维护人员账号' };
  const type = 'store';
  const st = getState();
  if (!st) return { ok: false, code: 500, msg: '数据未初始化' };
  const state = st.state;
  const box = state.stores;
  patch = patch || {};

  /* ---- 删除 ---- */
  if (mode === 'delete') {
    const idx = box.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, code: 404, msg: '对象不存在' };
    /* 防止把最后一个管理员删掉，导致整个系统没人能改权限 */
    if (type === 'hq' && box[idx].admin) {
      const others = box.filter((x) => x.id !== id && x.admin && x.enabled !== false).length;
      if (others === 0) return { ok: false, code: 400, msg: '这是最后一个管理员账号，不能删除。请先把管理员权限交给别人。' };
    }
    box.splice(idx, 1);
    /* 2026-11-24：账号删了，通讯录里自动生成的那条也要跟着删（原来会留孤儿） */
    removeAutoContact(state, id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
  } else {
    /* ---- 新增 / 编辑 ---- */
    const account = String(patch.account || '').trim();
    const name = String(patch.name || '').trim();
    if (!name) return { ok: false, code: 400, msg: '请填写名称' };
    if (!ACCOUNT_RE.test(account)) return { ok: false, code: 400, msg: '登录账号只能由字母/数字/._@- 组成，2~32 位' };

    const dup = db.prepare('SELECT id FROM users WHERE account = ? COLLATE NOCASE').get(account);
    if (dup && dup.id !== id) return { ok: false, code: 409, msg: `账号 ${account} 已被使用（门店与总部不能同号）` };

    const pwdPlain = String(patch.pwd || '').trim();
    const enabled = patch.enabled === undefined ? true : !!patch.enabled;
    const profile = withoutPwd(Object.assign({}, patch, { type, account, name, enabled }));

    if (mode === 'create') {
      const newId = nextSerialId(box, type === 'store' ? 'ST' : 'HQ');
      const hash = bcrypt.hashSync(pwdPlain || DEFAULT_STORE_PWD, 10);
      /* 门店旧账号已停用（2026-12-11）：users 里一律 enabled=0；state 里的 enabled 只管界面显示 */
      const dbEnabled = type === 'store' ? 0 : (enabled ? 1 : 0);
      db.prepare('INSERT INTO users (id,type,account,pwd_hash,name,enabled,profile) VALUES (?,?,?,?,?,?,?)')
        .run(newId, type, account, hash, name, dbEnabled, JSON.stringify(Object.assign({}, profile, { id: newId })));
      box.push(Object.assign({}, profile, { id: newId, account, name, enabled }));
      id = newId;
      syncContact(state, type, box[box.length - 1]);
    } else {
      const row = box.find((x) => x.id === id);
      if (!row) return { ok: false, code: 404, msg: '对象不存在' };
      /* 最后一个管理员不许自我降权：否则后台永久进不去，只能靠服务器上的 grant_owner.js 救 */
      if (type === 'hq' && row.admin && patch.admin === false) {
        const others = box.filter((x) => x.id !== id && x.admin && x.enabled !== false).length;
        if (others === 0) return { ok: false, code: 400, msg: '这是最后一个管理员，不能取消管理员权限。请先给其他人开启管理员。' };
      }
      Object.assign(row, profile, { account, name, enabled });
      syncContact(state, type, row);
      const has = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
      if (has) {
        const dbEnabled2 = type === 'store' ? 0 : (enabled ? 1 : 0);
        db.prepare('UPDATE users SET account = ?, name = ?, enabled = ?, profile = ? WHERE id = ?')
          .run(account, name, dbEnabled2, JSON.stringify(row), id);
        /* 密码留空 = 不修改，避免「编辑门店信息」把密码重置成初始值 */
        if (pwdPlain) setPassword(id, pwdPlain);
      } else {
        /* 历史遗留：state 里有、users 里没有 → 顺手补建，否则永远登不进 */
        db.prepare('INSERT OR REPLACE INTO users (id,type,account,pwd_hash,name,enabled,profile) VALUES (?,?,?,?,?,?,?)')
          .run(id, type, account, bcrypt.hashSync(pwdPlain || DEFAULT_STORE_PWD, 10), name,
            type === 'store' ? 0 : (enabled ? 1 : 0), JSON.stringify(row));
      }
    }
  }

  /* 账号本身就是手机号 → 顺手按手机号绑钉钉（异步，失败不影响建账号）。
     注意 account 是上面「新增/编辑」分支里的局部变量，这里必须从 patch 重新取，
     否则删除分支或作用域外会 ReferenceError（2026-11-25 踩过，保存账号直接 500）。 */
  const autoAcc = mode === 'delete' ? '' : String((patch && patch.account) || '').trim();
  if (/^1\d{10}$/.test(autoAcc)) {
    require('./ding_login').bindByMobile(id, autoAcc)
      .then(r => log(id, 'ding.autobind', r.ok ? (r.dingName + ' ' + r.dingUserid) : r.reason))
      .catch(e => log(id, 'ding.autobind.fail', e.message));
  }

  /* state 改了必须推进版本号，否则前端下次 PUT 会撞 409。
     saveState 同一事务内完成 state_doc 与拆表镜像；镜像失败会整体回滚。 */
  const sr = saveState(state, st.version, actor.id);
  if (!sr.ok) return { ok: false, code: 409, msg: sr.code === 'VERSION_CONFLICT' ? '数据刚被别人改过，请重试' : (sr.msg || '保存失败') };
  const nextVersion = sr.version;

  log(actor.id, `admin.${type}.${mode}`, `${patch.account || id}`);
  return { ok: true, id, version: nextVersion, state };
}

app.post('/api/admin/store', requireAuth, (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, msg: '没有管理员权限' });
  const { mode, id, patch } = req.body || {};
  const r = saveAccount(req.actor, 'store', mode, id, patch);
  if (!r.ok) return res.status(r.code).json(r);
  res.json({ ok: true, id: r.id, version: r.version, state: clientState(r.state) });
});

/* 2026-12-21 Plan02：旧总部名单退役。账号维护统一走 /api/admin/people，不再写 state.hq。 */
app.post('/api/admin/hq', requireAuth, (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, msg: '没有管理员权限' });
  return res.status(410).json({ ok: false, code: 'DEPRECATED', msg: '旧总部账号维护接口已停用，请到人员页维护人员账号' });
});

/* 管理员重置密码：换店长时收回旧密码的唯一手段 */
app.post('/api/admin/password', requireAuth, (req, res) => {
  if (!req.actor.isAdmin) return res.status(403).json({ ok: false, msg: '没有管理员权限' });
  const { id, account, newPwd } = req.body || {};
  const pwd = String(newPwd || '').trim();
  if (pwd.length < 6) return res.status(400).json({ ok: false, msg: '新密码至少 6 位' });
  const row = id ? findUserById(id) : findUserByAccount(String(account || '').trim());
  if (!row) return res.status(404).json({ ok: false, msg: '账号不存在' });
  setPassword(row.id, pwd);
  log(req.actor.id, 'admin.pwd.reset', row.account);
  res.json({ ok: true, msg: `已重置 ${row.account} 的密码` });
});

/* ---------------- 任务完成记录：原子写（并发安全） ----------------
   为什么必须单独开接口：
     前端原来是「整份 state 覆盖 + 版本锁」，两家门店同时提交时，
     后写的那个会 409 并把先写的记录覆盖掉 → 实测丢数据。
   这里改成本服务端直接改 records 一条，Node 单线程 + better-sqlite3 同步写，
   两个请求天然串行，不存在读-改-写交错。 */
const _p2 = (n) => String(n).padStart(2, '0');
const _ymd = (d) => `${d.getFullYear()}-${_p2(d.getMonth() + 1)}-${_p2(d.getDate())}`;
const _startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const _addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const _startOfWeek = (d) => { const x = _startOfDay(d); const wd = (x.getDay() + 6) % 7; return _addDays(x, -wd); };
const _atTime = (dateStr, timeStr) => {
  const [y, m, dd] = dateStr.split('-').map(Number);
  const [hh, mm] = String(timeStr || '00:00').split(':').map(Number);
  return new Date(y, m - 1, dd, hh || 0, mm || 0, 0, 0);
};
/** 与前端 store.js 的 occDue 保持一致：算出某个任务在某天的截止时刻
    dueNextDay：每日任务的截止时刻落在次日（最晚 06:00），凌晨提交仍算前一天那一期 */
function occDue(task, date) {
  const d = _startOfDay(date);
  if (task.cycle === 'daily') return _atTime(_ymd(_addDays(d, task.dueNextDay ? 1 : 0)), task.time);
  if (task.cycle === 'weekly') return _atTime(_ymd(_addDays(_startOfWeek(d), (task.weekday || 7) - 1)), task.time);
  if (task.cycle === 'monthly') {
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return _atTime(_ymd(new Date(d.getFullYear(), d.getMonth(), Math.min(task.monthDay || 1, last))), task.time);
  }
  return new Date(task.deadline);
}
const _recId = () => 'R' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* 提交/修改完成：只动 records 这一条 */
app.post('/api/record/submit', requireAuth, (req, res) => {
  /* 2026-12-14：提交跟着「可见」走 —— 门店里看得见这条任务的人就能交（含被勾选的技术员/店员），
     提交记录留到人。身份不可见的任务连提交入口都没有，这里再兜一层。 */
  const { taskId, periodKey, text, images, links, videos, excuseReason } = req.body || {};
  if (!taskId || !periodKey) return res.status(400).json({ ok: false, msg: '缺少任务或周期标识' });
  if (!String(text || '').trim()) return res.status(400).json({ ok: false, msg: '请填写完成说明' });

  const storeId = req.actor.isStore ? req.actor.id : req.actor.storeId;
  const st = getState();
  if (!st) return res.status(500).json({ ok: false, msg: '数据未初始化' });
  const state = st.state;
  const task = (state.tasks || []).find((t) => t.id === taskId);
  if (!task || task.status !== 'active') return res.status(404).json({ ok: false, msg: '任务不存在或已停止' });

  /* 老门店账号（type=store）照旧放行；人员账号（含店长）一律按「看不看得见」判 */
  const isLegacyStore = req.actor.type === 'store';
  const staffOk = req.actor.type === 'staff' && !req.actor.isHq && !!req.actor.storeId
    && canSeeTask(Object.assign({}, req.actor, { isStore: true }), task);
  if (!isLegacyStore && !staffOk) return res.status(403).json({ ok: false, msg: '当前身份不能提交这条任务' });
  if (!task.storeIds.includes(storeId)) return res.status(403).json({ ok: false, msg: '该任务没有派给你的门店' });

  const key = String(periodKey);
  /* 2026-12-22 审计：periodKey 必须是当前合法期次，且 due 从该期次计算；
     不能靠任意字符串写未来/历史记录，也不能按当前时刻替代提交期次。 */
  const now = new Date();
  const curKey = periods.currentPeriodKey(task, now);
  if (key !== curKey) {
    return res.status(400).json({ ok: false, msg: '只能提交当前期次（' + curKey + '），不能提交 ' + key });
  }
  const due = occDue(task, now);
  /* 本期尚未生效（到期日早于生效日）→ 不允许提交，避免"刚发布就能交"的错乱
     次日截止的任务再挡一层：期次那天本身早于生效日的，直接拒（前端也是这么判的） */
  if (task.startDate) {
    const startTs = new Date(task.startDate + 'T00:00:00').getTime();
    if (due.getTime() < startTs) {
      return res.status(400).json({ ok: false, msg: '该任务本期尚未生效（' + task.startDate + ' 起执行），暂不能提交' });
    }
    if (task.cycle === 'daily' && task.dueNextDay && task.startDate && String(key) < String(task.startDate)) {
      return res.status(400).json({ ok: false, msg: '该任务本期尚未生效（' + task.startDate + ' 起执行），暂不能提交' });
    }
  }
  /* 已结束（结束日期早于本期到期日）→ 不允许提交，与前端任务列表/提醒保持一致 */
  if (task.cycle !== 'once' && task.stopDate) {
    const stopTs = periods.dateEndMs(task.stopDate);
    if (Number.isFinite(stopTs) && due.getTime() > stopTs) {
      return res.status(400).json({ ok: false, msg: '该任务已结束（结束日期 ' + task.stopDate + '），不能再提交' });
    }
  }
  const nowIso = new Date().toISOString();
  const late = new Date(nowIso).getTime() > due.getTime() + 60000;
  /* 延期原因只对本次「逾期提交」有效：按时提交忽略；逾期未填 = 普通逾期。
     填了 = 追加一条待发布人审批的申请；待审/驳回期间仍按逾期。 */
  const excuseText = timeliness.normalizeReason(excuseReason);
  if (late) {
    const excuseErr = timeliness.excuseReasonError(excuseText);
    if (excuseErr) return res.status(400).json({ ok: false, msg: excuseErr });
  }

  /* 2026-11-13：前端 30 张，服务端还写死 6 张 → 门店传 21 张只存 6 张（苏州一店反馈）。对齐到 30。
     2026-11-16：超限不再静默截断——截断会让门店以为交上了（旧版正是如此），改成直接拒绝并说清楚收到几张。 */
  const MAX_IMAGES = 30, MAX_LINKS = 30, MAX_VIDEOS = VIDEO_MAX_COUNT;
  if (Array.isArray(images) && images.length > MAX_IMAGES) {
    return res.status(400).json({
      ok: false,
      msg: '一次最多 ' + MAX_IMAGES + ' 张图片（本次收到 ' + images.length + ' 张），请删掉多余的再提交',
    });
  }
  if (Array.isArray(links) && links.length > MAX_LINKS) {
    return res.status(400).json({
      ok: false,
      msg: '一次最多 ' + MAX_LINKS + ' 个链接（本次收到 ' + links.length + ' 个），请删掉多余的再提交',
    });
  }
  if (Array.isArray(videos) && videos.length > MAX_VIDEOS) {
    return res.status(400).json({
      ok: false,
      msg: '一次最多 ' + MAX_VIDEOS + ' 个视频，请删掉多余的再提交',
    });
  }
  /* 视频（2026-12-03）：只认本站转码落盘的 uploads/*.mp4 + 同目录封面 jpg，别的一律丢掉，
     避免有人把任意外链塞进记录里。
     ⚠️ 旧缓存页面（v1.2.0 之前）提交时 body 里没有 videos 字段 —— 那不是"用户删光了"，
     必须原样保留库里的视频，否则门店改一次提交就把已传的视频抹掉（图片丢过一回）。 */
  const hasVideos = Object.prototype.hasOwnProperty.call(req.body || {}, 'videos');
  let vids = null;
  if (hasVideos) {
    vids = (Array.isArray(videos) ? videos : []).slice(0, MAX_VIDEOS).map(function (v) {
      const u = String((v && v.url) || '').replace(/^\/+/, '');
      const p = String((v && v.poster) || '').replace(/^\/+/, '');
      return {
        url: /^uploads\/[A-Za-z0-9_\-./]+\.mp4$/i.test(u) ? u : '',
        poster: /^uploads\/[A-Za-z0-9_\-./]+\.jpe?g$/i.test(p) ? p : '',
        duration: Math.max(0, Math.round(Number(v && v.duration) || 0)),
        size: Math.max(0, Math.round(Number(v && v.size) || 0)),
      };
    }).filter(function (v) { return v.url; });
  }
  const payload = {
    text: String(text).trim(),
    images: Array.isArray(images) ? images.slice(0, MAX_IMAGES) : [],
    links: Array.isArray(links) ? links.slice(0, MAX_LINKS) : [],
  };
  /* vids === null 表示旧页面没带这个字段：payload 里干脆不放 videos，
     Object.assign 就不会覆盖已有值 */
  if (vids) payload.videos = vids;

  /* 记录级改动也要进 changelog（原先 capture 在修改之后，且不含 records）。 */
  const _beforeSync = (function () { try { return require('./changelog').capture(state); } catch (e) { return null; } })();
  if (!Array.isArray(state.records)) state.records = [];
  const idx = state.records.findIndex((r) => r.taskId === taskId && r.storeId === storeId && r.periodKey === key);
  /* 2026-11-14：判定已定案（不要求重做，含所有每日任务）→ 本期不允许再提交，
     否则前端藏了按钮、旧页面或接口直调还能把结论盖掉 */
  if (idx >= 0) {
    const openV = ((state.records[idx].verdicts) || []).filter((v) => !v.resolvedAt).pop();
    if (openV && openV.needRedo !== true) {
      return res.status(400).json({
        ok: false,
        msg: (task.cycle === 'daily' ? '每日任务被判定后不支持重新提交' : '这一期已被判定，且不要求重做，不能再提交')
          + '；如有异议请联系发布人',
      });
    }
    if (openV && openV.redoDue) {
      const redoTs = new Date(openV.redoDue).getTime();
      if (isFinite(redoTs) && Date.now() > redoTs) {
        return res.status(400).json({
          ok: false,
          msg: '重做已超过 24 小时窗口（截止 ' + new Date(redoTs).toLocaleString('zh-CN', { hour12: false }) + '），请联系发布人',
        });
      }
    }
  }
  let rec;
  let resolvedVerdict = null;
  if (idx >= 0) {
    rec = state.records[idx];
    const firstSubmittedAt = rec.firstSubmittedAt || rec.doneAt || nowIso;
    Object.assign(rec, payload, { doneAt: nowIso, late, editedAt: nowIso, firstSubmittedAt: firstSubmittedAt });
    /* 修改提交 = 新的提交版本。旧版本上待审或已批准的延期结论不带过来；
       历史申请保留，新填了原因就追加一条新的 pending。 */
    timeliness.supersedeCurrent(rec, nowIso);
    if (late && excuseText) {
      if (!Array.isArray(rec.excuses)) rec.excuses = [];
      rec.excuses.push(timeliness.makeExcuse(excuseText, req.actor, nowIso));
    }
    /* 2026-11-14 判定整改：门店重交即视为已按判定整改，结掉未结的判定。
       判定条目保留在 rec.verdicts 里 —— 警告/不合格次数要永久计入考核，不能删。 */
    if (Array.isArray(rec.verdicts)) {
      const open = rec.verdicts.filter((v) => !v.resolvedAt).pop();
      if (open) {
        open.resolvedAt = nowIso;
        open.resolvedBy = req.actor.id;
        open.resolvedLate = late;
        resolvedVerdict = open;
      }
    }
  } else {
    rec = Object.assign({
      id: _recId(), taskId, storeId, periodKey: key, due: due.toISOString(),
      doneAt: nowIso, firstSubmittedAt: nowIso, late, by: req.actor.mgr || req.actor.name || '',
      /* 2026-12-11 留痕到人：人员账号提交时记 personId + 姓名（门店名另存，老的 by 兼容不动） */
      byPersonId: req.actor.type === 'staff' ? req.actor.personId || req.actor.id : '',
      byName: req.actor.type === 'staff' ? req.actor.name : '',
      byStore: req.actor.type === 'staff' ? req.actor.storeName || '' : '',
    }, payload);
    if (late && excuseText) rec.excuses = [timeliness.makeExcuse(excuseText, req.actor, nowIso)];
    state.records.push(rec);
  }

  const sr = saveState(state, st.version, req.actor.id);
  if (!sr.ok) {
    if (sr.code === 'VERSION_CONFLICT') {
      const fresh = getState();
      return res.status(409).json({ ok: false, code: 'VERSION_CONFLICT', version: fresh && fresh.version, state: fresh && clientState(fresh.state), msg: '数据已被他人更新，请重试' });
    }
    return res.status(500).json({ ok: false, msg: sr.msg || '保存失败' });
  }
  if (_beforeSync) { try { require('./changelog').commit(_beforeSync, state, req.actor.id); } catch (e) {} }
  try { require('./snapshots').snapshot(state, sr.version, req.actor.id, '记录提交'); } catch (e) {}
  log(req.actor.id, 'record.submit', `${taskId}/${key}${late ? ' 逾期' : ''}${timeliness.isPendingExcuse(rec) ? ' · 延期理由待审批' : ''}${resolvedVerdict ? ' · 已整改' : ''}`);
  res.json({ ok: true, record: rec, version: sr.version, resolvedVerdict: resolvedVerdict });
});

/* 撤销完成 */
app.post('/api/record/revoke', requireAuth, (req, res) => {
  /* 2026-12-14：门店切人员账号后撤销也要跟着门店身份走 —— 原来只认旧店号（isStore），
     店长撤销被 403。人员账号在门店部门时 isStore=true，这条兜底覆盖管理组/技术主管。
     判定过的记录仍然不许撤销，下面照旧拦。 */
  const legacyStore = req.actor.type === 'store' && req.actor.isStore;
  const staffInStore = req.actor.type === 'staff' && !req.actor.isHq
    && !!req.actor.storeId && req.actor.storeId !== 'HQ';
  if (!legacyStore && !staffInStore) return res.status(403).json({ ok: false, msg: '只有门店身份可以撤销提交' });
  /* 2026-12-22 审计：撤销是管理动作，只给店长/管理组或管理员；店员/技术员不可撤销他人提交。 */
  if (!legacyStore && !req.actor.isAdmin
    && !(req.actor.tier === '店长' || req.actor.tier === '管理组')) {
    return res.status(403).json({ ok: false, msg: '只有店长或管理组可以撤销提交' });
  }
  const { taskId, periodKey } = req.body || {};
  if (!taskId || !periodKey) return res.status(400).json({ ok: false, msg: '缺少任务或周期标识' });

  const st = getState();
  if (!st) return res.status(500).json({ ok: false, msg: '数据未初始化' });
  const state = st.state;
  /* 人员账号：只有「看得见这条任务」的人才能撤销（店员/技术员没资格，跟提交同一套判定） */
  const _task = (state.tasks || []).find((t) => t.id === taskId);
  if (!_task) return res.status(404).json({ ok: false, msg: '任务不存在' });
  if (req.actor.type === 'staff' && !req.actor.isHq
    && !canSeeTask(Object.assign({}, req.actor, { isStore: true }), _task)) {
    return res.status(403).json({ ok: false, msg: '当前身份看不到这条任务，不能撤销' });
  }
  /* 已停止任务和已过期期次不能再通过撤销抹掉历史；当期提交仍由店长/管理组处理。 */
  if (_task.status !== 'active') return res.status(400).json({ ok: false, msg: '任务已停止，不能撤销历史提交' });
  const curKey = periods.currentPeriodKey(_task, new Date());
  if (String(periodKey) !== curKey) {
    return res.status(400).json({ ok: false, msg: '只能撤销当前期次的提交（' + curKey + '）' });
  }
  /* 2026-11-14：已被判定的提交不允许撤销 —— 否则门店点一下撤销就能把警告/不合格抹掉 */
  const target = (state.records || []).find(
    (r) => r.taskId === taskId && r.storeId === req.actor.id && r.periodKey === String(periodKey)
  );
  if (target && Array.isArray(target.verdicts) && target.verdicts.length > 0) {
    /* 判定次数必须永久留档：不仅未结案判定要拦，已整改结案的记录也不能靠撤销抹掉历史 */
    return res.status(400).json({ ok: false, msg: '这一期已有判定记录，不能撤销提交；如需修改请直接重新提交' });
  }
  const _beforeSync = (function () { try { return require('./changelog').capture(state); } catch (e) { return null; } })();
  const before = (state.records || []).length;
  state.records = (state.records || []).filter(
    (r) => !(r.taskId === taskId && r.storeId === req.actor.id && r.periodKey === String(periodKey))
  );
  if (state.records.length === before) return res.status(404).json({ ok: false, msg: '没有找到这条提交记录' });

  const sr = saveState(state, st.version, req.actor.id);
  if (!sr.ok) {
    if (sr.code === 'VERSION_CONFLICT') return res.status(409).json({ ok: false, code: 'VERSION_CONFLICT', version: sr.version, msg: '数据已被他人更新，请重试' });
    return res.status(500).json({ ok: false, msg: sr.msg || '保存失败' });
  }
  if (_beforeSync) { try { require('./changelog').commit(_beforeSync, state, req.actor.id); } catch (e) {} }
  try { require('./snapshots').snapshot(state, sr.version, req.actor.id, '撤销提交'); } catch (e) {}
  log(req.actor.id, 'record.revoke', `${taskId}/${periodKey}`);
  res.json({ ok: true, version: sr.version });
});

/* ---------------- 判定：不合格 / 警告（2026-11-14） ----------------
   不合格 = 做了但没达到要求，必须写原因；
   警告   = 没做却点了提交，不写原因（语义固定）；
   两种都可以要求重做（每日任务除外 —— 次日就是新一期，重做没有意义）。
   重做窗口 24 小时，从判定时刻起算；门店重交后判定自动结案，但次数永久保留。 */
const VERDICT_REDO_MS = 24 * 3600 * 1000;

app.post('/api/record/verdict', requireAuth, (req, res) => {
  const a = req.actor || {};
  if (!a.isHq) return res.status(403).json({ ok: false, msg: '只有总部账号可以判定' });
  const { taskId, storeId, periodKey, kind, reason, needRedo } = req.body || {};
  if (!taskId || !storeId || !periodKey) return res.status(400).json({ ok: false, msg: '缺少任务、门店或周期标识' });
  if (kind !== 'fail' && kind !== 'warn') return res.status(400).json({ ok: false, msg: '判定类型只能是 fail（不合格）或 warn（警告）' });

  const st = getState();
  if (!st) return res.status(500).json({ ok: false, msg: '数据未初始化' });
  const state = st.state;
  const task = (state.tasks || []).find((t) => t.id === taskId);
  if (!task) return res.status(404).json({ ok: false, msg: '任务不存在' });
  if (task.creatorId !== a.id && !a.isAdmin && !a.isCommittee) {
    return res.status(403).json({ ok: false, msg: '只有任务发布人、管理员或管委会可以判定' });
  }
  /* 隐私任务：只有发布人 + 管理员能判定（2026-11-16） */
  if (task.privacy && !(task.creatorId === a.id || a.isAdmin)) {
    return res.status(403).json({ ok: false, msg: '隐私任务只有发布人和管理员可以判定' });
  }
  const rec = (state.records || []).find(
    (r) => r.taskId === taskId && r.storeId === storeId && r.periodKey === String(periodKey)
  );
  if (!rec) return res.status(400).json({ ok: false, msg: '这一期门店还没提交，不能判定（没交就是逾期，系统自己算）' });
  if ((rec.verdicts || []).some((v) => !v.resolvedAt)) {
    return res.status(400).json({ ok: false, msg: '这一期已有未结案的判定，请等门店整改后再判定' });
  }
  const why = String(reason || '').trim();
  if (kind === 'fail' && !why) return res.status(400).json({ ok: false, msg: '判定不合格必须写原因' });

  const daily = task.cycle === 'daily';
  const redo = !daily && needRedo !== false;
  const nowIso = new Date().toISOString();
  const _beforeSync = (function () { try { return require('./changelog').capture(state); } catch (e) { return null; } })();
  const v = {
    kind: kind,
    at: nowIso,
    by: a.id,
    byName: a.name || '',
    reason: kind === 'fail' ? why : '',
    needRedo: redo,
    redoDue: redo ? new Date(Date.now() + VERDICT_REDO_MS).toISOString() : null,
    resolvedAt: null,
  };
  if (!Array.isArray(rec.verdicts)) rec.verdicts = [];
  rec.verdicts.push(v);

  const sr = saveState(state, st.version, req.actor.id);
  if (!sr.ok) {
    if (sr.code === 'VERSION_CONFLICT') return res.status(409).json({ ok: false, code: 'VERSION_CONFLICT', version: sr.version, msg: '数据已被他人更新，请重试' });
    return res.status(500).json({ ok: false, msg: sr.msg || '保存失败' });
  }
  if (_beforeSync) { try { require('./changelog').commit(_beforeSync, state, req.actor.id); } catch (e) {} }
  try { require('./snapshots').snapshot(state, sr.version, req.actor.id, '记录判定'); } catch (e) {}
  log(req.actor.id, kind === 'warn' ? 'record.warn' : 'record.reject', `${taskId}/${storeId}/${periodKey}${redo ? ' · 要求重做' : ''}`);
  res.json({ ok: true, verdict: v, version: sr.version });
});

/* ---------------- 逾期理由审批（只认这条任务的发布人） ----------------
   通过 → 考核口径视同按时（按正常提交计，不再扣逾期分）；
   驳回 → 仍按逾期提交。
   服务端是唯一裁判：原始 rec.late 永不改写，门店、其他总部账号（含管委会/管理员）
   都不能代替发布人点这个接口；管理员仅在后台做账号交接，不默认拥有审批权。 */
app.post('/api/record/excuse', requireAuth, (req, res) => {
  const a = req.actor || {};
  const { taskId, storeId, periodKey, excuseId, decision } = req.body || {};
  if (!taskId || !storeId || !periodKey || !excuseId) {
    return res.status(400).json({ ok: false, msg: '缺少任务、门店、周期或申请标识' });
  }
  if (decision !== 'approve' && decision !== 'reject') {
    return res.status(400).json({ ok: false, msg: '审批结果只能是 approve（通过）或 reject（驳回）' });
  }
  if (!a.isHq) return res.status(403).json({ ok: false, msg: '只有任务发布人可以审批这条延期理由' });
  const st = getState();
  if (!st) return res.status(500).json({ ok: false, msg: '数据未初始化' });
  const state = st.state;
  const task = (state.tasks || []).find((t) => t.id === taskId);
  if (!task) return res.status(404).json({ ok: false, msg: '任务不存在' });
  /* 只认 creatorId 本人；管理员、管委会、其他发布人的 HQ 账号一律 403。 */
  if (task.creatorId !== a.id) {
    return res.status(403).json({ ok: false, msg: '只有这条任务的发布人可以审批' });
  }
  const rec = (state.records || []).find(
    (r) => r.taskId === taskId && r.storeId === storeId && r.periodKey === String(periodKey)
  );
  if (!rec) return res.status(404).json({ ok: false, msg: '没有找到这条提交记录' });
  const cur = timeliness.currentExcuse(rec);
  if (!cur) return res.status(400).json({ ok: false, msg: '这条提交没有延期申请' });
  if (cur.status !== 'pending') {
    return res.status(400).json({
      ok: false, code: 'ALREADY_DECIDED',
      msg: cur.status === 'approved' ? '这条延期申请已经审批通过，请勿重复操作'
        : cur.status === 'rejected' ? '这条延期申请已经被驳回，请勿重复操作'
        : '这条申请已被新的提交版本取代，请刷新后查看最新申请',
    });
  }
  if (String(cur.id) !== String(excuseId)) {
    return res.status(409).json({ ok: false, code: 'STALE_EXCUSE', msg: '门店刚刚更新了提交，请刷新后审批最新申请' });
  }
  if (!rec.late) return res.status(400).json({ ok: false, msg: '这条提交原本按时，不属于延期审批范围' });

  const _beforeSync = (function () { try { return require('./changelog').capture(state); } catch (e) { return null; } })();
  const nowIso = new Date().toISOString();
  const approved = decision === 'approve';
  cur.status = approved ? 'approved' : 'rejected';
  cur.decidedAt = nowIso;
  cur.decidedBy = a.personId || a.id || '';
  cur.decidedByName = a.name || '';
  rec.updatedAt = nowIso;

  const sr = saveState(state, st.version, req.actor.id);
  if (!sr.ok) {
    if (sr.code === 'VERSION_CONFLICT') {
      return res.status(409).json({ ok: false, code: 'VERSION_CONFLICT', version: sr.version, msg: '数据已被他人更新，请刷新后重试' });
    }
    return res.status(500).json({ ok: false, msg: sr.msg || '保存失败' });
  }
  if (_beforeSync) { try { require('./changelog').commit(_beforeSync, state, req.actor.id); } catch (e) {} }
  try { require('./snapshots').snapshot(state, sr.version, req.actor.id, approved ? '逾期理由审批通过' : '逾期理由审批驳回'); } catch (e) {}
  log(req.actor.id, approved ? 'record.excuse.approve' : 'record.excuse.reject',
    `${taskId}/${storeId}/${periodKey}/${cur.id}${approved ? ' 通过' : ' 驳回'}`);
  res.json({ ok: true, version: sr.version, record: rec, excuse: cur });
});

/* ---------------- 任务批量导入（独立模块，代码全在 import-module/ 里） ---------------- */
require('../import-module')(app, { requireAuth, getState, saveState, log });

/* ---------------- 静态前端 ---------------- */
/* 开发/迭代期不缓存 JS/CSS，避免浏览器拿旧文件；HTML 也设 no-cache */
/* ---------------- 静态压缩与缓存（2026-12-14 重做） ----------------
   域名走的是对方反代，它不转发 Accept-Encoding，也不转发 ETag（实测），
   所以 gzip 只能在服务端强制发，缓存只能靠 max-age。这里在内存里压一次并按
   mtime 缓存，不再依赖部署时生成的 .gz 文件（12-14 发版把 .gz 清掉过）。 */
const _gzCache = new Map();
app.use(function (req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (!/\.(js|css)$/i.test(req.path)) return next();
  let rel;
  try { rel = decodeURIComponent(req.path).replace(/^\/+/, ''); } catch (e) { return next(); }
  const file = path.join(WEB_DIR, rel);
  if (file.indexOf(WEB_DIR + path.sep) !== 0) return next();
  let st;
  try { st = fs.statSync(file); } catch (e) { return next(); }
  if (!st.isFile()) return next();
  const key = file + '|' + st.mtimeMs + '|' + st.size;
  let buf = _gzCache.get(key);
  if (!buf) {
    try { buf = _zlib.gzipSync(fs.readFileSync(file), { level: 9 }); }
    catch (e) { return next(); }
    if (_gzCache.size > 80) _gzCache.clear();
    _gzCache.set(key, buf);
  }
  const ext = path.extname(file).toLowerCase();
  res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Content-Type', ext === '.css'
    ? 'text/css; charset=UTF-8' : 'application/javascript; charset=UTF-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Content-Length', String(buf.length));
  if (req.method === 'HEAD') return res.end();
  res.end(buf);
});

app.use(express.static(WEB_DIR, {
  extensions: ['html'],
  setHeaders: (res, filePath) => {
    if (/\.(js|css|html)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.get('/', (req, res) => res.sendFile(path.join(WEB_DIR, 'index.html')));

/* ---------------- 钉钉自动同步：每天 07:30 ----------------
   DING_AUTO_SYNC=0 可关闭；DING_AUTO_SYNC_AT=HH:MM 可改时间。
   手动“刷新通讯录”继续可用；两者共用 handleDingRefresh。 */
function _fakeDingRes() {
  const r = { statusCode: 200, payload: null };
  r.status = (code) => { r.statusCode = code; return r; };
  r.json = (body) => { r.payload = body; return r; };
  return r;
}
async function runDingAutoSyncOnce() {
  const res = _fakeDingRes();
  await handleDingRefresh({ actor: { id: 'system' }, body: {} }, res, true);
  const out = res.payload || {};
  if (out.ok) {
    const s = (out.provision && out.provision.stat) || {};
    const sum = {
      count: out.count, created: s.created || 0, hqCreated: s.hqCreated || 0,
      hqUpdated: s.hqUpdated || 0, updated: s.updated || 0,
      deactivated: (out.offboarded && out.offboarded.changes) || 0,
    };
    log('system', 'ding.auto_sync', JSON.stringify(sum));
    console.log('[cwsj] 钉钉自动同步完成 ' + JSON.stringify(sum));
  } else {
    log('system', 'ding.auto_sync.fail', out.msg || '没有返回结果');
    console.error('[cwsj] 钉钉自动同步失败：' + (out.msg || '没有返回结果'));
  }
}
function startDingAutoSync() {
  if (String(process.env.DING_AUTO_SYNC || '1') === '0') {
    console.log('[cwsj] 钉钉自动同步     已关闭（DING_AUTO_SYNC=0）');
    return;
  }
  const rawAt = String(process.env.DING_AUTO_SYNC_AT || '07:30');
  const m = /^(\d{1,2}):(\d{2})$/.exec(rawAt);
  let hh = 7, mm = 30;
  if (m && Number(m[1]) <= 23 && Number(m[2]) <= 59) {
    hh = Number(m[1]); mm = Number(m[2]);
  } else {
    console.warn('[cwsj] DING_AUTO_SYNC_AT 格式不对，改用 07:30');
  }
  const schedule = () => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
    const delay = next.getTime() - now.getTime();
    const t = setTimeout(async () => {
      try { await runDingAutoSyncOnce(); }
      catch (e) {
        log('system', 'ding.auto_sync.fail', e.message || String(e));
        console.error('[cwsj] 钉钉自动同步异常：' + (e.message || e));
      } finally { schedule(); }
    }, delay);
    if (t.unref) t.unref();
  };
  console.log(`[cwsj] 钉钉自动同步     每天 ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
  schedule();
}

/* ---------------- 启动 ---------------- */
const info = seedIfEmpty();
try {
  const rep = split.verifyAndRepair();
  if (rep && rep.repaired) console.log('[cwsj] 拆表镜像已按 state_doc 自动修复：' + rep.reason);
} catch (e) {
  console.error('[cwsj] split 对账失败：' + (e.message || e));
  log('system', 'split.repair.fail', e.message || String(e));
}
app.listen(PORT, process.env.HOST || '0.0.0.0', () => {
  console.log(`[cwsj] 服务已启动  http://0.0.0.0:${PORT}`);
  console.log(`[cwsj] 静态前端    ${WEB_DIR}`);
  console.log(`[cwsj] 数据库      ${DB_PATH}`);
  console.log(`[cwsj] 种子导入    ${info.seeded ? `完成（门店 ${info.stores} / 总部 ${info.hq}）` : '已有数据，跳过'}`);
  startDingAutoSync();
});
