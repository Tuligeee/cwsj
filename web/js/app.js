/* 测试环境横幅：只在 /cwsj-stg/ 路径下注入，避免把"测试环境"字样带到正式环境（2026-11-16）
   以前是写死在 index.html 里的，结果随部署一起带进了正式库。 */
(function stgBanner() {
  try {
    if (!/\/cwsj-stg(\/|$)/.test(location.pathname)) return;
    const b = document.createElement('div');
    b.id = 'stg-banner';
    b.textContent = '测试环境 · 数据为生产副本 · 改动不影响正式系统';
    b.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#F59E0B;color:#231a00;font:600 12px/1.6 -apple-system,PingFang SC,sans-serif;text-align:center;padding:4px 8px;';
    /* 横幅是 fixed 的，会盖住左侧栏底部的「切换门店」；只在这个环境给底部留出空间 */
    const st = document.createElement('style');
    st.textContent = '.side-foot{padding-bottom:42px}';
    (document.head || document.documentElement).appendChild(st);
    if (document.body) document.body.appendChild(b);
    else document.addEventListener('DOMContentLoaded', () => document.body.appendChild(b));
  } catch (e) { /* 横幅失败不影响主流程 */ }
})();
/* =========================================================
   app.js — 登录、路由、导航、提醒中心
   ========================================================= */

const ROUTES = {
  store: [
    {
      /* 周期不再拆成 4 个导航项，合并成一个「我的任务」页，页内用「今日/本周/本月/全部」筛选
         专项任务(once) 排序规则不同，保留为独立入口 */
      g: '我的任务', items: [{
        id: 'tasks', label: '我的任务', iconKey: 'checklist',
        /* 2026-11-11：周期筛选移到左侧导航，折叠展示（手机端仍是顶部药丸） */
        children: [
          { period: 'today', label: '今日' },
          { period: 'week', label: '本周' },
          { period: 'month', label: '本月' },
          { period: 'once', label: '专项' },
          { period: 'all', label: '全部' }
        ]
      }]
    },
    {
      g: '需求与协同', items: [
        { id: 'demands', label: '我的提需', iconKey: 'inbox' },
        { id: 'contacts', label: '通讯录', iconKey: 'book' }
      ]
    },
    { g: '数据', items: [{ id: 'mystats', label: '我的数据', iconKey: 'chart' }] },
    { g: '更多', items: window.innerWidth <= 900 ? [{ id: 'more', label: '更多', iconKey: 'more' }] : [] },
    /* 工作台（2026-11-16）：单独一组「工具」，先只放入口，工具以后再往里加（见 view-workbench.js） */
    { g: '工具', items: [{ id: 'workbench', label: '工作台', iconKey: 'grid' }] }
  ],
  hq: [
    /* 任务在前、门店提需在后（2026-11-06 调整顺序） */
    {
      g: '任务管理', items: [
        {
          id: 'hq-tasks', label: '任务管理', iconKey: 'checklist',
          /* 2026-11-11：任务类型移到左侧导航，折叠展示（手机端仍是顶部药丸） */
          children: [
            { cycle: 'daily', label: '每日必做' },
            { cycle: 'weekly', label: '每周必做' },
            { cycle: 'monthly', label: '每月必做' },
            { cycle: 'once', label: '专项任务' },
            { cycle: 'all', label: '全部' }
          ]
        },
        { id: 'hq-board', label: '任务督办看板', iconKey: 'board' },
        { id: 'hq-excuses', label: '逾期审批', iconKey: 'alert' }
      ]
    },
    {
      g: '门店协同', items: [
        { id: 'hq-demands', label: '门店提需', iconKey: 'inbox' }
      ]
    },
    {
      g: '公司', items: [
        { id: 'hq-contacts', label: '通讯录', iconKey: 'book' },
        { id: 'hq-stats', label: '数据统计与考核', iconKey: 'chart' },
        { id: 'admin', label: '管理员后台', iconKey: 'shield', admin: true }
      ]
    },
    { g: '更多', items: window.innerWidth <= 900 ? [{ id: 'more', label: '更多', iconKey: 'more' }] : [] },
    /* 工作台（2026-11-16）：单独一组「工具」，先只放入口，工具以后再往里加（见 view-workbench.js） */
    { g: '工具', items: [{ id: 'workbench', label: '工作台', iconKey: 'grid' }] }
  ]
};

const PAGE_TITLE = {
  workbench: ['工作台', '常用工具集中在这里'],
  'staff-tasks': ['我的任务', '本店任务与提交记录 · 提交记录记到人'],
  'staff-demands': ['门店提需', '向管理公司各部门提需求，管委会评估后派发责任人'],
  'staff-stats': ['数据统计与考核', '本店任务完成情况与考核得分'],
  'staff-log': ['系统日志', '只有本店的人和本店账号的操作'],
  tasks: ['我的任务', '左侧「我的任务」展开可选今日 / 本周 / 本月 / 全部 · 临期标黄 · 逾期标红'],
  once: ['专项任务', '只下发一次的任务；未完成的按截止时间置顶'],
  demands: ['我的提需', '向管理公司各部门提需求，管委会评估后派发责任人'],
  contacts: ['通讯录', '什么事找谁 · 由人事部维护'],
  mystats: ['我的数据', '门店任务完成情况统计，用于考核'],
  'hq-demands': ['门店提需', '评估 → 派发 → 处理 → 门店确认'],
  'hq-tasks': ['任务管理', '左侧「任务管理」展开可选每日/每周/每月/专项/全部 · 默认看我发布的'],
  'hq-board': ['任务督办看板', '任务 × 门店矩阵，快速定位逾期门店'],
  'hq-excuses': ['逾期审批', '发布人审批本任务的延期理由 · 通过视同按时，驳回仍计逾期'],
  'hq-contacts': ['通讯录', '管理公司各部门职责与对接人 · 由人事部维护'],
  'hq-stats': ['数据统计与考核', '门店任务完成 + 管理公司需求处理数据'],
  admin: ['管理员后台', '部门 · 人员 · 操作日志 · 钉钉提醒'],
  more: ['更多', '手机端未放进底部导航的页面']
};

let currentRoute = null;

/* ---------------- 人员身份（2026-11-30） ----------------
   手机号登录进来的人是 type='staff'：me.id 仍然是门店 id，
   但菜单不按"门店/总部"两套切，而是按服务端下发的 caps 生成。 */
function isStaffUser() { return !!(me && me.type === 'staff' && !me.isHq); }
function hasCap(c) { return !!(me && Array.isArray(me.caps) && me.caps.indexOf(c) >= 0); }

