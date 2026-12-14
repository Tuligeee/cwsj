/* =========================================================
   view-staff.js — 人员账号（店长 / 管理组 / 技术主管 / 技术经理）的任务页
   2026-12-11：门店旧账号停用，提交改到这里做。
   - 能看到「我的任务」的：店长 / 管理组 / 技术主管 / 技术经理（服务端 caps 决定）
   - 能提交的：同上（hasCap('store.tasks.submit')）
   - 技术员、店员：没有这一页，只有工作台
   读的仍是服务端裁剪过的数据（只有自己挂的店），前端只做展示与提交。
   ========================================================= */

const PAGE_STAFF = {
  'staff-tasks': () => pageStaffTasks(),
  'staff-demands': () => pageMyDemands(),
  'staff-stats': () => pageStoreStats(),
  'staff-log': () => pageStaffLog(),
  workbench: () => pageWorkbench(),
  contacts: () => pageContacts()
};

/* ---------- 系统日志（店长）：只显示本店的人和本店账号的动作 ---------- */
function pageStaffLog() {
  const wrap = h('div');
  const info = h('span', { class: 'stf-cnt' }, '加载中…');
  const qInput = h('input', { class: 'input stf-q', placeholder: '搜动作或人' });
  const tblBox = h('div', { class: 'tbl-wrap mt10' });
  const ACT = {
    'record.submit': '提交完成', 'record.revoke': '撤销提交', 'record.verdict': '判定',
    'demand.upsert': '提需求', 'demand.review': '评估需求', 'demand.assign': '派发需求',
    'demand.close': '需求关闭', 'demand.archive': '需求归档',
    'login.ok': '登录', 'login.ding': '钉钉登录', 'login.fail': '登录失败',
    'pwd.change': '改密码', 'img.upload': '上传图片', 'admin.pwd.reset': '重置密码',
  };
  let q = '';
  let timer = null;
  qInput.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { q = qInput.value.trim(); load(); }, 250);
  });

  wrap.appendChild(h('div', { class: 'stf-bar' }, [qInput, info]));
  wrap.appendChild(tblBox);

  async function load() {
    info.textContent = '加载中…';
    try {
      const r = await Api.storeAudit({ q: q, limit: 200 });
      render(r.rows || [], r.total || 0);
    } catch (e) {
      clear(tblBox);
      info.textContent = '加载失败：' + e.message;
    }
  }

  function render(rows, total) {
    info.textContent = '共 ' + total + ' 条' + (total > rows.length ? '（显示最近 ' + rows.length + ' 条）' : '');
    if (!rows.length) {
      clear(tblBox);
      tblBox.appendChild(h('div', { class: 'fhint', text: '本店还没有操作记录。' }));
      return;
    }
    const trs = rows.map((r) => h('tr', {}, [
      h('td', {}, String(r.at || '').slice(0, 16)),
      h('td', {}, r.name || r.userId || '—'),
      h('td', {}, ACT[r.action] || r.action || '—'),
      h('td', { style: { color: 'var(--text-2)' } }, r.detail || ''),
    ]));
    clear(tblBox);
    tblBox.appendChild(h('table', { class: 'tbl' }, [
      h('thead', {}, h('tr', {}, [h('th', {}, '时间'), h('th', {}, '谁'), h('th', {}, '做了什么'), h('th', {}, '说明')])),
      h('tbody', {}, trs),
    ]));
  }

  load();
  return wrap;
}