function staffRoutes() {
  /* 2026-12-14：门店端整页回到旧版式 —— 路由 id 与门店账号完全一致（tasks / demands / mystats / more），
     页面直接复用 PAGE_STORE，人员身份只用来按 caps 决定显示哪些入口。
     这样店长、管理组、技术、店员看到的都是同一套卡片式「我的任务」。 */
  const groups = [];
  if (hasCap('store.tasks.view')) {
    groups.push({ g: '我的任务', items: [{
      id: 'tasks', label: '我的任务', iconKey: 'checklist',
      children: [
        { period: 'today', label: '今日' },
        { period: 'week', label: '本周' },
        { period: 'month', label: '本月' },
        { period: 'once', label: '专项' },
        { period: 'all', label: '全部' }
      ]
    }] });
  }
  const coop = [];
  if (hasCap('store.demand')) coop.push({ id: 'demands', label: '我的提需', iconKey: 'inbox' });
  if (hasCap('contacts')) coop.push({ id: 'contacts', label: '通讯录', iconKey: 'book' });
  if (coop.length) groups.push({ g: '需求与协同', items: coop });
  const data = [];
  if (hasCap('store.stats')) data.push({ id: 'mystats', label: '我的数据', iconKey: 'chart' });
  /* 系统日志是人员体系新加的能力，旧版式里没有；保留，放在数据组末尾 */
  if (hasCap('store.log')) data.push({ id: 'staff-log', label: '系统日志', iconKey: 'shield' });
  if (data.length) groups.push({ g: '数据', items: data });
  groups.push({ g: '更多', items: window.innerWidth <= 900 ? [{ id: 'more', label: '更多', iconKey: 'more' }] : [] });
  if (hasCap('workbench')) {
    groups.push({ g: '工具', items: [{ id: 'workbench', label: '工作台', iconKey: 'grid' }] });
  }
  return groups;
}
function landingRoute() {
  if (isStaffUser()) return hasCap('store.tasks.view') ? 'tasks' : 'workbench';
  return isStore() ? 'tasks' : 'hq-tasks';
}

/* ---------------- 导航徽标 ---------------- */
function navBadge(id) {
  if (!me) return 0;
  if (isStoreSide()) {
    /* 合并成一个「我的任务」入口后，徽标 = 今日 + 逾期未完成 的数量 */
    if (id === 'tasks') {
      const b = storeBuckets(me.id, new Date());
      return b.today.filter(x => x.status !== 'done' && x.status !== 'late').length;
    }
    if (id === 'demands') {
      return visibleDemands().filter(d => d.storeId === me.id && d.status === 'completed').length;
    }
  } else {
    if (id === 'hq-excuses') return pendingExcuseCount();
    if (id === 'hq-demands') {
      let n = 0;
      if (isCommittee()) n += visibleDemands().filter(d => d.status === 'pending' || d.status === 'approved').length;
      n += visibleDemands().filter(d => d.assign && d.assign.toId === me.id && d.status === 'assigned').length;
      return n;
    }
  }
  return 0;
}

/* ---------------- 渲染应用骨架 ---------------- */
function renderApp() {
  /* 人员身份：手机上要保留「工作台」入口（CSS 里按这个类放行） */
  document.body.classList.toggle('staff-mode', isStaffUser());
  $('#app').classList.remove('hidden');
  $('#login-view').classList.add('hidden');
  renderSideFoot();
  renderUserChip();
  /* 刷新后统一落在「任务管理」（门店端落「我的任务」），不再从门店提需进 */
  go(currentRoute || landingRoute(), true);
}
function renderSideFoot() {
  const f = $('#side-foot');
  clear(f);
  const curStoreName = (me && me.storeId && typeof getStore === 'function' && getStore(me.storeId))
    ? getStore(me.storeId).name : (me && me.storeName) || '';
  const who = isStaffUser()
    ? (me.name + ' · ' + (curStoreName || '') + ' · ' + (me.tier || me.role || ''))
    : (isStore() ? (me.name + ' · 店长 ' + me.mgr) : (me.name + ' · ' + me.dept + ' ' + me.title));
  f.appendChild(h('div', {}, [
    h('div', {}, '当前身份'),
    h('div', { style: { color: 'var(--text-2)', fontWeight:'700', marginTop: '2px' } }, who)
  ]));
  /* 一人多店（区域技术等）：选当前以哪家店的身份干活，提交就记到那家店 */
  const depts = deptChoices();
  if (depts.length) {
    const sel = h('select', {
      style: {
        marginTop: '8px', width: '100%', padding: '6px 8px', borderRadius: '8px',
        border: '1px solid var(--line, #dcdfe6)', background: 'var(--panel, #fff)',
        color: 'var(--text, #1f2329)', font: 'inherit',
      },
    });
    depts.forEach((d) => {
      const o = h('option', { value: d.id, text: d.name });
      if (d.id === me.storeId) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', () => switchDept(sel.value));
    f.appendChild(h('div', {}, [
      h('div', { style: { marginTop: '10px', color: 'var(--text-2)', fontSize: '12px' } }, '切换部门（' + depts.length + ' 个）'),
      sel,
    ]));
  }
  /* 一钉多身份（历史遗留的多账号）：人员账号已经用「部门切换」表达，不再显示这个 */
  if (me && me.type !== 'staff') {
    Api.identities().then((r) => {
      if (!r || !r.ok || !Array.isArray(r.rows) || r.rows.length < 2) return;
      const isel = h('select', {
        style: {
          marginTop: '8px', width: '100%', padding: '6px 8px', borderRadius: '8px',
          border: '1px solid var(--line, #dcdfe6)', background: 'var(--panel, #fff)',
          color: 'var(--text, #1f2329)', font: 'inherit',
        },
      });
      r.rows.forEach((x) => {
        const o = h('option', { value: x.id, text: x.label });
        if (x.id === me.id) o.selected = true;
        isel.appendChild(o);
      });
      isel.addEventListener('change', () => {
        Api.switchIdentity(isel.value).then(() => location.reload()).catch(() => {});
      });
      f.appendChild(h('div', {}, [
        h('div', { style: { marginTop: '10px', color: 'var(--text-2)', fontSize: '12px' } }, '切换身份（' + r.rows.length + ' 个）'),
        isel,
      ]));
    }).catch(() => {});
  }
}
/* 一人多部门：左侧栏（电脑）和账号菜单（手机）共用这一份部门列表与切换动作 */
function deptChoices() {
  if (!me || !Array.isArray(me.storeIds) || me.storeIds.length < 2) return [];
  return me.storeIds.map((id) => {
    const st = (typeof getStore === 'function') ? getStore(id) : null;
    const nm = (me.storeList || []).find((x) => x.id === id);
    return { id, name: (st ? st.name : (nm ? nm.name : id)) };
  });
}
function switchDept(id) {
  if (!me || !id || id === me.storeId) return;
  Api.setStore(id);
  location.reload();
}
function renderUserChip() {
  const chip = $('#user-chip');
  clear(chip);
  const av = h('div', { class: 'uav' + (isStore() ? ' g' : '') }, (isStore() ? me.name.slice(0, 1) : me.name.slice(0, 1)));
  const roleText = isStaffUser()
    ? ((me.storeName || '') + ' · ' + (me.role || ''))
    : (isStore() ? ('门店账号 ' + me.account) : (me.dept + ' · ' + me.title));
  chip.appendChild(av);
  chip.appendChild(h('div', {}, [
    h('div', { class: 'un' }, me.name),
    h('div', { class: 'ur' }, roleText)
  ]));
}

/* ---------------- 路由 ---------------- */
/* ---------- 深链接：钉钉消息里的 #task=<id> / #demand=<id> ---------- */
function applyDeepLink() {
  /* 审批提醒：#excuses=<申请id> → 打开发布人的待审批队列并定位到这一条。 */
  const exm = (location.hash || '').match(/^#excuses(?:=([^&]+))?/);
  if (exm) {
    if (!me) { setTimeout(applyDeepLink, 500); return; }
    if (isStoreSide()) return;
    go('hq-excuses');
    const eid = exm[1] ? decodeURIComponent(exm[1]) : '';
    if (!eid) return;
    let exTries = 0;
    const exTick = () => {
      const el = Array.prototype.slice.call(document.querySelectorAll('[data-excuse-id]')).find(n => n.dataset.excuseId === eid);
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('deep-hit'); return; }
      if (exTries++ < 12) setTimeout(exTick, 150);
    };
    setTimeout(exTick, 250);
    return;
  }
  const m = (location.hash || '').match(/^#(task|demand)=([^&]+)(?:&(fill=1))?/);
  if (!m) return;
  if (!me) { setTimeout(applyDeepLink, 500); return; }   /* 还没登录/还没拉到数据，稍后再试 */
  const kind = m[1];
  const id = decodeURIComponent(m[2]);
  const wantFill = m[3] === 'fill=1';
  /* 隐私任务：没有权限的人拿到的是脱敏存根，直接告诉他无权查看，别让页面干等 */
  if (kind === 'task' && (typeof state === 'undefined' || !state.tasks)) {
    setTimeout(applyDeepLink, 400); return;   /* 数据还没到，等下一次 */
  }
  if (kind === 'task') {
    const hit = state.tasks.find(t => t.id === id);
    if (hit && hit.redacted) { toast('这条任务你没有查看权限', 'err'); return; }
    if (!hit) {
      const storeSide0 = isStoreSide();
      if (!storeSide0) { toast('任务不存在或你没有查看权限', 'err'); return; }
    }
  }
  const storeSide = isStoreSide();
  try {
    go(kind === 'task' ? (storeSide ? 'tasks' : 'hq-tasks') : (storeSide ? 'demands' : 'hq-demands'));
  } catch (e) { return; }
  const attr = kind === 'task' ? 'taskId' : 'demandId';
  const sel = kind === 'task' ? '[data-task-id]' : '[data-demand-id]';
  let tries = 0;
  let switched = false;
  const tick = () => {
    let el = Array.prototype.slice.call(document.querySelectorAll(sel)).find(n => n.dataset[attr] === id);
    /* 卡片不在当前周期筛选里（例如月度任务在「本月」而默认看「今日」）→ 切到「全部」再找 */
    if (!el && storeSide && !switched && tries >= 2 && typeof window.__storeSetPeriod === 'function') {
      switched = true;
      try { window.__storeSetPeriod('all'); } catch (e) {}
    }
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('deep-hit');
      setTimeout(() => el.classList.remove('deep-hit'), 5000);
      /* 直接从消息点进来 → 打开详情弹窗（点卡片自带的按钮，各角色行为一致） */
      try {
        const btns = Array.prototype.slice.call(el.querySelectorAll('button'));
        const click = (re) => { const b = btns.find(x => re.test(x.textContent)); if (b) { b.click(); return true; } return false; };
        if (wantFill) {
          /* 消息里带 &fill=1 → 直接打开填写框（未完成=提交完成，已提交=修改提交） */
          if (!click(/提交完成|修改提交|去提交/)) click(/详情|进度明细|查看/);
        } else {
          if (!click(/详情|进度明细|查看/)) click(/提交完成|修改提交/);
        }
      } catch (e) {}
      return;
    }
    if (tries++ < 16) setTimeout(tick, 250);
  };
  setTimeout(tick, 350);
}
window.addEventListener('hashchange', applyDeepLink);

/* ---------- 侧栏「我的任务」折叠状态与计数（2026-11-11） ---------- */
let _navTasksOpen = (function () { try { return localStorage.getItem('cwsj_nav_tasks_open') === '1'; } catch (e) { return false; } })();
let _navHqOpen = (function () { try { return localStorage.getItem('cwsj_nav_hq_open') === '1'; } catch (e) { return false; } })();
function navSetOpen(v) {
  _navTasksOpen = !!v;
  try { localStorage.setItem('cwsj_nav_tasks_open', _navTasksOpen ? '1' : '0'); } catch (e) {}
}
function navSetOpenHq(v) {
  _navHqOpen = !!v;
  try { localStorage.setItem('cwsj_nav_hq_open', _navHqOpen ? '1' : '0'); } catch (e) {}
}
/** 总部：每个任务类型有多少条 */
function navCountsHq() {
  try {
    const all = (state.tasks || []);
    const n = k => all.filter(t => t.cycle === k).length;
    return { daily: n('daily'), weekly: n('weekly'), monthly: n('monthly'), once: n('once'), all: '' };
  } catch (e) { return {}; }
}
function navCounts() {
  try {
    const b = storeBuckets(me.id, new Date());
    const once = state.tasks.filter(t => t.status === 'active' && t.cycle === 'once' && t.storeIds.indexOf(me.id) >= 0).length;
    return { today: b.today.length, week: b.week.length, month: b.month.length, all: '', once: once };
  } catch (e) { return {}; }
}

function go(id, silent) {
  currentRoute = id;
  window.__pageRefresh = null;
  const routes = isStaffUser() ? staffRoutes() : ROUTES[isStore() ? 'store' : 'hq'];
  const nav = $('#side-nav');
  clear(nav);
  routes.forEach(grp => {
    const items = grp.items.filter(it => !it.admin || (me && me.admin));
    if (!items.length) return;
    nav.appendChild(h('div', { class: 'nav-group', text: grp.g }));
    items.forEach(it => {
      const n = navBadge(it.id);
      const el = h('div', {
        class: 'nav-item' + (it.id === id ? ' active' : ''),
        dataset: { nav: it.id },        /* 手机端按 id 隐藏部分入口（CSS 里控制，桌面端不受影响） */
        onclick: () => {
          if (it.children && !M2()) {
            const isHq = it.id === 'hq-tasks';
            const openNow = isHq ? _navHqOpen : _navTasksOpen;
            if (currentRoute === it.id) {
              (isHq ? navSetOpenHq : navSetOpen)(!openNow);
              refreshNav(); return;
            }
            (isHq ? navSetOpenHq : navSetOpen)(true);
          }
          go(it.id);
        }
      }, [
        h('span', { class: 'ni', html: iconSvg(it.iconKey || 'dot', 18) }),
        h('span', { class: 'nl', text: it.label }),
        n > 0 ? h('span', { class: 'nav-badge' }, n > 99 ? '99+' : String(n)) : null,
        (it.children && !M2()) ? h('span', {
          class: 'nav-caret' + (_navTasksOpen ? ' open' : ''),
          html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>'
        }) : null
      ]);
      nav.appendChild(el);
      /* 子项（桌面端，折叠展开） */
      const kidsOpen = it.id === 'hq-tasks' ? _navHqOpen : (it.id === 'tasks' ? _navTasksOpen : false);
      if (it.children && !M2() && kidsOpen) {
        const isHq = it.id === 'hq-tasks';
        const cnt = isHq ? navCountsHq() : navCounts();
        const curP = window.__storePeriod || 'today';
        const curOnce = window.__storeCycle === 'once';
        const curC = window.__hqCycle || 'all';
        it.children.forEach(ch => {
          const key = isHq ? ch.cycle : ch.period;
          const on = isHq
            ? (currentRoute === it.id && curC === key)
            : (currentRoute === it.id && (key === 'once' ? curOnce : (!curOnce && curP === key)));
          const n = cnt[key];
          nav.appendChild(h('div', {
            class: 'nav-sub' + (on ? ' active' : ''),
            dataset: isHq ? { nav: it.id, cycle: key } : { nav: it.id, period: key },
            onclick: () => {
              if (isHq) { window.__hqCycle = key; }
              else if (key === 'once') { window.__storeCycle = 'once'; }
              else { window.__storeCycle = 'all'; window.__storePeriod = key; }
              go(it.id);
            }
          }, [
            h('span', { class: 'ns-dot' }),
            h('span', { class: 'ns-l', text: ch.label }),
            (n !== '' && n !== undefined && n !== null) ? h('span', { class: 'ns-n', text: String(n) }) : null
          ]));
        });
      }
    });
  });

  setPageActions([]);
  const t = PAGE_TITLE[id] || ['工作台', ''];
  $('#page-title').textContent = t[0];
  $('#page-sub').textContent = t[1]
    + (isStoreSide() ? '（' + me.name + '）' : '')
    + '　·　' + ymd(new Date()) + ' ' + WD_CN[isoWeekday(new Date()) - 1];

  const content = clear($('#content'));
  let node = null;
  try {
    node = isStaffUser()
      ? (PAGE_STORE[id] ? PAGE_STORE[id]() : (PAGE_STAFF[id] ? PAGE_STAFF[id]() : null))
      : (isStore() ? PAGE_STORE[id]() : PAGE_HQ[id]());
  } catch (err) {
    console.error(err);
    node = h('div', { class: 'empty' }, [h('span', { class: 'eico' }, '⚠️'), h('div', { text: '页面渲染出错：' + err.message })]);
  }
  content.appendChild(node || emptyNode('页面不存在', '❓'));
  content.scrollTop = 0;
  closeBell();
  if (!silent) refreshBell();
}
/* 页面级操作（新建/导入）挂顶栏，切页自动清空 */
function setPageActions(nodes) {
  const slot = $('#page-actions');
  if (!slot) return;
  clear(slot);
  (nodes || []).filter(Boolean).forEach(n => slot.appendChild(n));
}
window.setPageActions = setPageActions;
function refreshNav() { go(currentRoute, true); }

/* ---------------- 操作日志 ---------------- */
var AUDIT_LABEL = {
  'login.ok': '登录成功', 'login.fail': '登录失败', 'pwd.change': '修改密码',
  'login.ding': '钉钉登录', 'login.ding.h5': '钉钉免登', 'identity.switch': '切换身份',
  'state.save': '保存数据', 'state.deny': '保存被拒',
  'record.submit': '提交完成', 'record.revoke': '撤销提交', 'img.upload': '上传图片',
  'record.excuse.approve': '逾期理由审批通过', 'record.excuse.reject': '逾期理由审批驳回',
  'video.upload': '上传视频', 'video.rotate': '旋转视频',
  'record.reject': '判定不合格', 'record.warn': '标记警告',
  'task.upsert': '新建/修改任务', 'task.patch': '调整任务', 'task.delete': '删除任务',
  'task.stop': '停止任务', 'task.resume': '恢复任务', 'import.commit': '批量导入任务',
  'demand.upsert': '提交需求', 'demand.review': '评估需求', 'demand.review.deny': '评估被拒',
  'demand.assign': '派发需求', 'demand.assign.deny': '派发需求被拒', 'demand.complete': '完成需求', 'demand.confirm': '门店确认',
  'demand.archive': '归档需求', 'demand.reopen': '退回重做', 'demand.delete': '删除需求',
  'demand.delete.deny': '删除需求被拒', 'demand.harddelete.deny': '物理删除被拒',
  'demand.confirm.deny': '确认被拒', 'demand.complete.deny': '完成被拒', 'demand.archive.deny': '归档被拒',
  'contact.upsert': '保存联系人', 'contact.patch': '修改联系人', 'contact.delete': '删除联系人',
  'admin.store.create': '新建门店', 'admin.store.update': '修改门店', 'admin.store.delete': '删除门店',
  'admin.store.edit': '修改门店', 'store.sync.ding': '同步钉钉门店', 'store.sync.ding.fail': '同步钉钉门店失败',
  'store.rekey': '迁移门店编号', 'store.manager.edit': '修改门店负责人',
  'admin.hq.create': '新建人员账号', 'admin.hq.update': '修改人员账号', 'admin.hq.delete': '删除人员账号',
  'admin.pwd.reset': '重置密码', 'admin.boss': '修改管理职务', 'hq.keep': '保留总部人员',
  'people.create': '新增人员档案', 'people.update': '修改人员档案', 'people.delete': '删除人员档案',
  'staff.provision': '同步员工账号', 'staff.role': '调整人员角色', 'staff.roles': '批量调整人员角色',
  'staff.depts.edit': '修改人员部门',
  'ding.bind': '绑定钉钉', 'ding.unbind': '解绑钉钉', 'ding.autobind': '自动绑定钉钉',
  'ding.autobind.batch': '批量自动绑定钉钉', 'ding.autobind.fail': '自动绑定钉钉失败',
  'ding.refresh': '刷新钉钉通讯录', 'ding.refresh.fail': '刷新钉钉通讯录失败',
  'ding.auto_sync': '自动同步钉钉通讯录', 'ding.auto_sync.fail': '自动同步钉钉通讯录失败',
  'ding.restore': '恢复钉钉绑定', 'ding.test': '测试钉钉提醒',
  'notify.config': '修改提醒配置', 'notify.clearDry': '清理预演记录',
  'notify.flush': '执行提醒发送', 'notify.test.sent': '发送测试提醒',
  'media.purge': '清理过期媒体', 'media.purge_task': '清理任务媒体',
  'snapshot.create': '创建快照', 'snapshot.restore': '恢复快照', 'change.restore': '回退改动',
  'split.read.fail': '读取拆分数据失败', 'split.repair.fail': '修复拆分数据失败',
  'state.tasks_ignored': '忽略旧任务快照'
};
function openAuditLog() {
  var box = h('div', { class: 'audit-list' });
  box.appendChild(h('div', { class: 'fhint', text: '加载中' }));
  var inst = openModal({
    title: '操作日志', sub: '最近 50 条', body: box,
    footer: [h('button', { class: 'btn', onclick: function () { inst.close(); } }, '关闭')]
  });
  fetch(apiUrl('/api/audit?limit=50'), { headers: { Authorization: 'Bearer ' + localStorage.getItem('cwsj_token_v1') } })
    .then(function (r) { return r.json(); })
    .then(function (r) {
      clear(box);
      if (!r.ok) {
        box.appendChild(h('div', { class: 'fhint', text: r.msg || '读取失败' }));
        return;
      }
      r.rows.forEach(function (row) {
        var left = h('div', { class: 'ar-l' }, [
          h('div', { class: 'ar-a', text: AUDIT_LABEL[row.action] || row.action }),
          h('div', { class: 'ar-d', text: row.detail || '' })
        ]);
        var right = h('div', { class: 'ar-r' }, [
          h('div', { class: 'ar-u', text: row.name || row.userId || '' }),
          h('div', { class: 'ar-t', text: row.at })
        ]);
        box.appendChild(h('div', { class: 'audit-row' }, [left, right]));
      });
      box.appendChild(h('div', { class: 'fhint', text: '共 ' + r.total + ' 条' }));
    })
    .catch(function () { clear(box); box.appendChild(h('div', { class: 'fhint', text: '网络错误' })); });
}

/* ---------------- 提醒中心 ---------------- */
function refreshBell() {
  /* 2026-11-01：顶栏「提醒中心」铃铛已下线（消息统一走信箱入口），此处保留空实现兼容旧调用 */
  const dot = $('#bell-dot');
  if (!dot) return;
  const r = buildReminders();
  const n = r.urgent.length + r.soon.length;
  dot.classList.toggle('hidden', n === 0);
  dot.textContent = n > 99 ? '99+' : String(n);
}
function closeBell() { const bp = $('#bell-panel'); if (bp) bp.classList.add('hidden'); }
function toggleBell() {
  const p = $('#bell-panel');
  if (!p) return;
  if (!p.classList.contains('hidden')) { closeBell(); return; }
  const r = buildReminders();
  clear(p);
  const total = r.urgent.length + r.soon.length + r.info.length;
  p.appendChild(h('div', { class: 'bp-head' }, [
    h('b', {}, '提醒中心' + (total ? '（' + total + '）' : '')),
    h('button', { class: 'btn btn-xs', onclick: () => { closeBell(); refreshNav(); refreshBell(); } }, '刷新')
  ]));
  if (!total) {
    p.appendChild(h('div', { class: 'bp-empty' }, [h('div', { style: { fontSize: '26px', marginBottom: '8px' } }, '🎉'), h('div', {}, '暂时没有需要处理的提醒')]));
  } else {
    const sec = (title, arr, kind) => {
      if (!arr.length) return;
      p.appendChild(h('div', { class: 'bp-sec', text: title + '（' + arr.length + '）' }));
      arr.forEach(o => p.appendChild(h('div', { class: 'bp-item', onclick: () => jumpTo(o) }, [
        h('div', { class: 'bp-bar ' + kind }),
        h('div', { style: { flex: '1', minWidth: '0' } }, [
          h('div', { class: 'bp-t', text: o.title }),
          h('div', { class: 'bp-m', text: o.meta })
        ])
      ])));
    };
    sec('紧急', r.urgent, 'danger');
    sec('即将到期 / 待跟进', r.soon, '');
    sec('提示', r.info, 'info');
  }
  p.classList.remove('hidden');
}
function jumpTo(o) {
  closeBell();
  if (isStoreSide()) {
    if (o.type === 'task') go('tasks');
    else go('demands');
  } else {
    if (o.type === 'review' || o.type === 'assign') go('hq-demands');
    else if (o.type === 'handle') go('hq-demands');
    else if (o.type === 'taskstat') go('hq-tasks');
  }
}

/* 钉钉内免登：在工作台/消息里点开网页应用时自动拿身份，不用输密码。
   依赖服务端 /api/auth/ding/jsapi 给的 dd.config 签名。 */
function inDingTalk() { return /DingTalk/i.test(navigator.userAgent); }

/* 钉钉内打开 → 直接跳 OAuth 授权页（点一下「确认」就进来）。
   原来走 JSAPI 免登，但 topapi/user/getuserinfo 在这套应用上报「远程服务不存在」，
   所以统一用已经验证过的授权页。sessionStorage 标记防重定向循环。 */
function loadJsapi() {
  return new Promise((resolve, reject) => {
    if (window.dd && window.dd.runtime) return resolve(window.dd);
    const s = document.createElement('script');
    s.src = 'https://g.alicdn.com/dingding/dingtalk-jsapi/3.0.25/dingtalk.open.js';
    s.onload = () => resolve(window.dd);
    s.onerror = () => reject(new Error('钉钉 JSAPI 加载失败'));
    document.head.appendChild(s);
  });
}

/* 钉钉内打开：先试客户端免登（点开就登录，零点击）；失败再跳授权页（点一次确认）。
   免登服务端走 /topapi/v2/user/getuserinfo —— v1 接口已下线（报「远程服务不存在」）。 */
async function tryDingAutoLogin() {
  if (!inDingTalk()) return false;
  try {
    if (sessionStorage.getItem('cwsj_ding_auto') === '1') return false;
    sessionStorage.setItem('cwsj_ding_auto', '1');
  } catch (e) { /* 隐私模式忽略 */ }

  try {
    const dd = await loadJsapi();
    if (dd && dd.runtime) {
      const qsCorp = new URLSearchParams(location.search).get('corpid') || new URLSearchParams(location.search).get('corpId') || '';
      const cfg = await fetch(Api.base + '/api/auth/ding/jsapi?url='
        + encodeURIComponent(location.href.split('#')[0])
        + (qsCorp ? '&corpId=' + encodeURIComponent(qsCorp) : '')).then(r => r.json());
      if (cfg && cfg.ok) {
        await new Promise((resolve, reject) => {
          dd.config({
            agentId: cfg.agentId, corpId: cfg.corpId, timeStamp: cfg.timeStamp,
            nonceStr: cfg.nonceStr, signature: cfg.signature,
            jsApiList: ['runtime.permission.requestAuthCode'],
          });
          dd.error(err => reject(new Error((err && err.errorMessage) || '钉钉鉴权失败')));
          dd.ready(resolve);
          setTimeout(resolve, 3000);
        });
        const code = await new Promise((resolve, reject) => {
          dd.runtime.permission.requestAuthCode({
            corpId: cfg.corpId,
            onSuccess: info => resolve(info.code),
            onFail: err => reject(new Error((err && err.errorMessage) || '拿免登码失败')),
          });
        });
        const r = await fetch(Api.base + '/api/auth/ding/h5', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        }).then(x => x.json());
        if (r && r.ok) { Api.setToken(r.token); await afterLogin(r.user); return true; }
        if (r && r.code === 'NEED_PICK') { openDingPick(r.ticket, r.candidates || []); return true; }
      }
    }
  } catch (e) { /* 免登不可用，落回授权页 */ }

  Api.dingStart();
  return true;
}

/* ---------------- 钉钉登录回跳 ---------------- */
/* 回调只带一次性 ticket（5 分钟），token 不进 URL。
   密码登录和钉钉登录共用同一套收尾，避免两处各写一遍再漂移。 */
let dingLoginError = '';

function cleanDingQuery() {
  try {
    const u = new URL(location.href);
    ['ding', 'ding_err', 'pick'].forEach(k => u.searchParams.delete(k));
    history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
  } catch (_) {}
}

/* ---------------- 登录后回跳（?next=） ---------------- */
/* 码表 / 账本 / 套餐中枢跳来登录时带 ?next=<站内路径>，登录成功要回原页面。
   只认「/ 开头且不是 //\\」的站内相对路径，防开放重定向。
   存 sessionStorage 是为了扛住钉钉授权页的整页往返（那边拿不到我们的 query）。 */
const NEXT_KEY = 'cwsj_next';
const NEXT_OK = /^\/[^/\\]/;

function takeNextParam() {
  try {
    const p = new URLSearchParams(location.search).get('next') || '';
    if (p && p.length <= 300 && NEXT_OK.test(p)) sessionStorage.setItem(NEXT_KEY, p);
  } catch (_) {}
}

function popNext() {
  try {
    const p = sessionStorage.getItem(NEXT_KEY) || '';
    sessionStorage.removeItem(NEXT_KEY);
    return NEXT_OK.test(p) ? p : '';
  } catch (_) { return ''; }
}

async function afterLogin(user, mustChangePwd) {
  currentRoute = null;
  try { sessionStorage.removeItem('cwsj_ding_auto'); } catch (_) {}
  /* 有 next 就直接回原页面（token 已由调用方写好），不渲染任务平台 */
  const to = popNext();
  if (to) { location.replace(to); return; }
  if (window.__SERVER_MODE) {
    const b = await Api.bootstrap();
    window.__BOOT_STATE = b.state;
    window.__BOOT_ME = b.me;
    loadState();
    /* 关键：把 me 设上。钉钉回跳时 boot 会提前 return，不走 restoreSession，
       me 还是 null → renderSideFoot 抛错 → 页面只剩壳子，得手动刷新才正常（2026-11-25 踩过） */
    restoreSession();
  }
  /* 钉钉回跳路径没经过 boot 的 bindTopbar，这里补一次（只补一次，避免重复绑事件） */
  if (!window.__topbarBound) { try { bindTopbar(); window.__topbarBound = true; } catch (_) {} }
  renderApp();
  setTimeout(applyDeepLink, 400);
  toast('欢迎回来，' + ((user && user.name) || ''), 'ok');
  if (mustChangePwd) setTimeout(() => toast('当前仍是初始密码，建议尽快修改', 'err'), 1500);
}

function openDingPick(ticket, cands) {
  const inst = openModal({
    title: '选择身份',
    sub: '这个钉钉号绑定了多个账号',
    narrow: true,
    body: h('div', {}, cands.map(c => h('button', {
      class: 'btn', style: { width: '100%', justifyContent: 'space-between', marginBottom: '8px' },
      onclick: async () => {
        try {
          const r = await Api.dingPick(ticket, c.id);
          if (!r || !r.ok) { toast((r && r.msg) || '进入失败', 'err'); return; }
          inst.close();
          await afterLogin(r.user);
        } catch (e) { toast(e.message, 'err'); }
      }
    }, [h('span', {}, c.name), h('span', { class: 'fhint', style: { margin: 0 } }, c.account)]))),
  });
}

/* 返回 true 表示已经登录并进主界面了，boot 不用再走一遍 */
async function handleDingReturn() {
  const qs = new URLSearchParams(location.search);
  const errMsg = qs.get('ding_err');
  if (errMsg) { dingLoginError = errMsg; cleanDingQuery(); return false; }
  const ticket = qs.get('ding');
  if (!ticket) return false;
  cleanDingQuery();
  try {
    const r = await Api.dingToken(ticket);
    if (r && r.ok) { await afterLogin(r.user); return true; }
    if (r && r.code === 'NEED_PICK') { openDingPick(ticket, r.candidates || []); return false; }
    dingLoginError = (r && r.msg) || '钉钉登录失败';
  } catch (e) { dingLoginError = e.message; }
  return false;
}

/* 钉钉官方飞鸟标（Ant Design 的 dingtalk 图形），白鸟 + 品牌蓝底 */
const DING_PATH = 'M573.7 252.5C422.5 197.4 201.3 96.7 201.3 96.7c-15.7-4.1-17.9 11.1-17.9 11.1c-5 61.1 33.6 160.5 53.6 182.8c19.9 22.3 319.1 113.7 319.1 113.7S326 357.9 270.5 341.9c-55.6-16-37.9 17.8-37.9 17.8c11.4 61.7 64.9 131.8 107.2 138.4c42.2 6.6 220.1 4 220.1 4s-35.5 4.1-93.2 11.9c-42.7 5.8-97 12.5-111.1 17.8c-33.1 12.5 24 62.6 24 62.6c84.7 76.8 129.7 50.5 129.7 50.5c33.3-10.7 61.4-18.5 85.2-24.2L565 743.1h84.6L603 928l205.3-271.9H700.8l22.3-38.7c.3.5.4.8.4.8S799.8 496.1 829 433.8l.6-1h-.1c5-10.8 8.6-19.7 10-25.8c17-71.3-114.5-99.4-265.8-154.5';
function dingMark() {
  /* 用 innerHTML 注入：h() 是 createElement，直接建 <svg> 会落到 HTML 命名空间，path 不渲染 */
  return h('span', {
    class: 'ding-mark', 'aria-hidden': 'true',
    html: '<svg viewBox="0 0 1024 1024" width="21" height="21"><path fill="#fff" d="' + DING_PATH + '"/></svg>',
  });
}

/* 点钉钉图标：在钉钉里直接授权；在浏览器里弹二维码扫码 */
function openDingLogin() {
  if (inDingTalk()) { Api.dingStart(); return; }
  const box = h('div', { class: 'ding-qr' });
  const inst = openModal({ title: '钉钉扫码登录', sub: '用手机钉钉扫一扫', narrow: true, body: box });
  fetch(Api.base + '/api/auth/ding/start-url')
    .then(r => r.json())
    .then(j => {
      if (!j || !j.ok) { box.appendChild(h('div', { class: 'fhint' }, (j && j.msg) || '二维码生成失败')); return; }
      if (!window.QRCode) { box.appendChild(h('div', { class: 'fhint' }, '二维码组件没加载，刷新页面重试')); return; }
      new QRCode(box, { text: j.url, width: 208, height: 208, correctLevel: QRCode.CorrectLevel.M });
    })
    .catch(e => box.appendChild(h('div', { class: 'fhint' }, '网络错误：' + e.message)));
  return inst;
}

/* ---------------- 登录页 ---------------- */
let loginRole = 'store';
function renderLogin() {
  $('#app').classList.add('hidden');
  const wrap = clear($('#login-view'));
  wrap.classList.remove('hidden');

  const accBox = h('div', { class: 'acc-chips hidden' });
  const accInput = inputNode({ placeholder: '请输入账号', autocomplete: 'off' });
  const pwd = h('input', { class: 'input', type: 'password', placeholder: '请输入密码', value: '' });
  const err = h('div', { class: 'login-err' });
  if (dingLoginError) { err.textContent = dingLoginError; dingLoginError = ''; }

  function fillAcc(account) {
    accInput.value = account;
    pwd.value = '';
    err.textContent = '';
    pwd.focus();
  }
  function paintAcc() {
    /* 安全：线上版本不再枚举账号清单，也不预填默认密码 */
    clear(accBox);
    accBox.classList.add('hidden');
  }
  paintAcc();

  /* 不再让用户选身份：账号本身就是唯一的，服务端按账号查出是门店还是管理公司 */
  async function doLogin() {
    if (!accInput.value.trim() || !pwd.value) { err.textContent = '请输入账号和密码'; return; }
    err.textContent = '登录中…';
    const r = await login(accInput.value, pwd.value);
    if (!r.ok) { err.textContent = r.msg; return; }
    err.textContent = '';
    try {
      await afterLogin(r.user, r.mustChangePwd);
    } catch (e) {
      err.textContent = '加载数据失败：' + e.message;
    }
  }
  pwd.addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  accInput.addEventListener('keydown', e => { if (e.key === 'Enter') pwd.focus(); });

  const card = h('div', { class: 'login-card' }, [
    /* 左：钉钉扫码（电脑端主入口）；右：账号密码。窄屏隐藏左边，图标挪到表单下面 */
    h('div', { class: 'login-qr-panel' }, [
      h('div', { class: 'lqp-brand' }, [
        h('span', { class: 'lqp-logo' }, '纯'),
        h('b', {}, '纯玩世界'),
      ]),
      h('div', { class: 'lqp-title' }, '钉钉扫码登录'),
      h('div', { class: 'lqp-qr', id: 'login-qr' }),
      h('div', { class: 'lqp-alt' }, [
        h('div', { class: 'login-alt-title' }, '其他方式登录'),
        h('button', {
          class: 'login-alt-icon', type: 'button', title: '钉钉登录', 'aria-label': '钉钉登录',
          onclick: () => dingEntry(),
        }, [dingMark()]),
      ]),
    ]),
    h('div', { class: 'login-right' }, [
      h('h3', {}, '登录'),
      h('p', { class: 'lsub' }, '输入账号和密码，系统自动识别门店或管理公司'),
      h('div', { class: 'field' }, [h('label', {}, '账号'), accInput]),
      h('div', { class: 'field' }, [h('label', {}, '密码'), pwd]),
      err,
      h('button', { class: 'btn btn-primary', style: { width: '100%', justifyContent: 'center', padding: '10px' }, onclick: doLogin }, '登录'),
      h('div', { class: 'login-alt login-alt-inline' }, [
        h('div', { class: 'login-alt-title' }, '其他方式登录'),
        h('button', {
          class: 'login-alt-icon', type: 'button', title: '钉钉登录', 'aria-label': '钉钉登录',
          onclick: () => dingEntry(),
        }, [dingMark()]),
      ]),
      h('div', { class: 'login-hint' }, [
        h('div', { class: 'ht' }, '账号或密码忘记了，请联系管理公司管理员重置'),
        accBox
      ])
    ])
  ]);
  wrap.appendChild(card);
  paintLoginQr();
}

/* 轮询扫码会话，approved 时直接登录。onState(status, msg) 只负责更新界面 */
function watchDingSession(token, onState) {
  let stop = false;
  const tick = async () => {
    if (stop) return;
    try {
      const s = await fetch(Api.base + '/api/auth/ding/qr/status?t=' + encodeURIComponent(token)).then(x => x.json());
      if (s.status === 'approved') {
        stop = true;
        onState && onState('approved');
        const r = await Api.dingToken(s.ticket);
        if (r && r.ok) { await afterLogin(r.user); return; }
        if (r && r.code === 'NEED_PICK') { openDingPick(s.ticket, r.candidates || []); return; }
        onState && onState('failed', (r && r.msg) || '登录失败');
        return;
      }
      if (s.status === 'failed' || s.status === 'expired') {
        stop = true;
        onState && onState(s.status, s.msg || '');
        return;
      }
      onState && onState(s.status);
    } catch (e) { /* 网络抖动忽略，下一轮再试 */ }
    if (!stop) setTimeout(tick, 1500);
  };
  setTimeout(tick, 1200);
  return () => { stop = true; };
}

/* 手机浏览器点钉钉：用 dingtalk:// 拉起 App 打开落地页，App 里确认后回到浏览器自动登录。
   拉不起来（没装 / 被拦）就退回网页授权。 */
async function startDingAppHandoff() {
  let j = null;
  try { j = await fetch(Api.base + '/api/auth/ding/qr').then(r => r.json()); } catch (e) { j = null; }
  if (!j || !j.ok) { Api.dingStart(); return; }
  const scheme = 'dingtalk://dingtalkclient/page/link?url=' + encodeURIComponent(j.url) + '&pc_slide=false';
  location.href = scheme;
  /* 1.6 秒后页面还在前台 = 没拉起 App（没装 / 被拦），退回网页授权 */
  setTimeout(() => { if (!document.hidden) Api.dingStart(); }, 1600);
  watchDingSession(j.token, (st, msg) => {
    if (st === 'scanned') toast('已打开钉钉，请确认登录');
    else if (st === 'failed' || st === 'expired') toast(msg || '钉钉登录失败', 'err');
  });
}

/* 登录页钉钉图标的统一入口 */
function dingEntry() {
  if (inDingTalk()) { Api.dingStart(); return; }                       // App 内：直接授权页
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) { startDingAppHandoff(); return; }
  Api.dingStart();                                                     // 电脑：网页授权
}