function pageStaffTasks() {
  const wrap = h('div');
  const tabs = h('div', { class: 'tabs' });
  const box = h('div', { class: 'tbl-wrap mt10' });
  let period = 'today';
  const canSubmit = hasCap('store.tasks.submit');
  const myStores = ((me.storeIds && me.storeIds.length) ? me.storeIds : [me.id]).filter((x) => x !== 'HQ');
  const multi = myStores.length > 1;
  const storeNameOf = (id) => {
    const d = (me.storeList || []).find((x) => x.id === id);
    return (d && d.name) || id;
  };

  function inPeriod(kind, due, now) {
    if (kind === 'all') return true;
    const d = new Date(due);
    if (kind === 'today') return ymd(d) === ymd(now);
    if (kind === 'month') return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    /* week：周一为一周开始 */
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const wd = start.getDay() === 0 ? 7 : start.getDay();
    start.setDate(start.getDate() - (wd - 1));
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    return d >= start && d < end;
  }

  function items(kind) {
    const now = new Date();
    const out = [];
    (state.tasks || []).forEach((t) => {
      if (t.status !== 'active' || !Array.isArray(t.storeIds)) return;
      const sid = t.storeIds.find((s) => myStores.indexOf(s) >= 0);
      if (!sid) return;
      const pday = periodDate(t, now);
      const due = occDue(t, pday);
      if (!due || !inPeriod(kind, due, now)) return;
      const key = occKey(t, pday);
      const rec = getRecord(t.id, sid, key);
      out.push({ task: t, due, key, rec, sid, status: occStatus(due, t, rec, now) });
    });
    return out.sort((a, b) => new Date(a.due) - new Date(b.due));
  }

  function paintTabs() {
    clear(tabs);
    [['today', '今日'], ['week', '本周'], ['month', '本月'], ['all', '全部']].forEach(([k, l]) => {
      tabs.appendChild(h('div', {
        class: 'tab' + (period === k ? ' active' : ''),
        onclick: () => { period = k; paintTabs(); paintTable(); },
      }, l));
    });
  }

  function paintTable() {
    const rows = items(period);
    clear(box);
    if (!rows.length) {
      /* 技术员 / 店员默认看不到任务（任务按「可见身份」下发） */
      const plain = me.tier === '店员' || me.tier === '技术';
      box.appendChild(h('div', {
        class: 'fhint',
        text: plain
          ? (period === 'all' ? '本店还没有需要你做的事。' : '这个周期没有需要你做的事。')
          : (period === 'all' ? '本店还没有任务。' : '这个周期没有任务。'),
      }));
      return;
    }
    const head = [h('th', {}, '任务 / 截止')];
    if (multi) head.push(h('th', {}, '门店'));
    head.push(h('th', {}, '状态'), h('th', {}, '提交人'), h('th', {}, '提交时间'));
    const trs = rows.map((it) => {
      const t = it.task;
      const cyc = t.cycle === 'daily' ? '每日' : t.cycle === 'weekly' ? '每周' : t.cycle === 'monthly' ? '每月' : '专项';
      const tds = [h('td', {}, [h('div', { style: { fontWeight: '700' } }, t.title || '（无标题）'),
        h('div', { class: 'fhint', style: { margin: 0 } }, cyc + ' · 截止 ' + mdhm(it.due))])];
      if (multi) tds.push(h('td', {}, storeNameOf(it.sid)));
      tds.push(h('td', {}, tagNode(ST_LABEL[it.status] || it.status, statusTagCls(it.status))));
      tds.push(h('td', {}, it.rec ? (it.rec.byName || it.rec.by || '—') : '—'));
      tds.push(h('td', {}, it.rec ? mdhm(it.rec.doneAt) : '—'));
      return h('tr', { style: { cursor: 'pointer' }, onclick: () => openStaffTask(it) }, tds);
    });
    box.appendChild(h('table', { class: 'tbl' }, [h('thead', {}, h('tr', {}, head)), h('tbody', {}, trs)]));
  }

  function openStaffTask(it) {
    const t = it.task;
    const rec = it.rec;
    const otherStore = it.sid !== me.id;
    const body = h('div');
    if (t.content) body.appendChild(h('div', { class: 'rec-full-t', text: String(t.content) }));
    if (Array.isArray(t.images) && t.images.length) {
      const th = thumbsNode(t.images);
      if (th) body.appendChild(th);
    }
    body.appendChild(h('div', { class: 'fhint mt10', text: '本店提交记录' }));
    if (!rec) {
      body.appendChild(h('div', { class: 'fhint', text: '这一期还没提交。' }));
    } else {
      body.appendChild(h('div', { class: 'fs-meta', text: (rec.byName || rec.by || '—') + ' · ' + mdhm(rec.doneAt) }));
      body.appendChild(h('div', { class: 'rec-full-t', text: rec.text || '（无说明）' }));
      const mv = mediaNode(rec.images, rec.videos);
      if (mv) body.appendChild(mv);
    }
    const footer = [];
    if (otherStore) {
      footer.push(h('div', { class: 'fhint', style: { marginRight: 'auto' }, text: '这条任务属于「' + storeNameOf(it.sid) + '」' }));
      footer.push(h('button', {
        class: 'btn btn-primary',
        onclick: () => { Api.setStore(it.sid); location.reload(); },
      }, '切到该店提交'));
    } else if (canSubmit) {
      footer.push(h('button', {
        class: 'btn btn-primary',
        onclick: () => { inst.close(); openDoneModal(it, () => { paintTable(); }); },
      }, rec ? '修改提交' : '提交完成'));
      /* 2026-12-14：人员账号接手门店提交后，「撤销」跟着回来 —— 规则与门店端一致：
         已被判定的提交不给撤销（否则点一下就抹掉警告），没提交的也没有可撤的。 */
      if (rec && !openVerdict(rec)) {
        footer.push(h('button', {
          class: 'btn btn-ghost',
          onclick: () => confirmDialog({
            title: '撤销提交',
            message: '撤销后本期回到「未完成」，会重新计入逾期/临期统计。确定继续？',
            danger: true,
            okText: '确定撤销',
            onOk: async () => {
              try {
                await revokeDone(t.id, it.sid || me.id, it.key);
                inst.close();
                toast('已撤销提交');
                paintTable();
              } catch (e) { toast('撤销失败：' + e.message, 'err'); }
            },
          }),
        }, '撤销'));
      }
    }
    footer.push(h('button', { class: 'btn', onclick: () => inst.close() }, '关闭'));
    const inst = openModal({
      title: t.title || '任务详情',
      sub: canSubmit ? '可提交 · 提交记录记到人' : '只读',
      body: body,
      footer: footer,
    });
  }

  paintTabs();
  paintTable();
  wrap.appendChild(tabs);
  wrap.appendChild(box);
  return wrap;
}