/* 登录页左侧二维码：码里是「手机打开就授权」的落地页，电脑轮询状态，
   手机确认后这台电脑自动登录（2026-11-25：钉钉没给扫码登录通道，自己实现） */
function paintLoginQr() {
  const box = document.getElementById('login-qr');
  if (!box) return;
  if (inDingTalk()) { box.appendChild(h('div', { class: 'fhint' }, '钉钉内可直接进入')); return; }

  const maskTitle = h('div', { class: 'qr-mask-t' });
  const maskSub = h('div', { class: 'qr-mask-s' });
  const mask = h('div', { class: 'qr-mask hidden' }, [maskTitle, maskSub]);
  const showMask = (t, s, cls) => { maskTitle.textContent = t; maskSub.textContent = s || ''; mask.className = 'qr-mask' + (cls ? ' ' + cls : ''); };

  fetch(Api.base + '/api/auth/ding/qr')
    .then(r => r.json())
    .then(j => {
      if (!j || !j.ok) { box.appendChild(h('div', { class: 'fhint' }, '二维码暂不可用')); return; }
      if (!window.QRCode) { box.appendChild(h('div', { class: 'fhint' }, '二维码组件没加载')); return; }
      new QRCode(box, { text: j.url, width: 190, height: 190, correctLevel: QRCode.CorrectLevel.M });
      box.appendChild(mask);
      watchDingSession(j.token, (st, msg) => {
        if (st === 'scanned') showMask('✓', '扫描成功，请在手机上确认', 'ok');
        else if (st === 'approved') showMask('✓', '登录中…', 'ok');
        else if (st === 'failed') showMask('!', msg || '登录失败', 'err');
        else if (st === 'expired') showMask('!', '二维码已过期', 'err');
      });
    })
    .catch(() => box.appendChild(h('div', { class: 'fhint' }, '二维码暂不可用')));
}

/* ---------------- 修改密码 ---------------- */
function openChangePwdModal() {
  const oldPwd = inputNode({ type: 'password', placeholder: '当前密码', autocomplete: 'current-password' });
  const newPwd = inputNode({ type: 'password', placeholder: '新密码（至少 6 位）', autocomplete: 'new-password' });
  const newPwd2 = inputNode({ type: 'password', placeholder: '再输一次新密码', autocomplete: 'new-password' });
  const err = h('div', { class: 'login-err' });

  const inst = openModal({
    title: '修改密码',
    sub: '修改后当前登录仍然有效',
    narrow: true,
    body: h('div', {}, [
      h('div', { class: 'field' }, [h('label', {}, '当前密码'), oldPwd]),
      h('div', { class: 'field' }, [h('label', {}, '新密码'), newPwd]),
      h('div', { class: 'field' }, [h('label', {}, '确认新密码'), newPwd2]),
      err,
    ]),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-primary', onclick: async () => {
          if (!newPwd.value || newPwd.value.length < 6) { err.textContent = '新密码至少 6 位'; return; }
          if (newPwd.value !== newPwd2.value) { err.textContent = '两次输入的新密码不一致'; return; }
          try {
            await Api.changePassword(oldPwd.value, newPwd.value);
            inst.close();
            toast('密码已修改', 'ok');
          } catch (e) { err.textContent = e.message; }
        }
      }, '保存'),
    ],
  });
}

/* ---------------- 顶栏交互 ---------------- */
function bindTopbar() {
  /* 顶栏铃铛已移除：仅当存在时才绑定（兼容旧缓存页面） */
  const bellBtn = $('#bell-btn');
  if (bellBtn) bellBtn.addEventListener('click', e => { e.stopPropagation(); toggleBell(); });
  /* 夜间模式已下线（2026-11-06），顶栏不再有主题切换按钮 */
  const chip = $('#user-chip'), menu = $('#user-menu');
  chip.addEventListener('click', e => {
    e.stopPropagation();
    if (!menu.classList.contains('hidden')) { menu.classList.add('hidden'); return; }
    clear(menu);
    menu.appendChild(h('div', { class: 'um-head' }, [
      h('b', {}, me.name + (isStoreSide() ? '' : '　' + me.title)),
      h('span', {}, isStaffUser()
        ? ((me.account || '') + '　' + (me.storeName || ''))
        : (isStore() ? (me.account + '　' + me.city) : (me.account + '　' + me.dept)))
    ]));

    /* 手机端左侧栏藏起来了：把「切换部门」放进账号菜单（多部门人员才有） */
    if (window.innerWidth <= 900) {
      const depts = deptChoices();
      if (depts.length) {
        menu.appendChild(h('div', { class: 'um-dept-head' }, '切换部门'));
        menu.appendChild(h('div', { class: 'um-depts' }, depts.map((d) => h('button', {
          type: 'button',
          class: 'um-item um-dept' + (d.id === me.storeId ? ' on' : ''),
          dataset: { dept: d.id },
          'aria-current': d.id === me.storeId ? 'true' : null,
          onclick: () => {
            menu.classList.add('hidden');
            switchDept(d.id);
          }
        }, [
          h('span', { class: 'um-dept-name' }, d.name),
          d.id === me.storeId ? h('span', { class: 'um-dept-ck', 'aria-hidden': 'true' }, '✓') : null
        ]))));
      }
    }

    menu.appendChild(h('div', {
      class: 'um-item', onclick: () => {
        menu.classList.add('hidden');
        go(isStoreSide() ? 'tasks' : 'hq-demands');
        refreshBell();
      }
    }, '🏠 我的工作台'));
    menu.appendChild(h('div', {
      class: 'um-item', onclick: () => {
        menu.classList.add('hidden');
        logout(); renderLogin(); toast('已退出登录');
      }
    }, '↩ 退出登录'));
    menu.appendChild(h('div', {
      class: 'um-item', onclick: () => {
        menu.classList.add('hidden');
        openChangePwdModal();
      }
    }, '🔑 修改密码'));
    menu.classList.remove('hidden');
  });
  document.addEventListener('click', () => {
    $('#user-menu').classList.add('hidden');
    closeBell();
  });
  const bellPanel = $('#bell-panel');
  if (bellPanel) bellPanel.addEventListener('click', e => e.stopPropagation());
  $('#user-menu').addEventListener('click', e => e.stopPropagation());
}

/* ---------------- 启动 ---------------- */
let _booted = false;
async function boot() {
  if (_booted) return;
  _booted = true;
  initTheme();
  /* 记下 ?next=（钉钉授权页往返会丢掉 query，所以先存 sessionStorage） */
  takeNextParam();

  /* 本构建始终走服务端模式（本地单机演示请用桌面原版） */
  window.__SERVER_MODE = true;

  /* 钉钉登录回跳：已经登录并渲染完，后面的初始化不用再走一遍 */
  if (await handleDingReturn()) return;

  /* 有 token 就先换数据；token 失效会自动落到登录页 */
  if (Api.getToken()) {
    try {
      const r = await Api.bootstrap();
      window.__BOOT_STATE = r.state;
      window.__BOOT_ME = r.me;
    } catch (e) {
      /* 门店旧账号已停用（2026-12-14 切人员账号）：别显示成「连不上服务器」 */
      if (e && (e.code === 'DISABLED' || /停用/.test(String(e.message || '')))) {
        try { Api.setToken(''); } catch (_) {}
        try {
          document.documentElement.classList.remove('booting');
          const bm = document.getElementById('boot-mask');
          if (bm) bm.classList.remove('bm-on');
        } catch (_) {}
        renderLogin();
        toast('门店旧账号已停用，请改用手机号登录', 'err');
        return;
      }
      if (e.code !== 'UNAUTHORIZED') toast('连不上服务器：' + e.message, 'err');
    }
  }

  /* 没 token 且在钉钉里打开 → 先试免登，成功就直接进主界面 */
  if (!Api.getToken() && await tryDingAutoLogin()) return;

  loadState();
  bindTopbar();
  window.__topbarBound = true;
  if (restoreSession()) { renderApp(); setTimeout(applyDeepLink, 700); }
  else renderLogin();
  setInterval(() => { if (me) refreshBell(); }, 60000);
}
/* 页面被刷新/关闭/切后台时，把防抖里还没发出的保存抢救出去。
   否则「提交需求 → 立刻刷新或切账号」会打断 PUT，数据就悄悄丢了（2026-10-22 实测复现）。 */
const _flushPending = () => { try { window.Api && Api.flushNow && Api.flushNow(); } catch (_) {} };
window.addEventListener('pagehide', _flushPending);
window.addEventListener('beforeunload', _flushPending);
/* 2026-11-13：以前全量数据只在打开页面时取一次，切走再切回来、或在别的窗口/手机上提交过的，
   本页会一直显示「进行中 · 还没提交」（苏州一店连做 4 遍）。回到前台静默重取一次。 */
async function refreshFromServer() {
  try {
    if (!me || !window.Api || !Api.getToken()) return;
    /* 有弹窗（可能正在填提交表单）就跳过，别把用户正在写的内容冲掉 */
    if (typeof _modalStack !== 'undefined' && _modalStack && _modalStack.length) return;
    if (document.querySelector('#modal-root .modal-mask')) return;
    const meBefore = JSON.stringify(me || null);
    const keepRoute = currentRoute;
    const b = await Api.bootstrap();
    window.__BOOT_STATE = b.state;
    window.__BOOT_ME = b.me;
    /* 2026-12-22 审计：角色/权限/部门变更后，切回前台也要更新 me，不能只更新 state。 */
    restoreSession();
    loadState();
    const meChanged = JSON.stringify(me || null) !== meBefore;
    /* 2026-12-24：回前台刷新不再整页 go 重建；当前页注册了 repaint 就只重绘数据区，
       保留筛选/搜索/页签/日期等局部状态，并恢复内容区滚动位置。 */
    const scroller = document.querySelector('.content');
    const keepTop = scroller ? scroller.scrollTop : 0;
    const restoreTop = () => {
      if (currentRoute !== keepRoute) return;
      const c = document.querySelector('.content');
      if (c) c.scrollTop = Math.min(keepTop, Math.max(0, c.scrollHeight - c.clientHeight));
    };
    const repaint = window.__pageRefresh;
    let repainted = false;
    if (typeof repaint === 'function') {
      try {
        const ret = repaint();
        repainted = true;
        if (ret && typeof ret.then === 'function') ret.then(restoreTop, () => {});
      } catch (_) { repainted = false; }
    }
    if (meChanged || !repainted) go(currentRoute || landingRoute(), true);
    restoreTop();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreTop);
  } catch (e) { /* 静默：网络抖动不打扰门店 */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { setTimeout(refreshFromServer, 300); return; }
  _flushPending();
});

document.addEventListener('DOMContentLoaded', boot);

