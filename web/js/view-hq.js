/* =========================================================
   view-hq.js — 管理公司端页面
   ========================================================= */

/* =========================================================
   门店提需
   ========================================================= */
/* 2026-10-29 手机端预览开关：只有带 ?ui=m2 且屏宽<=900 时才走移动端分支 */
function M2() {
  return window.innerWidth <= 900;
}

/* 与服务端 tasks_api.js 的 ownerOrAdmin 同口径：发布人/管理员/管委会；
   隐私任务只允许发布人和管理员。 */
function canManageTask(t) {
  if (!t || !me) return false;
  if (t.privacy) return !!(isAdmin() || t.creatorId === me.id);
  return !!(isAdmin() || isCommittee() || t.creatorId === me.id);
}

/* 2026-12-22 审计：datetime-local 是本地墙钟，服务器 deadline 是 UTC ISO。
   回填/保存统一走本地转换，不能直接截 ISO 字符串。 */
function localDateTimeValue(v) {
  if (!v) return '';
  const s = String(v);
  /* 无时区的本地值（兼容旧默认值 "YYYY-MM-DD HH:mm"） */
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) && !/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    return s.slice(0, 16).replace(' ', 'T');
  }
  const d = new Date(s);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function localDateTimeToIso(v) {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T'));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/* 日期快捷 chips：[标签, 相对天数] → 一排按钮，点一下把日期填进去 */
function dateChips(items, onPick) {
  const wrap = h('div', { class: 'dchips' });
  items.forEach(([label, days]) => {
    wrap.appendChild(h('button', {
      type: 'button', class: 'dchip',
      onclick: (e) => { if (e) e.preventDefault(); onPick(days); }
    }, label));
  });
  return wrap;
}

function pageHqDemands() {
  const wrap = h('div');
  /* 状态/分类多选（空 = 全部需求）；默认选中「待我评估」/「我负责处理」 */
  const canReview = isCommittee();
  const canAssign = canReview || isAdmin();
  const tabSet = new Set([canReview ? 'review' : (canAssign ? 'assign' : 'mine')]);
  const statBox = h('div');
  const tabsBar = h('div', { class: 'tabs chip-tabs seg-track' });
  const mfBarBoxD = h('div');   /* 手机端药丸容器 */
  const listBox = h('div');

  function pool() { return visibleDemands(); }

  /** 每个分类的判定函数 */
  const COND = {
    review: d => d.status === 'pending',
    assign: d => d.status === 'approved',
    mine: d => d.assign && d.assign.toId === me.id && d.status === 'assigned',
    done: d => d.status === 'completed' || d.status === 'confirmed',
    rejected: d => d.status === 'rejected',
    archived: d => !!d.archivedAt
  };
  const TABS = () => {
    const arr = [];
    if (canReview) arr.push(['review', '待我评估', pool().filter(COND.review).length]);
    if (canAssign) arr.push(['assign', '待派发', pool().filter(COND.assign).length]);
    arr.push(['mine', '我负责处理', pool().filter(COND.mine).length]);
    arr.push(['done', '已完成', pool().filter(COND.done).length]);
    arr.push(['rejected', '已驳回', pool().filter(COND.rejected).length]);
    arr.push(['archived', '已归档', archivedDemands().length]);
    return arr;
  };

  /** 多选取并集 */
  function listFor() {
    let l = tabSet.has('archived') ? archivedDemands() : pool();
    if (tabSet.size) l = l.filter(d => Array.from(tabSet).some(k => COND[k] && COND[k](d)));
    return l.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  /* after = 操作完成后的回调。默认只重绘列表；
     若调用方来自「需求详情」弹窗，会传一个「用最新数据重开详情」的函数进来，
     否则弹窗会停在旧状态、按钮也不更新（2026-10-22：管委会通过后看不到「派发责任人」）。 */
  function actionsFor(d, after) {
    const done = after || paint;
    const acts = [];
    // 卡片本身可点击查看详情，按钮必须阻止冒泡
    const stop = fn => e => { if (e) e.stopPropagation(); fn(); };
    if (canReview && d.status === 'pending') {
      acts.push(h('button', { class: 'btn btn-sm btn-ok', onclick: stop(() => openReviewModal(d, 'pass', done)) }, '通过'));
      acts.push(h('button', { class: 'btn btn-sm', onclick: stop(() => openReviewModal(d, 'reject', done)) }, '驳回'));
    }
    if (canAssign && d.status === 'approved') {
      acts.push(h('button', { class: 'btn btn-sm btn-primary', onclick: stop(() => openAssignModal(d, done)) }, '派发责任人'));
    }
    if (d.status === 'assigned' && d.assign && d.assign.toId === me.id) {
      acts.push(h('button', { class: 'btn btn-sm btn-primary', onclick: stop(() => openHandleModal(d, done)) }, '完成处理'));
    }
    return acts;
  }

  function paint() {
    const all = pool();
    clear(statBox);
    const fig = (val, label, cls) => h('div', { class: 'kpi' + (cls ? ' ' + cls : '') }, [
      h('div', { class: 'kpi-v', text: String(val) }),
      h('div', { class: 'kpi-l', text: label })
    ]);
    const LD = {
      pending: M2() ? '待评估' : '待评估需求',
      approved: M2() ? '待派发' : '已通过待派发',
      assigned: '处理中',
      completed: M2() ? '待门店确认' : '待门店确认',
      rejected: M2() ? '已驳回' : '已驳回'
    };
    statBox.appendChild(h('div', { class: 'kpi-strip k5' }, [
      fig(all.filter(d => d.status === 'pending').length, LD.pending),
      fig(all.filter(d => d.status === 'approved').length, LD.approved),
      fig(all.filter(d => d.status === 'assigned').length, LD.assigned),
      fig(all.filter(d => d.status === 'completed').length, M2() ? '待确认' : LD.completed),
      fig(all.filter(d => d.status === 'rejected').length, LD.rejected)
    ]));

    clear(tabsBar);
    tabsBar.appendChild(h('div', {
      class: 'tab' + (tabSet.size === 0 ? ' active' : ''),
      onclick: () => { tabSet.clear(); paint(); }
    }, [h('span', { text: '全部需求' }), h('span', { class: 'cnt' }, String(pool().length))]));
    TABS().forEach(([k, label, n]) => tabsBar.appendChild(h('div', {
      class: 'tab' + (tabSet.has(k) ? ' active' : ''), onclick: () => { tabSet.has(k) ? tabSet.delete(k) : tabSet.add(k); paint(); }
    }, [label, h('span', { class: 'cnt' }, String(n))])));
    const hasReview = tabSet.has('review');

    if (typeof paintMobileBar === 'function') paintMobileBar();
    const list = listFor();
    clear(listBox);
    if (!list.length) {
      listBox.appendChild(emptyNode(hasReview ? '没有待评估的需求' : '当前筛选下暂无需求', null, 'inbox'));
      return;
    }
    const l = h('div', { class: 'task-list' });
    list.forEach(d => {
      const card = renderDemandCard(d, {
        onDeleted: paint,
        onClick: () => openDemandDetail(d, {
          /* 传「工厂函数」而不是现成的按钮数组：详情弹窗里的操作完成后，
             要用**最新数据**重新生成按钮（状态变了，按钮也该变） */
          getActions: (dd, after) => actionsFor(dd, after),
          onAction: paint
        })
      });
      const acts = actionsFor(d);
      if (canArchiveDemand(d)) acts.push(h('button', {
        class: 'btn btn-sm', style: { opacity: '.8' },
        onclick: async (e) => {
          if (e) e.stopPropagation();
          try { await archiveDemandById(d.id, true); toast('已归档', 'ok'); paint(); }
          catch (err) { toast('归档失败：' + err.message, 'err'); }
        }
      }, '归档'));
      if ((isAdmin() || isCommittee()) && d.archivedAt) acts.push(h('button', {
        class: 'btn btn-sm', style: { opacity: '.8' },
        onclick: async (e) => {
          if (e) e.stopPropagation();
          try { await archiveDemandById(d.id, false); toast('已取消归档', 'ok'); paint(); }
          catch (err) { toast('取消失败：' + err.message, 'err'); }
        }
      }, '取消归档'));
      if (acts.length) {
        const bar = h('div', { class: 'tc-foot', style: { borderTop: '1px dashed var(--line)' } }, [
          h('span', { class: 'fhint todo-hint', style: { margin: '0' }, text: '待你处理：' + (d.status === 'pending' ? '评估需求是否通过' : d.status === 'approved' ? '选择责任人并派发' : '提交处理结果') }),
          h('div', { class: 'row' }, acts)
        ]);
        card.appendChild(bar);
      }
      l.appendChild(card);
    });
    listBox.appendChild(l);
  }

  /* 手机端药丸回显（放在 paint 之后定义也行：函数提升） */
  function paintMobileBar() {
    if (!M2()) return;
    const one = tabSet.size === 1 ? Array.from(tabSet)[0] : null;
    const stText = tabSet.size === 0 ? '全部需求'
      : one ? ((TABS().find(t => t[0] === one) || [0, '已选'])[1]) : '已选 ' + tabSet.size + ' 项';
    clear(mfBarBoxD);
    mfBarBoxD.appendChild(h('div', { class: 'mf-bar' }, [
      filterPill({
        label: '状态', value: stText, active: tabSet.size > 0,
        onClick: () => openFilterSheet({
          title: '需求状态', multi: true,
          options: [['review', '待我评估'], ['assign', '待派发'], ['mine', '我负责处理'],
                    ['done', '已完成'], ['rejected', '已驳回'], ['archived', '已归档']]
            .map(([k, t]) => ({ v: k, t: t })),
          selected: tabSet, onChange: () => paint()
        })
      })
    ]));
  }

  /* 页面级操作放顶栏（与任务管理一致） */
  setPageActions([
    h('button', { class: 'btn btn-sm', onclick: exportDemands }, '导出 CSV')
  ]);
  paint();
  paintMobileBar();
  if (M2()) {
    wrap.appendChild(mfBarBoxD);
  } else {
    wrap.appendChild(h('div', { class: 'flt-bar' }, [
      h('div', { class: 'flt-group flt-seg' }, [h('span', { class: 'flt-gl', text: '状态' }), tabsBar]),
      h('span', { class: 'flt-hint', text: '可多选' })
    ]));
  }
  wrap.appendChild(statBox); wrap.appendChild(listBox);
  window.__pageRefresh = paint;
  return wrap;
}

function exportDemands(range) {
  const rows = [['需求编号', '门店', '标题', '期望部门', '状态', '提交时间', '评估人', '评估结果', '评估意见', '责任人', '责任部门', '期望完成', '实际完成', '处理说明', '门店评分']];
  const lo = range ? range.from.getTime() : -Infinity;
  const hi = range ? new Date(range.to.getFullYear(), range.to.getMonth(), range.to.getDate(), 23, 59, 59).getTime() : Infinity;
  state.demands.slice()
    .filter(d => { const t = new Date(d.createdAt).getTime(); return t >= lo && t <= hi; })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).forEach(d => {
    rows.push([
      d.code, d.storeName, d.title, d.targetDept || '不限',
      (DEMAND_STATUS[d.status] || {}).label || d.status, ymdhm(d.createdAt),
      d.review ? d.review.byName : '', d.review ? (d.review.result === 'pass' ? '通过' : '驳回') : '', d.review ? d.review.comment : '',
      d.assign ? d.assign.toName : '', d.assign ? d.assign.dept : '', d.assign ? d.assign.expectDate : '',
      d.complete ? ymdhm(d.complete.at) : '', d.complete ? d.complete.text : '',
      d.confirm ? d.confirm.rating + ' 星' : ''
    ]);
  });
  downloadText('门店需求台账_' + ymd(new Date()) + '.csv', toCsv(rows));
  toast('已导出 CSV', 'ok');
}

/* ---------------- 评估 ---------------- */
function openReviewModal(d, preset, onDone) {
  let result = preset || 'pass';
  const comment = textareaNode({ rows: '4', placeholder: result === 'pass' ? '通过理由 / 附加要求 / 预算与资源说明' : '驳回原因，便于门店后续改进' });
  const seg = h('div', { class: 'row' });
  function paintSeg() {
    clear(seg);
    [['pass', '✅ 评估通过', 'btn-ok'], ['reject', '⛔ 驳回需求', 'btn-danger']].forEach(([v, t, c]) => {
      seg.appendChild(h('button', {
        class: 'btn btn-sm ' + (result === v ? c : ''), onclick: () => { result = v; paintSeg(); }
      }, t));
    });
  }
  paintSeg();
  const inst = openModal({
    title: '管委会评估需求', sub: d.code + '　' + d.storeName,
    body: h('div', {}, [
      h('div', { class: 'done-box', style: { background: 'var(--panel-2)', color: 'var(--text-2)', marginBottom: '16px' } }, [
        h('div', { class: 'db-t' }, [h('span', {}, d.title), h('span', { style: { fontWeight: '400' }, text: '期望部门：' + (d.targetDept || '不限') })]),
        h('div', { class: 'db-c', text: d.desc || '（无描述）' }),
        thumbsNode(d.images)
      ]),
      fgroup('评估结论', seg, null, true),
      fgroup('评估意见', comment, '意见会同步给提出门店，也会记入流转日志', true)
    ]),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn ' + (result === 'pass' ? 'btn-ok' : 'btn-danger'), onclick: async () => {
          if (!comment.value.trim()) { toast('请填写评估意见', 'err'); return; }
          try {
            await reviewDemand(d.id, result, comment.value.trim());
            inst.close(); toast(result === 'pass' ? '已通过，请继续派发责任人' : '已驳回', 'ok');
            onDone && onDone();
          } catch (err) { toast('评估失败：' + (err && err.message ? err.message : '请重试'), 'err'); }
        }
      }, result === 'pass' ? '确认通过' : '确认驳回')
    ]
  });
}

/* ---------------- 派发 ---------------- */
function openAssignModal(d, onDone) {
  const sel = h('select', { class: 'select' });
  hqSelectList().forEach(g => {
    const og = h('optgroup', { label: g.dept });
    g.users.forEach(u => og.appendChild(h('option', { value: u.id }, u.name + '（' + u.title + '）')));
    sel.appendChild(og);
  });
  if (d.targetDept) {
    const hit = Array.from(sel.querySelectorAll('option')).find(o => {
      const u = getHq(o.value); return u && u.dept === d.targetDept;
    });
    if (hit) sel.value = hit.value;
  }
  const expect = inputNode({ type: 'date', value: ymd(addDays(new Date(), 3)) });
  expect.min = ymd(new Date());
  expect.classList.add('inp-date');
  const expectChips = dateChips([
    ['明天', 1], ['3 天后', 3], ['一周后', 7], ['两周后', 14]
  ], (n) => { expect.value = ymd(addDays(new Date(), n)); expect.classList.remove('inp-err'); });
  const note = textareaNode({ rows: '3', placeholder: '给责任人的补充说明（可选）' });
  const inst = openModal({
    title: '派发责任人', sub: d.code + '　' + d.title,
    body: h('div', {}, [
      h('div', { class: 'done-box', style: { background: 'var(--ok-bg)', color: 'var(--ok-tx)', marginBottom: '16px' }, text: '评估意见：' + (d.review ? d.review.comment : '—') }),
      fgroup('责任人（管理公司）', sel, '按部门分组，默认推荐门店期望部门的对接人', true),
      fgroup('期望完成时间', expect, '超过该时间未处理，会在提醒中心持续提示', true),
      expectChips,
      fgroup('派发说明（可选）', note)
    ]),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-primary', onclick: async () => {
          if (!expect.value) { toast('请选择期望完成时间', 'err'); return; }
          try {
            await assignDemand(d.id, sel.value, expect.value, note.value.trim());
            inst.close(); toast('已派发给 ' + (getHq(sel.value) || {}).name, 'ok'); onDone && onDone();
          } catch (err) { toast('派发失败：' + (err && err.message ? err.message : '请重试'), 'err'); }
        }
      }, '确认派发')
    ]
  });
}

/* ---------------- 完成处理 ---------------- */
function openHandleModal(d, onDone) {
  const text = textareaNode({ rows: '5', placeholder: '说明处理结果、交付物、后续注意事项' });
  const images = [], links = [];
  const inst = openModal({
    title: '提交处理结果', sub: d.code + '　' + d.title,
    body: h('div', {}, [
      h('div', { class: 'done-box', style: { background: 'var(--panel-2)', color: 'var(--text-2)', marginBottom: '16px' } }, [
        h('div', { class: 'db-t' }, [h('span', {}, d.storeName + ' 提出'), h('span', { style: { fontWeight: '400' }, text: '期望完成：' + (d.assign ? d.assign.expectDate : '—') })]),
        h('div', { class: 'db-c', text: d.desc || '' })
      ]),
      fgroup('处理说明', text, null, true),
      fgroup('图片凭证（可选）', imgUploader(images, null, 30)),
      fgroup('相关链接（可选）', linkEditor(links, null))
    ]),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-ok', onclick: async () => {
          if (!text.value.trim()) { toast('请填写处理说明', 'err'); return; }
          try {
            await completeDemand(d.id, text.value.trim(), images.slice(), links.filter(l => l.url));
            inst.close(); toast('已提交，等待门店确认', 'ok'); onDone && onDone();
          } catch (err) { toast('提交失败：' + (err && err.message ? err.message : '请重试'), 'err'); }
        }
      }, '提交完成')
    ]
  });
}

/* =========================================================
   我发布的任务
   ========================================================= */
/* 任务管理页的筛选条件放模块作用域（2026-11-15）：切换「每日/每周/每月/专项」会整页重建 */
const _hqTaskFlt = { status: new Set(['active']), dept: new Set() };

function pageHqTasks() {
  const wrap = h('div');
  /* 任务来源多选：我发布的 / 其他部门发布的（两个都选 = 全公司） */
  /* 2026-11-16：默认全部（全总部都能看到彼此发布的任务），筛选仍可切回「只看我发布的」 */
  const scopeSet = new Set(['mine', 'others']);
  const tabSet = _hqTaskFlt.status;   // 任务状态多选（空 = 全部）
  const deptSet = _hqTaskFlt.dept;    // 发布部门多选（空 = 全部）
  /* 任务类型由左侧导航决定（单选取代原来的多选，2026-11-11） */
  const cycleSet = new Set((window.__hqCycle && window.__hqCycle !== 'all') ? [window.__hqCycle] : []);
  /* 2026-11-16：任务太多，加关键词搜索（标题 / 说明 / 部门 / 发布人 / 门店名，空格分隔多词 AND） */
  let kw = '';
  const statBox = h('div');
  const scopeBar = h('div', { class: 'm2-toolrow', style: { marginLeft: 'auto' } });
  const tabsBar = h('div', { class: 'tabs chip-tabs seg-track' });
  const cycleBar = h('div', { class: 'tabs chip-tabs' });
  const clearSlot = h('span', { class: 'flt-clear-slot' });
  /* 搜索框：只建一次，避免 paint 重建导致失焦 */
  const searchInput = h('input', {
    class: 'flt-search-inp', type: 'search', placeholder: '搜索任务标题 / 说明 / 部门 / 门店',
    autocomplete: 'off',
    oninput: () => { kw = searchInput.value; syncSearchClear(); schedulePaint(); },
    onkeydown: (e) => { if (e.key === 'Escape') { searchInput.value = ''; kw = ''; syncSearchClear(); paint(); } }
  });
  const searchClearBtn = h('button', {
    class: 'flt-search-x', type: 'button', title: '清除搜索',
    onclick: () => { searchInput.value = ''; kw = ''; syncSearchClear(); paint(); searchInput.focus(); }
  }, '×');
  const searchBox = h('div', { class: 'flt-search' }, [searchInput, searchClearBtn]);
  function syncSearchClear() {
    searchClearBtn.style.display = searchInput.value ? 'inline-flex' : 'none';
  }
  syncSearchClear();
  /* 输入防抖：不每敲一个字就整页重绘 */
  let _kwTimer = null;
  function schedulePaint() {
    if (_kwTimer) clearTimeout(_kwTimer);
    _kwTimer = setTimeout(() => { _kwTimer = null; paint(); }, 180);
  }
  const listBox = h('div');
  /* 筛选行标签（与任务来源行同宽，保证两行选项左对齐） */
  const statusLabel = null; /* 标签已内联到 .flt-group，保留变量避免旧引用报错 */
  /* 手机端的部门筛选：与其他页一致，渲染成 .tabs 交给 m2-ui 收进弹窗 */
  const deptBar = h('div');
  const mfBarBox = h('div');   /* 手机端药丸容器，paint 时重建以回显筛选状态 */
  let repaintDept = null;   /* paintDeptBar 在下面的块里定义，这里留一个函数级引用给 paint 用 */

  /** 当前「任务来源」选中的范围说明 */
  function scopeTip() {
    if (scopeSet.size === 0) return '未选择';
    if (scopeSet.size === 2) return '全部部门';
    return scopeSet.has('mine') ? '我发布的' : '其他部门发布的';
  }
  /** 应用「任务来源」筛选后的任务 */
  function sourceItems() {
    const mineOn = scopeSet.has('mine'), othersOn = scopeSet.has('others');
    return state.tasks.filter(t => !t.redacted && ((mineOn && t.creatorId === me.id) || (othersOn && t.creatorId !== me.id)));
  }
  /** 关键词命中判断：标题/说明/部门/发布人/门店名，多词空格分隔 = 全部命中 */
  function kwHit(t, words) {
    if (!words.length) return true;
    const storeNames = (t.storeIds || []).map(sid => {
      const s = (typeof getStore === 'function') ? getStore(sid) : null;
      return s ? s.name : '';
    }).join(' ');
    const hay = [t.title, t.content, t.dept, t.creatorName, storeNames].filter(Boolean).join(' ').toLowerCase();
    return words.every(w => hay.indexOf(w) >= 0);
  }
  function kwWords() {
    return String(kw || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  }
  function base() {
    let l = sourceItems();
    if (deptSet.size) l = l.filter(t => deptSet.has(t.dept));
    if (cycleSet.size) l = l.filter(t => cycleSet.has(t.cycle));
    if (tabSet.size) l = l.filter(t => (t.status === 'active' ? tabSet.has('active') : tabSet.has('stopped')));
    const words = kwWords();
    if (words.length) l = l.filter(t => kwHit(t, words));
    return l.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  /* 任务来源筛选行：与门店端发布人筛选同构（标签 + 多选 chips + 清除），新建任务按钮并入同一行右端 */
  function paintScope() {
    /* 2026-10-29：两端统一，不再用「我发布的 / 其他部门」段选；部门筛选见下方 deptBar */
    clear(scopeBar);
    scopeBar.appendChild(h('div', { class: 'm2-toolrow' }, [
      M2() ? null : h('button', {
        class: 'btn',
        onclick: () => (window.CwsjImport ? window.CwsjImport.open(paintAll) : toast('批量导入模块未加载，请刷新页面', 'err'))
      }, '批量导入'),
      h('button', { class: 'btn btn-primary', onclick: () => openTaskForm(null, paintAll) }, '+ 新建任务')
    ]));
  }

  /* 手机端：不再放「我发布的 / 其他部门」段选，默认只看我发布的；
     管委会要看全公司时用筛选里的范围项（后续批次加） */
  function paintScopeMobile() {
    clear(scopeBar);
    scopeBar.appendChild(h('div', { class: 'm2-toolrow' }, [
      h('button', { class: 'btn m2-newtask', onclick: () => openTaskForm(null, paintAll) }, '+ 新建任务')
    ]));
  }

  function renderActions() {
    const anyFilter = deptSet.size || cycleSet.size || tabSet.size !== 1 || !tabSet.has('active');
    setPageActions([
      anyFilter ? h('button', {
        class: 'btn btn-sm btn-ghost',
        onclick: () => {
          deptSet.clear(); cycleSet.clear(); tabSet.clear(); tabSet.add('active');
          kw = ''; if (searchInput) { searchInput.value = ''; syncSearchClear(); }
          if (typeof cycleFilter !== 'undefined' && cycleFilter) cycleFilter.refresh();
          paint();
        }
      }, '清除筛选') : null,
      M2() ? null : h('button', {
        class: 'btn btn-sm',
        onclick: () => (window.CwsjImport ? window.CwsjImport.open(paintAll) : toast('批量导入模块未加载，请刷新页面', 'err'))
      }, '批量导入'),
      h('button', { class: 'btn btn-sm btn-primary', onclick: () => openTaskForm(null, paintAll) }, '+ 新建任务')
    ]);
  }

  /* 手机端筛选：三颗药丸，选项进底部弹层（2026-11-06） */
  function buildMobileBar() {
    const stText = tabSet.size === 1 && tabSet.has('stopped') ? '已停止'
      : tabSet.size === 1 && tabSet.has('active') ? '进行中' : '全部';
    const deptText = deptSet.size === 0 ? '全部'
      : deptSet.size === 1 ? Array.from(deptSet)[0] : '已选 ' + deptSet.size + ' 个';
    const cycText = cycleSet.size === 0 ? '全部'
      : cycleSet.size === 1 ? (CYCLE_LABEL[Array.from(cycleSet)[0]] || '1 项') : '已选 ' + cycleSet.size + ' 个';
    return h('div', { class: 'mf-bar' }, [
      filterPill({
        label: '状态', value: stText, active: stText !== '全部',
        onClick: () => {
          const cur = new Set(tabSet.size === 1 ? Array.from(tabSet) : []);
          openFilterSheet({
            title: '任务状态', multi: false,
            options: [{ v: 'active', t: '进行中' }, { v: 'stopped', t: '已停止' }],
            selected: cur,
            onChange: () => { tabSet.clear(); if (cur.size) tabSet.add(Array.from(cur)[0]); paint(); }
          });
        }
      }),
      filterPill({
        label: '部门', value: deptText, active: deptSet.size > 0, count: deptSet.size || '',
        onClick: () => openFilterSheet({
          title: '部门', multi: true,
          options: Array.from(new Set(state.tasks.map(t => t.dept).filter(Boolean)))
            .map(d => ({ v: d, t: d, n: state.tasks.filter(x => x.dept === d).length })),
          selected: deptSet, onChange: () => paint()
        })
      }),
      filterPill({
        label: '类型', value: cycText, active: cycleSet.size > 0, count: cycleSet.size || '',
        onClick: () => openFilterSheet({
          title: '任务类型', multi: true,
          options: [['daily', '每日必做'], ['weekly', '每周必做'], ['monthly', '每月必做'], ['once', '专项任务']]
            .map(([k, t]) => ({ v: k, t: t, n: state.tasks.filter(x => x.cycle === k).length })),
          selected: cycleSet, onChange: () => paint()
        })
      })
    ]);
  }

  function paint() {
    const src = sourceItems();
    let overdueTotal = 0, dueTotal = 0, doneTotal = 0, expTotal = 0;
    src.filter(t => t.status === 'active').forEach(t => {
      const p = taskProgress(t);
      overdueTotal += p.overdue; dueTotal += p.dueSoon; doneTotal += p.done; expTotal += p.expected;
    });
    const actN = src.filter(t => t.status === 'active').length;

    /* 类型下拉的数量随部门筛选联动（cycleFilter 在下面定义，paint 首次调用时已存在） */
    if (typeof cycleFilter !== 'undefined' && cycleFilter) cycleFilter.refresh();

    /* 顶栏操作随筛选状态刷新 */
    renderActions();
    /* 手机端药丸回显 */
    if (M2() && mfBarBox) { clear(mfBarBox); mfBarBox.appendChild(buildMobileBar()); }

    clear(tabsBar);
    tabsBar.appendChild(h('div', {
      class: 'tab' + (tabSet.size === 0 ? ' active' : ''),
      onclick: () => { tabSet.clear(); paint(); }
    }, [h('span', { text: '全部' }), h('span', { class: 'cnt' }, String(src.length))]));
    [['active', '进行中', actN], ['stopped', '已停止', src.length - actN]].forEach(([k, l, n]) => tabsBar.appendChild(h('div', {
      class: 'tab' + (tabSet.has(k) ? ' active' : ''), onclick: () => { tabSet.has(k) ? tabSet.delete(k) : tabSet.add(k); paint(); }
    }, [l, h('span', { class: 'cnt' }, String(n))])));

    clear(statBox);
    /* KPI 条：一块面板 + 内部发丝线，主指标左宽，其余降级读数（第二批 v2） */
    const coverN = new Set(src.filter(t => t.status === 'active').flatMap(t => t.storeIds)).size;
    const fig = (val, label, cls) => h('div', { class: 'kpi' + (cls ? ' ' + cls : '') }, [
      h('div', { class: 'kpi-v', text: String(val) }),
      h('div', { class: 'kpi-l', text: label })
    ]);
    /* 手机上列宽只有 90px，标签用短名，避免折行 */
    const L = {
      doing: M2() ? '进行中' : '进行中任务',
      overdue: M2() ? '逾期门店' : '逾期未提交门店',
      due: M2() ? '即将到期' : '即将到期门店',
      rate: M2() ? '完成率' : '本期完成率'
    };
    statBox.appendChild(h('div', { class: 'kpi-strip' }, [
      h('div', { class: 'kpi-main' }, [
        h('span', { class: 'kpi-v', text: String(actN) }),
        h('div', { class: 'kpi-lblock' }, [
          h('div', { class: 'kpi-l', text: L.doing })
        ])
      ]),
      fig(overdueTotal, L.overdue, overdueTotal ? 'is-danger' : ''),
      fig(dueTotal, L.due, dueTotal ? 'is-warn' : ''),
      fig(expTotal ? pct(doneTotal, expTotal).toFixed(1) + '%' : '—', L.rate)
    ]));

    const list = base();
    clear(listBox);
    if (!list.length) {
      listBox.appendChild(emptyNode(
        kwWords().length ? ('没有匹配「' + kw.trim() + '」的任务')
          : (scopeSet.size === 0 ? '未选择任务来源，当前没有可显示的任务'
            : (scopeSet.size === 1 && scopeSet.has('mine') ? '还没有你发布的任务，点击右上角「新建任务」下发'
              : '当前筛选下没有任务')), null, 'checklist'));
      return;
    }
    if (kwWords().length) {
      listBox.appendChild(h('div', { class: 'kw-hint' }, [
        h('span', { text: '匹配 ' + list.length + ' 条' }),
        h('button', {
          class: 'kw-clear', type: 'button',
          onclick: () => { kw = ''; if (searchInput) searchInput.value = ''; syncSearchClear(); paint(); }
        }, '清除搜索')
      ]));
    }
    const l = h('div', { class: 'task-list' });
    list.forEach(t => l.appendChild(taskAdminCard(t, paintAll)));
    listBox.appendChild(l);
  }

  function paintAll() { paintScope(); paint(); }

  paintAll();
  /* 2026-10-29：部门筛选与右侧按钮放同一行，避免中间留一条空白 */
  const topRow = h('div', { class: 'hq-top' });
  wrap.appendChild(topRow);
  {
    /* 部门：平铺胶囊 + 溢出折叠（方案 A） */
    deptBar.classList.add('flt-group');
    deptBar.appendChild(h('span', { class: 'flt-gl', text: '部门' }));
    {
      const cnt0 = {};
      state.tasks.forEach(t => { if (!t.redacted && t.dept) cnt0[t.dept] = (cnt0[t.dept] || 0) + 1; });
      const deptFilter = chipFilterWithMore({
        label: '部门', max: 10,      /* 2026-11-11：先换行，超过 10 个才折叠 */
        options: () => Array.from(new Set(state.tasks.map(t => t.dept).filter(Boolean)))
          .map(d => ({ v: d, t: d, n: cnt0[d] || 0 })),
        selected: deptSet,
        onChange: () => { paintAll(); }
      });
      deptBar.appendChild(deptFilter.el);
      repaintDept = () => deptFilter.refresh();
    }

    /* 类型：同样平铺，4 个以内不会折叠 */
    cycleBar.classList.add('flt-group');
    cycleBar.appendChild(h('span', { class: 'flt-gl', text: '类型' }));
    const cycleFilter = chipFilterWithMore({
      label: '类型', max: 4,
      options: () => {
        const scoped = (deptSet.size ? state.tasks.filter(t => deptSet.has(t.dept)) : state.tasks).filter(t => !t.redacted);
        return ['daily', 'weekly', 'monthly', 'once'].map(k => [k, CYCLE_LABEL[k]])
          .map(([k, l]) => ({ v: k, t: l, n: scoped.filter(t => t.cycle === k).length }));
      },
      selected: cycleSet,
      onChange: () => paint()
    });
    cycleBar.appendChild(cycleFilter.el);
    /* 手机：药丸 + 弹层；桌面：状态底板 + 矩形标签（2026-11-06） */
    if (M2()) {
      wrap.appendChild(h('div', { class: 'mf-search' }, [searchBox]));
      wrap.appendChild(mfBarBox);
    } else {
      /* 类型已移到左侧导航（桌面端），筛选条只留 状态 / 部门 */
      const bar = h('div', { class: 'flt-bar' }, [
        h('div', { class: 'flt-group flt-seg' }, [h('span', { class: 'flt-gl', text: '状态' }), tabsBar]),
        h('span', { class: 'flt-sep' }),
        deptBar,
        searchBox
      ]);
      wrap.appendChild(bar);
    }

  }
  wrap.appendChild(statBox); wrap.appendChild(listBox);
  window.__pageRefresh = paintAll;
  return wrap;
}

/** 管理视角任务卡 */
function taskAdminCard(t, refresh) {
  const p = taskProgress(t);
  /* 只提示任务发布人本人：这家有几笔逾期理由等他审批（待审批仍按逾期计）。 */
  const pendingExcuseN = (me && t.creatorId === me.id) ? pendingExcusesForTask(t.id) : 0;
  const m = t.status === 'active' ? null : { label: '已停止', tag: 'tag-gray' };
  /* 状态只在异常时才上色：正常态中性，临期黄、逾期红、已停止灰 */
  const stCls = t.status !== 'active' ? ' st-stopped' : (p.overdue ? ' st-overdue' : p.dueSoon ? ' st-due' : '');
  const openDetail = () => { const _pd = periodDate(t, new Date()); return openTaskDetail({ task: t, due: occDue(t, _pd), key: occKey(t, _pd), rec: null, status: 'normal' }); };
  const card = h('div', {
    class: 'task-card hq-card' + stCls + (t.privacy ? ' is-private' : ''), dataset: { taskId: t.id || '' },
    title: '点击查看进度明细',
    onclick: (ev) => { if (ev.target.closest('a,button,img')) return; openDetail(); }
  });
  /* 隐私任务：右下角一枚大号锁形水印（lucide/lock 原路径，纯装饰 aria-hidden） */
  if (t.privacy) {
    card.appendChild(h('span', {
      class: 'privacy-mark', 'aria-hidden': 'true',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
    }));
  }
  card.appendChild(h('div', { class: 'tc-head' }, [
    h('div', { style: { flex: '1', minWidth: '0' } }, [
      h('div', { class: 'tc-title', text: t.title }),
      h('div', { class: 'tc-meta' }, [
        t.privacy ? tagNode('隐私', 'tag-gray') : null,
        tagNode(CYCLE_LABEL[t.cycle], CYCLE_TAG[t.cycle]),
        h('span', {}, cycleDesc(t)),
        h('span', { class: 'sep' }, '·'),
        h('span', {}, t.dept + ' · ' + t.creatorName),
        /* 手机上只留「类型 / 时间 / 部门·人」，重要程度与发布日进详情看 */
        M2() ? null : h('span', { class: 'sep' }, '·'),
        M2() ? null : h('span', {}, '重要程度'),
        M2() ? null : starsNode(t.priority),
        M2() ? null : h('span', { class: 'sep' }, '·'),
        M2() ? null : h('span', {}, '发布于 ' + ymd(t.createdAt))
      ])
    ]),
    h('div', { class: 'tc-right' }, [
      pendingExcuseN ? tagNode('待审批 ' + pendingExcuseN + ' 条', 'tag-yellow') : null,
      p.overdue ? tagNode('逾期 ' + p.overdue + ' 家', 'tag-red') : null,
      p.dueSoon ? tagNode('临期 ' + p.dueSoon + ' 家', 'tag-yellow') : null,
      m ? tagNode(m.label, m.tag) : null
    ])
  ]));
  if (t.content) card.appendChild(h('div', { class: 'tc-body', text: t.content }));

  /* 任务附件：图片 + 链接（与门店端卡片同一套组件，2026-11-03） */
  const tImg = (typeof thumbsNode === 'function') ? thumbsNode(t.images) : null;
  if (tImg) card.appendChild(tImg);
  const tLink = (typeof linksNode === 'function') ? linksNode(t.links) : null;
  if (tLink) card.appendChild(tLink);

  /* 进度：一条 + 右侧数字，不再重复文案 */
  const rateCls = p.rate >= 90 ? 'ok' : p.rate >= 60 ? '' : 'danger';
  card.appendChild(h('div', { class: 'tc-progress' }, [
    h('div', { class: 'tc-bar' }, progressNode(p.rate, rateCls)),
    h('span', { class: 'tc-num', text: p.done + '/' + p.expected + ' · ' + p.rate.toFixed(0) + '%' })
  ]));

  /* 只留 ⋯ 菜单；主操作变成整卡点击（破坏性操作仍带二次确认） */
  const moreBtn = h('button', {
    class: 'btn-more', title: '更多操作', html: iconSvg('more', 16),
    onclick: (ev) => {
      ev.stopPropagation();
      const items = [
        pendingExcuseN ? ['待我审批（' + pendingExcuseN + '）', () => go('hq-excuses')] : null,
        ['进度明细', () => openDetail()],
        ['督办看板', () => openTaskBoardFor(t)],
        canManageTask(t) ? ['编辑', () => openTaskForm(t, refresh)] : null,
        canManageTask(t) ? (t.status === 'active'
          ? ['停止任务', () => confirmDialog({
            title: '停止任务', message: '停止后该任务不再生成新的周期实例，已产生的完成记录会保留。', okText: '停止任务',
            onOk: async () => {
              try { await stopTask(t.id); toast('任务已停止', 'ok'); refresh(); }
              catch (err) { toast('停止失败：' + err.message, 'err'); }
            }
          })]
          : ['恢复运行', async () => {
            try { await resumeTask(t.id); toast('任务已恢复运行', 'ok'); refresh(); }
            catch (err) { toast('恢复失败：' + err.message, 'err'); }
          }]) : null,
        canManageTask(t) ? ['删除任务', () => confirmDialog({
          title: '删除任务', message: '删除后任务及其全部完成记录将不可恢复，确定继续？', danger: true, okText: '删除',
          onOk: async () => {
            try { await removeTask(t.id); toast('任务已删除', 'ok'); refresh(); }
            catch (err) { toast('删除失败：' + err.message, 'err'); }
          }
        }), 'danger'] : null
      ].filter(Boolean);
      const r = ev.currentTarget.getBoundingClientRect();
      const pop = h('div', { class: 'menu-pop', style: { top: (r.bottom + 6) + 'px', left: Math.max(8, r.right - 150) + 'px' } },
        items.map(([label, fn, cls]) => h('button', {
          class: cls || '',
          onclick: (e2) => { e2.stopPropagation(); pop.remove(); document.removeEventListener('click', close); fn(); }
        }, label)));
      const close = () => { pop.remove(); document.removeEventListener('scroll', close, true); };
      document.body.appendChild(pop);
      setTimeout(() => document.addEventListener('click', close), 0);
      document.addEventListener('scroll', close, true);
    }
  });
  card.appendChild(moreBtn);
  return card;
}

/* ---------------- 新建/编辑任务表单 ---------------- */
function openTaskForm(task, onDone, opts) {
  const isEdit = !!task;
  const carry = (opts && opts.fromTask) || null;
  const d = task || (carry ? Object.assign({}, carry, { id: undefined, status: 'active', stoppedAt: null }) : null) || {
    title: '', content: '', cycle: 'daily', time: '18:00', weekday: 5, monthDay: 25,
    deadline: ymdhm(addDays(new Date(), 3)), storeIds: [], priority: 4, remindBeforeMin: 120, remindOverdue: true,
    images: [], links: [], startDate: ymd(new Date()), stopDate: ''
  };
  const ref = {
    title: inputNode({ value: d.title, placeholder: '例如：营业前设备自检与卫生清洁' }),
    content: textareaNode({ rows: '4', value: d.content, placeholder: '写清做什么、做到什么标准、需要上传什么凭证' }),
    time: inputNode({ type: 'time', value: d.time || '18:00', style: { width: '150px' } }),
    showFrom: inputNode({ type: 'time', value: d.showFrom || '', style: { width: '150px' } }),
    weekday: selectNode(WD_CN.map((w, i) => ({ v: i + 1, t: '每周' + w })), d.weekday || 5, { style: { width: '160px' } }),
    monthDay: selectNode(Array.from({ length: 31 }, (_, i) => ({ v: i + 1, t: '每月 ' + (i + 1) + ' 日' })), d.monthDay || 25, { style: { width: '160px' } }),
    deadline: inputNode({ type: 'datetime-local', value: localDateTimeValue(d.deadline) }),
    startDate: inputNode({ type: 'date', value: d.startDate || ymd(new Date()) }),
    stopDate: inputNode({ type: 'date', value: d.stopDate || '' }),
    remind: null
  };
  /* 次日截止（2026-11-24）：每日任务可设成「次日 00:00–06:00」截止。
     凌晨关店的门店过了 0 点提交仍算前一天那一期，不会 0 点就变逾期。 */
  let dueNextDay = !!d.dueNextDay;
  const dueDayChips = h('div', { class: 'tabs', style: { marginTop: '8px' } });
  const dueDayErr = h('div', { class: 'fhint', style: { margin: '4px 0 0', color: 'var(--danger)' }, text: '' });
  const timeBox = h('div', {}, [ref.time, dueDayChips, dueDayErr]);
  function dueNextDayBad() {
    return cycle === 'daily' && dueNextDay && !!ref.time.value && ref.time.value > '06:00';
  }
  function paintDueDay() {
    clear(dueDayChips);
    if (cycle !== 'daily') {
      dueNextDay = false; dueDayErr.textContent = '';
      ref.time.classList.remove('inp-err');
      return;
    }
    [[false, '当天'], [true, '次日']].forEach(([v, t]) => {
      dueDayChips.appendChild(h('div', {
        class: 'tab' + (v === dueNextDay ? ' active' : ''),
        onclick: () => { dueNextDay = v; paintDueDay(); }
      }, t));
    });
    const bad = dueNextDayBad();
    ref.time.classList.toggle('inp-err', bad);
    dueDayErr.textContent = bad ? '次日截止最晚 06:00，请把时刻改到 00:00–06:00 之间' : '';
  }
  ref.time.addEventListener('input', paintDueDay);
  ref.time.addEventListener('change', paintDueDay);
  /* 实时校验：结束日期早于开始日期就立刻标红（2026-10-30） */
  function checkDateRange() {
    const bad = !!(ref.stopDate.value && ref.startDate.value && ref.stopDate.value < ref.startDate.value);
    ref.stopDate.classList.toggle('inp-err', bad);
    if (ref.stopDate.value) ref.stopDate.min = ref.startDate.value || '';
    return !bad;
  }
  function checkDeadline() {
    if (cycle !== 'once') { ref.deadline.classList.remove('inp-err'); return true; }
    /* 编辑历史任务时原截止时间不变，不应因已经过期而标红/拦住保存。 */
    if (isEdit && d.deadline && ref.deadline.value === localDateTimeValue(d.deadline)) {
      ref.deadline.classList.remove('inp-err'); return true;
    }
    const bad = !!ref.deadline.value && new Date(ref.deadline.value).getTime() < Date.now() - 60000;
    ref.deadline.classList.toggle('inp-err', bad);
    return !bad;
  }
  ref.deadline.addEventListener('input', checkDeadline);
  ref.deadline.addEventListener('change', checkDeadline);
  ref.startDate.addEventListener('input', checkDateRange);
  ref.startDate.addEventListener('change', checkDateRange);
  ref.stopDate.addEventListener('input', checkDateRange);
  ref.stopDate.addEventListener('change', checkDateRange);
  /* 到期前提醒：chip 单选，档位随周期变化（2026-10-30） */
  let remindMin = (d.remindBeforeMin === undefined ? 120 : d.remindBeforeMin);
  const REMIND_OPTS = {
    daily: [[0, '不提醒'], [15, '15 分钟'], [30, '30 分钟'], [60, '1 小时'], [120, '2 小时'], [240, '4 小时'], [720, '12 小时']],
    weekly: [[0, '不提醒'], [60, '1 小时'], [120, '2 小时'], [720, '12 小时'], [1440, '1 天'], [2880, '2 天'], [4320, '3 天']],
    monthly: [[0, '不提醒'], [120, '2 小时'], [720, '12 小时'], [1440, '1 天'], [4320, '3 天'], [10080, '7 天']],
    once: [[0, '不提醒'], [120, '2 小时'], [720, '12 小时'], [1440, '1 天'], [4320, '3 天'], [10080, '7 天']]
  };
  const remindRow = h('div', { class: 'tabs', style: { flexWrap: 'wrap' } });
  const remindHint = h('span', { class: 'fhint', style: { margin: '6px 0 0', display: 'block' }, text: '' });
  const remindTitleEl = h('div', { class: 'rm-title' });
  function remindTitle() {
    const hit = (REMIND_OPTS[cycle] || []).find(o => o[0] === remindMin);
    const t = hit ? hit[1] : '不提醒';
    return remindMin === 0 ? '到期不提醒，只在逾期后提示' : '到期前 ' + t + ' 提醒门店';
  }
  let remindAdjusted = false;
  function paintRemind() {
    const opts = REMIND_OPTS[cycle] || REMIND_OPTS.daily;
    if (!opts.some(o => o[0] === remindMin)) {
      remindMin = opts[2] ? opts[2][0] : 0;
      remindAdjusted = true;
    }
    clear(remindRow);
    opts.forEach(([v, t]) => {
      remindRow.appendChild(h('div', {
        class: 'tab' + (v === remindMin ? ' active' : ''),
        onclick: () => { remindMin = v; remindAdjusted = false; paintRemind(); }
      }, t));
    });
    if (remindTitleEl) remindTitleEl.textContent = remindTitle();
    remindHint.textContent = remindAdjusted
      ? '该周期不支持原来的提前量，已自动改为「' + (opts.find(o => o[0] === remindMin) || [0, ''])[1] + '」'
      : '';
  }

  let cycle = d.cycle;
  let priority = d.priority;
  paintRemind();
  let remindOverdue = d.remindOverdue !== false;
  const images = (d.images || []).slice();
  const links = (d.links || []).slice().map(l => ({ title: l.title, url: l.url }));

  /* 周期选择 */
  const cycleRow = h('div', { class: 'radio-cards' });
  const CYCLE_INFO = [
    ['daily', '每日必做', '每天重复，长期运行'],
    ['weekly', '每周必做', '每周指定星期重复'],
    ['monthly', '每月必做', '每月指定日期重复'],
    ['once', '专项任务', '执行一次后停止']
  ];
  function paintCycle() {
    clear(cycleRow);
    if (isEdit) {
      /* 已下发的任务不允许改周期：四个卡片渲染成灰态，不可点击，也不给"新建"按钮（防误触） */
      CYCLE_INFO.forEach(([v, t, sub]) => {
        cycleRow.appendChild(h('div', {
          class: 'radio-card' + (cycle === v ? ' on' : '') + ' rc-locked',
          title: '任务已下发，周期不可修改'
        }, [
          h('div', { class: 'rc-t', text: t }),
          h('div', { class: 'rc-d', text: sub })
        ]));
      });
      cycleRow.appendChild(h('div', {
        class: 'fhint', style: { width: '100%', margin: '6px 0 0' },
        text: '任务已下发，周期不可修改（修改会让历史考核数据的含义变化）。需要换周期请停止此任务后重新下发一条。'
      }));
      return;
    }
    CYCLE_INFO.forEach(([v, t, sub]) => cycleRow.appendChild(h('div', {
      class: 'radio-card' + (cycle === v ? ' on' : ''), onclick: () => { cycle = v; paintCycle(); paintDynamic(); paintRemind(); }
    }, [h('div', { class: 'rc-t', text: t }), h('div', { class: 'rc-d', text: sub })])));
  }
  const dynBox = h('div');
  function paintDynamic() {
    clear(dynBox);
    const rec = cycle !== 'once';
    dynBox.appendChild(h('div', { class: 'fgrid c2' }, [
      fgroup('截止时刻', timeBox, '门店需在该时刻前完成并提交'),
      cycle === 'daily'
        ? fgroup('开始显示时间（可选）', ref.showFrom, '留空 = 全天显示。晚班任务填 13:00，13 点前不出现在门店「今日」，只在折叠行里提示', false)
        : h('div', { style: { display: 'none' } }, [ref.showFrom]),
      cycle === 'weekly' ? fgroup('每周哪一天', ref.weekday, null, true)
        : cycle === 'monthly' ? fgroup('每月哪一天', ref.monthDay, '若当月不足该日，自动取当月最后一天', true)
          : cycle === 'once' ? fgroup('截止时间（日期+时间）', ref.deadline, '专项任务到点未完成即标红', true)
            : h('div', {})
    ]));
    if (cycle === 'once') timeBox.style.display = 'none'; else timeBox.style.display = '';
    paintDueDay();
    dynBox.appendChild(h('div', { class: 'fgrid c2' }, [
      fgroup(rec ? '生效开始日期' : '派发日期', ref.startDate, rec ? '循环任务从该日期起长期运行' : null, rec),
      rec ? fgroup('结束日期（可选）', ref.stopDate, '留空 = 长期运行不停', false) : h('div', {})
    ]));
  }

  const picker = storePicker(d.storeIds || [], null);
  const star = starPicker(d.priority, v => { priority = v; });

  /* ---- 隐私任务（2026-11-16）：默认公开；勾上后只有「我 + 勾选的人 + 管理员」能看到 ----
     管理员兜底这件事对任何人都不提示，界面上不写。 */
  let privacy = !!d.privacy;
  const visibleSet = new Set(d.visibleTo || []);
  const peopleBox = h('div', { style: { marginTop: '10px' } });
  function paintPeople() {
    clear(peopleBox);
    peopleBox.style.display = privacy ? '' : 'none';
    if (!privacy) return;
    const hqs = (state.hqUsers || []).filter(p => p.enabled !== false && p.id !== me.id);
    if (!hqs.length) { peopleBox.appendChild(h('div', { class: 'fhint', text: '没有可选的人' })); return; }

    const countEl = h('span', { class: 'vp-n', text: String(visibleSet.size) });
    peopleBox.appendChild(h('div', { class: 'vp-head' }, [
      h('span', { text: '谁可以看（不选 = 只有我自己）' }),
      countEl
    ]));

    /* 按部门分组：一行一个部门，部门名在左、人名在右；未选灰、选中亮 */
    const byDept = {};
    hqs.forEach(p => { const d = p.dept || '未分部门'; (byDept[d] = byDept[d] || []).push(p); });
    const panel = h('div', { class: 'vp-panel' });
    Object.keys(byDept).sort((a, b) => a.localeCompare(b, 'zh')).forEach(dept => {
      const chips = h('div', { class: 'vp-chips' });
      byDept[dept].slice()
        .sort((x, y) => String(x.name).localeCompare(String(y.name), 'zh'))
        .forEach(p => {
          const chip = h('div', {
            class: 'vp-chip' + (visibleSet.has(p.id) ? ' on' : ''),
            title: p.name + (p.dept ? '·' + p.dept : ''),
            text: p.name,
          });
          chip.onclick = () => {
            if (visibleSet.has(p.id)) visibleSet.delete(p.id); else visibleSet.add(p.id);
            chip.classList.toggle('on');
            countEl.textContent = String(visibleSet.size);
          };
          chips.appendChild(chip);
        });
      panel.appendChild(h('div', { class: 'vp-row' }, [
        h('span', { class: 'vp-dept', text: dept }), chips
      ]));
    });
    peopleBox.appendChild(panel);
  }
  paintPeople();

  /* ---- 可见身份（2026-12-14）：门店里只有勾选的身份能在「我的任务」看到这条 ----
     默认只勾店长（老任务没有这个字段 = 所有人可见）；一个都不勾不允许保存。 */
  const LOOK_TIERS = ['店长', '管理组', '技术主管', '技术经理', '技术员', '店员'];
  /* 新建默认只勾店长；编辑老任务时没这个字段 → 回填「升级前的可见范围」，
     否则保存一次就把管理组/技术主管悄悄挡在外面了 */
  const initialLook = (Array.isArray(d.lookTiers) && d.lookTiers.length)
    ? d.lookTiers
    : (isEdit ? LOOK_TIERS.slice() : ['店长']);
  const lookSet = new Set(initialLook);
  const lookBox = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', margin: 0 } });
  function paintLook() {
    clear(lookBox);
    LOOK_TIERS.forEach((t) => {
      lookBox.appendChild(h('div', {
        class: 'tab stf-chip' + (lookSet.has(t) ? ' active' : ''),
        onclick: () => {
          if (lookSet.has(t)) lookSet.delete(t); else lookSet.add(t);
          paintLook();
        },
      }, t));
    });
  }
  paintLook();

  const body = h('div', {}, [
    fgroup('任务标题', ref.title, null, true),
    fgroup('任务说明', ref.content, '门店在任务卡片上会看到这段说明', true),
    fgroup('任务类型', cycleRow, '每日/每周/每月必做 = 设定一次后长期自动循环；专项任务 = 只下发一次'),
    dynBox,
    fgroup('派发门店', picker.node, '可多选，按城市分组展示', true),
    fgroup('可见范围', h('div', {}, [
      switchNode(privacy, '隐私任务（只有我和下面勾选的人能看到）', v => { privacy = v; paintPeople(); }),
      peopleBox
    ]), '不勾 = 全总部可见；门店不受影响，被派到的门店照样能看到并提交'),
    fgroup('可见身份', lookBox, '门店里只有勾选的身份能在「我的任务」看到这条；店长默认勾选，可取消。不勾任何身份无法发布'),
    fgroup('重要程度', star, '影响门店端任务的排序与提醒强度'),
    fgroup('提醒门店', h('div', { class: 'rm-box' }, [
      h('div', { class: 'rm-head' }, [
        remindTitleEl,
        h('div', { class: 'rm-sub', text: '按当前周期可选的最小档位；改周期后档位会自动调整' })
      ]),
      remindRow,
      remindHint,
      h('div', { style: { marginTop: '10px' } },
        switchNode(remindOverdue, '逾期后每天再提醒一次（任务在门店端标红）', v => { remindOverdue = v; }))
    ])),
    fgroup('任务附件图片（可选）', imgUploader(images, null, 30)),
    fgroup('相关链接（可选）', linkEditor(links, null))
  ]);
  paintCycle(); paintDynamic();

  let saving = false;
  const inst = openModal({
    title: isEdit ? '编辑任务' : '新建任务',
    sub: isEdit ? task.title : '下发任务到指定门店，可设置循环周期与提醒规则',
    wide: true,
    body: body,
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-primary', onclick: async () => {
          if (saving) return;
          const title = ref.title.value.trim();
          const content = ref.content.value.trim();
          if (!title) { toast('请填写任务标题', 'err'); return; }
          if (!content) { toast('请填写任务说明', 'err'); return; }
          const storeIds = picker.get();
          if (!storeIds.length) { toast('请至少选择一家门店', 'err'); return; }
          if (cycle !== 'once' && !ref.time.value) { toast('请设置截止时刻', 'err'); return; }
          if (dueNextDayBad()) { toast('次日截止最晚 06:00，请把时刻改到 00:00–06:00 之间', 'err'); return; }
          if (cycle === 'once' && !ref.deadline.value) { toast('请设置截止时间', 'err'); return; }
          if (!lookSet.size) { toast('至少选一个能看到这条任务的身份', 'err'); return; }
          /* 日期校验（2026-10-30）：截止不能早于现在；编辑历史任务时允许原截止时间不变 */
          if (cycle === 'once') {
            const unchanged = isEdit && d.deadline && ref.deadline.value === localDateTimeValue(d.deadline);
            const dl = new Date(ref.deadline.value).getTime();
            if (!unchanged && dl < Date.now() - 60000) {
              ref.deadline.classList.add('inp-err');
              toast('截止时间不能早于现在', 'err'); return;
            }
            ref.deadline.classList.remove('inp-err');
          }
          if (cycle !== 'once' && ref.stopDate.value && ref.startDate.value
            && ref.stopDate.value < ref.startDate.value) {
            ref.stopDate.classList.add('inp-err');
            toast('结束日期不能早于开始日期', 'err'); return;
          }
          ref.stopDate.classList.remove('inp-err');
          const payload = {
            title: title, content: content, cycle: cycle,
            time: cycle === 'once' ? (ref.deadline.value.slice(11, 16) || '18:00') : ref.time.value,
            dueNextDay: (cycle === 'daily') ? !!dueNextDay : false,
            showFrom: (cycle === 'daily' && ref.showFrom.value) ? ref.showFrom.value : null,
            weekday: Number(ref.weekday.value), monthDay: Number(ref.monthDay.value),
            deadline: cycle === 'once' ? localDateTimeToIso(ref.deadline.value) : null,
            storeIds: storeIds, priority: priority,
            privacy: privacy, visibleTo: privacy ? Array.from(visibleSet) : [],
            lookTiers: Array.from(lookSet),
            remindBeforeMin: Number(remindMin) || 0, remindOverdue: remindOverdue,
            images: images.slice(), links: links.filter(l => l.url && /^https?:/i.test(l.url)),
            startDate: resolveStartDate({
              isEdit: isEdit,
              startDate: ref.startDate.value,
              cycle: cycle,
              monthDay: Number(ref.monthDay.value),
              weekday: Number(ref.weekday.value)
            }),
            stopDate: (cycle !== 'once' && ref.stopDate.value) ? ref.stopDate.value : null
          };
          saving = true;
          try {
            if (isEdit) {
              /* 编辑走单条 PATCH：不把 dept 交给客户端覆盖，也不会带旧快照覆盖别条任务 */
              await patchTaskRemote(task.id, payload);
              toast('任务已更新', 'ok');
            } else {
              const nt = await createTask(payload);
              const shifted = nt && nt.startDate && nt.startDate > ymd(new Date());
              toast('任务已下发到 ' + storeIds.length + ' 家门店' +
                (shifted ? '（今天这点已过，首期从 ' + nt.startDate + ' 开始）' : ''), 'ok');
            }
            inst.close();
            onDone && onDone();
          } catch (err) {
            toast((isEdit ? '保存失败：' : '下发失败：') + (err && err.message ? err.message : '请重试'), 'err');
          } finally {
            saving = false;
          }
        }
      }, isEdit ? '保存修改' : '确认下发')
    ]
  });
}

/* =========================================================
   任务督办（任务 × 门店 矩阵）
   ========================================================= */
let _boardFilter = { dept: new Set(), cycle: new Set(), status: new Set(), onlyProblem: false };
/* ---------- 督办看板：可选日期（2026-11-11） ---------- */
let _boardDate = ymd(new Date());
function boardNow() {
  const p = String(_boardDate).split('-');
  const d = new Date(+p[0], +p[1] - 1, +p[2], 0, 0, 0);
  /* 看今天就取当前时刻；看过去那天取当天 23:59:59，状态与补交截断用同一时刻。 */
  if (ymd(d) === ymd(new Date())) return new Date();
  return new Date(+p[0], +p[1] - 1, +p[2], 23, 59, 59);
}
function boardAsOf() { return boardNow(); }
function boardDateRange() {
  return { min: ymd(addDays(new Date(), -89)), max: ymd(new Date()) };
}
function boardSetDate(v) {
  const r = boardDateRange();
  let d = String(v || '').slice(0, 10) || r.max;
  if (d > r.max) d = r.max;
  if (d < r.min) d = r.min;
  _boardDate = d;
  return d;
}

function pageHqBoard() {
  const wrap = h('div', { class: 'board-page' });
  const filterBox = h('div', { class: M2() ? 'flt-bare' : 'flt' });
  const boardBox = h('div');

  function tasksFiltered() {
    return state.tasks.filter(t => {
      if (t.redacted) return false;            /* 隐私任务：无权人只看统计，不进看板 */
      if (_boardFilter.dept.size && !_boardFilter.dept.has(t.dept)) return false;
      if (_boardFilter.cycle.size && !_boardFilter.cycle.has(t.cycle)) return false;
      if (_boardFilter.status.size && !_boardFilter.status.has(t.status)) return false;
      if (_boardFilter.onlyProblem) {
        const p = taskProgress(t, boardNow(), boardAsOf());
        if (!p.overdue) return false;
      }
      return true;
    }).sort((a, b) => {
      const pa = taskProgress(a, boardNow(), boardAsOf()), pb = taskProgress(b, boardNow(), boardAsOf());
      return (pb.overdue - pa.overdue) || (pb.dueSoon - pa.dueSoon) || 0;
    });
  }

  function paint() {
    clear(boardBox);
    const list = tasksFiltered();
    if (!list.length) { boardBox.appendChild(emptyNode('没有符合条件的任务', '📋')); return; }
    if (M2()) { paintCards(list); return; }
    /* 门店列 47px + 城市合并表头（2026-10-29 改版） */
    const all = allStores();
    const badSet = new Set();
    list.forEach(t => {
      const pp = taskProgress(t, boardNow(), boardAsOf());
      pp.cells.forEach(cc => { if (cc.status === 'overdue' || cc.status === 'due') badSet.add(cc.storeId); });
    });
    const stores = (_boardFilter.onlyProblem && badSet.size) ? all.filter(s => badSet.has(s.id)) : all;
    const groups = [];
    stores.forEach(s => {
      const m = s.name.match(/^(.*?)([一二三四五六七八九十]+)?店$/);
      const city = m ? m[1] : s.name;
      const branch = (m && m[2]) ? m[2] + '店' : '店';
      const last = groups[groups.length - 1];
      if (last && last.city === city) last.items.push({ s: s, branch: branch });
      else groups.push({ city: city, items: [{ s: s, branch: branch }] });
    });
    const thead = h('thead');
    const hr1 = h('tr', { class: 'city-row' });
    hr1.appendChild(h('th', { class: 'task-col' }, ''));
    groups.forEach(g => hr1.appendChild(h('th', { colspan: String(g.items.length) }, g.city)));
    hr1.appendChild(h('th', { class: 'prog-col', rowspan: '2', text: '本期进度' }));
    const hr2 = h('tr');
    hr2.appendChild(h('th', { class: 'task-col' }, h('span', { class: 'bm-corner', text: '任务 / 门店' })));
    groups.forEach(g => g.items.forEach(it => hr2.appendChild(h('th', {
      class: 'store-col', title: it.s.name
    }, [h('b', { text: g.city }), h('span', { text: it.branch })]))));
    thead.appendChild(hr1); thead.appendChild(hr2);

    const tbody = h('tbody');
    list.forEach(t => {
      const p = taskProgress(t, boardNow(), boardAsOf());
      const tr = h('tr');
      tr.appendChild(h('td', { class: 'task-col' }, [
        h('div', { class: 'bm-title', text: t.title }),
        h('div', { class: 'bm-meta' }, [
          tagNode(CYCLE_LABEL[t.cycle], CYCLE_TAG[t.cycle]),
          h('span', { class: 'bm-sub', text: cycleDesc(t) + ' · ' + t.dept })
        ])
      ]));
      stores.forEach(s => {
        const cell = p.cells.find(c => c.storeId === s.id);
        const st = cell ? cell.status : 'na';
        const M = STATUS_META[st] || STATUS_META.na;
        /* 逾期不再写文字：浅红块即可，悬停显示逾期时长（2026-11-06） */
        const glyph = st === 'done' || st === 'late' ? '✓' : (st === 'rejected' ? '!' : '');
        let tip = s.name + '：' + M.label;
        if (st === 'overdue' && cell && cell.due) {
          const hrs = Math.max(1, Math.floor((Date.now() - new Date(cell.due).getTime()) / 3600000));
          tip = s.name + '：逾期 ' + (hrs < 24 ? hrs + ' 小时' : Math.floor(hrs / 24) + ' 天');
        }
        const td = h('td', {}, h('div', {
          class: 'cell ' + (st === 'na' ? 'na' : st), title: tip,
          onclick: st === 'na' ? null : (() => openCellDetail(t, s.id, cell))
        }, glyph));
        tr.appendChild(td);
      });
      tr.appendChild(h('td', { class: 'prog-col' }, [
        h('div', { class: 'bm-prog', text: p.done + '/' + p.expected }),
        progressNode(p.rate, p.rate >= 90 ? 'ok' : p.rate >= 60 ? '' : 'danger')
      ]));
      tbody.appendChild(tr);
    });
    const table = h('table', { class: 'matrix tbl' }, [thead, tbody]);
    boardBox.appendChild(h('div', { class: 'tbl-wrap' }, table));
    boardBox.appendChild(h('div', { class: 'row mt10 board-legend' }, [
      h('span', { class: 'bm-legend', text: '图例' }),
      ...['done', 'late', 'due', 'overdue', 'normal'].map(k => h('span', { class: 'row', style: { gap: '4px' } }, [
        h('span', { class: 'cell legend-sw ' + k }),
        h('span', { class: 'fhint', style: { margin: '0' }, text: STATUS_META[k].label })
      ])),
      h('span', { class: 'bm-legend bm-legend-tail', text: '点击单元格查看门店反馈' })
    ]));
  }


  /* 手机端督办看板（2026-11-06 重设计）：
     ① 汇总条：逾期门店 / 临期 / 完成率
     ② 任务行：一行看清 完成几/共几、逾期几家；点开直接在行内铺门店状态格 */
  function paintCards(list) {
    const box = h('div', { class: 'bd' });

    /* ---- 汇总条 ---- */
    const sum = list.reduce((a, t) => {
      const p = taskProgress(t, boardNow(), boardAsOf());
      a.overdue += p.overdue; a.due += p.dueSoon; a.done += p.done; a.exp += p.expected;
      return a;
    }, { overdue: 0, due: 0, done: 0, exp: 0 });
    const rate = sum.exp ? (sum.done / sum.exp * 100) : 0;
    box.appendChild(h('div', { class: 'bd-sum' }, [
      h('div', { class: 'bd-sum-i' + (sum.overdue ? ' od' : '') }, [
        h('span', { class: 'bd-sum-v', text: String(sum.overdue) }),
        h('span', { class: 'bd-sum-l', text: '逾期门店' })
      ]),
      h('div', { class: 'bd-sum-i' + (sum.due ? ' due' : '') }, [
        h('span', { class: 'bd-sum-v', text: String(sum.due) }),
        h('span', { class: 'bd-sum-l', text: '即将到期' })
      ]),
      h('div', { class: 'bd-sum-i' }, [
        h('span', { class: 'bd-sum-v', text: rate.toFixed(0) + '%' }),
        h('span', { class: 'bd-sum-l', text: '总体完成' })
      ])
    ]));

    /* ---- 任务行 ---- */
    const rows = h('div', { class: 'bd-rows' });
    list.forEach(t => {
      const p = taskProgress(t, boardNow(), boardAsOf());
      const pct = Math.round(p.rate);
      const row = h('div', { class: 'bd-row' + (p.overdue ? ' od' : '') });
      const head = h('button', { class: 'bd-head', type: 'button' }, [
        h('div', { class: 'bd-left' }, [
          h('div', { class: 'bd-title', text: t.title }),
          h('div', { class: 'bd-meta', text: cycleDesc(t) + ' · ' + t.dept }),
          h('div', { class: 'bd-bar' }, progressNode(p.rate, pct >= 90 ? 'ok' : pct >= 60 ? '' : 'danger')),
          h('div', { class: 'bd-tags' }, [
            p.overdue ? h('span', { class: 'bd-tag od', text: '逾期 ' + p.overdue }) : null,
            p.dueSoon ? h('span', { class: 'bd-tag due', text: '临期 ' + p.dueSoon }) : null,
            h('span', { class: 'bd-tag ok', text: '完成 ' + p.done + '/' + p.expected })
          ])
        ]),
        h('div', { class: 'bd-right' }, [
          h('span', { class: 'bd-pct', text: pct + '%' }),
          h('span', { class: 'bd-car', html: iconSvg('chevron', 14) })
        ])
      ]);

      /* 行内展开：每店一个状态格 */
      const panel = h('div', { class: 'bd-panel' });
      let built = false;
      head.onclick = () => {
        const open = row.classList.contains('open');
        rows.querySelectorAll('.bd-row.open').forEach(r => {
          r.classList.remove('open');
          const pp = r.querySelector('.bd-panel'); if (pp) pp.style.display = 'none';
        });
        if (open) return;
        row.classList.add('open');
        if (!built) {
          const grid = h('div', { class: 'bd-grid' });
          const storeName = sid => {
            const s = allStores().find(x => x.id === sid);
            return s ? s.name : sid;
          };
          p.cells.forEach(cc => {
            const st = cc.status;
            const short = storeName(cc.storeId).replace(/^.*?(一|二|三)?店$/, m => m);
            grid.appendChild(h('button', {
              class: 'bd-cell', type: 'button',
              onclick: (e) => {
                e.stopPropagation();
                if (st === 'na') return;
                openCellDetail(t, cc.storeId, cc);
              }
            }, [
              h('span', { class: 'cell ' + st, style: { width: '20px', height: '20px', margin: '0 0 4px' } }),
              h('span', { class: 'bd-cell-n', text: short })
            ]));
          });
          panel.appendChild(grid);
          panel.appendChild(h('div', { class: 'bd-panel-foot' }, [
            h('button', { class: 'bd-more', onclick: (e) => { e.stopPropagation(); openBoardTaskDetail(t); } }, '看详细反馈 ›')
          ]));
          built = true;
        }
        panel.style.display = 'block';
      };

      row.appendChild(head);
      row.appendChild(panel);
      rows.appendChild(row);
    });
    box.appendChild(rows);
    boardBox.appendChild(box);
  }

  const problemChk = h('input', { type: 'checkbox' });
  problemChk.checked = !!_boardFilter.onlyProblem;
  problemChk.addEventListener('change', () => { _boardFilter.onlyProblem = problemChk.checked; paint(); });

  /* 桌面筛选条：状态=底板页签，部门/类型=矩形标签+更多折叠（与任务管理同一套） */
  function paintFilter() {
    if (M2()) { paintFilterMobile(); return; }
    clear(filterBox);
    filterBox.className = 'flt-bar';

    const segTabs = h('div', { class: 'tabs chip-tabs seg-track' });
    const curSt = _boardFilter.status.size === 1 ? Array.from(_boardFilter.status)[0] : '';
    [['', '全部'], ['active', '进行中'], ['stopped', '已停止']].forEach(([v2, t2]) => {
      segTabs.appendChild(h('div', {
        class: 'tab' + (curSt === v2 ? ' active' : ''),
        onclick: () => { _boardFilter.status.clear(); if (v2) _boardFilter.status.add(v2); paintFilter(); paint(); }
      }, h('span', { text: t2 })));
    });
    /* 日期：看哪一天的矩阵（默认今天，可回溯 90 天，不允许未来） */
    const dr = boardDateRange();
    const dateInp = inputNode({ type: 'date', value: _boardDate, min: dr.min, max: dr.max });
    dateInp.setAttribute('data-dp-quick', 'none');   /* 看板只看过去，快捷项无意义 */
    dateInp.classList.add('bd-date-inp');
    dateInp.addEventListener('change', () => {
      boardSetDate(dateInp.value);
      paintFilter(); paint();
    });
    filterBox.appendChild(h('div', { class: 'flt-group bd-date' }, [
      h('span', { class: 'flt-gl', text: '日期' }), dateInp
    ]));
    filterBox.appendChild(h('span', { class: 'flt-sep' }));

    filterBox.appendChild(h('div', { class: 'flt-group flt-seg' }, [
      h('span', { class: 'flt-gl', text: '状态' }), segTabs
    ]));

    const deptCnt = {};
    state.tasks.forEach(t => { if (!t.redacted && t.dept) deptCnt[t.dept] = (deptCnt[t.dept] || 0) + 1; });
    filterBox.appendChild(h('div', { class: 'flt-group' }, [
      h('span', { class: 'flt-gl', text: '部门' }),
      chipFilterWithMore({
        label: '部门', max: 4,
        options: () => state.departments.map(d => ({ v: d, t: d, n: deptCnt[d] || 0 })),
        selected: _boardFilter.dept,
        onChange: () => paint()
      }).el
    ]));

    /* 类型：下拉单选（2026-11-11 由一排标签改成下拉框） */
    const cycCnt = {};
    state.tasks.forEach(t => { if (!t.redacted && t.cycle) cycCnt[t.cycle] = (cycCnt[t.cycle] || 0) + 1; });
    const cycVal = _boardFilter.cycle.size === 1 ? Array.from(_boardFilter.cycle)[0] : '';
    const cycOpts = ['daily', 'weekly', 'monthly', 'once']
      .map(k => ({ v: k, t: CYCLE_LABEL[k], n: cycCnt[k] || 0 }));
    const cycBtn = h('button', {
      class: 'bd-sel' + (cycVal ? ' on' : ''), type: 'button',
      onclick: (e) => {
        e.stopPropagation();
        openMultiPop({
          label: '类型', single: true,
          options: cycOpts, selected: _boardFilter.cycle,
          onChange: () => { paintFilter(); paint(); }
        }, cycBtn);
      }
    }, [
      h('span', { class: 'bd-sel-t', text: cycVal ? CYCLE_LABEL[cycVal] : '全部类型' }),
      h('span', { class: 'bd-sel-car', html: iconSvg('chevron', 12) })
    ]);
    filterBox.appendChild(h('div', { class: 'flt-group' }, [
      h('span', { class: 'flt-gl', text: '类型' }), cycBtn
    ]));

    filterBox.appendChild(h('button', {
      class: 'cf-chip' + (_boardFilter.onlyProblem ? ' on' : ''),
      type: 'button',
      onclick: () => {
        _boardFilter.onlyProblem = !_boardFilter.onlyProblem;
        problemChk.checked = _boardFilter.onlyProblem;
        paintFilter(); paint();
      }
    }, [
      h('span', { text: '只看有逾期' }),
      _boardFilter.onlyProblem ? h('span', { class: 'cf-x', html: iconSvg('check', 10) }) : null
    ]));
  }

  /* 手机端筛选：三个按钮，点了弹出选择面板，选完就收起 */
  function paintFilterMobile() {
    clear(filterBox);
    const dr2 = boardDateRange();
    const dateInp2 = inputNode({ type: 'date', value: _boardDate, min: dr2.min, max: dr2.max });
    dateInp2.setAttribute('data-dp-quick', 'none');
    dateInp2.classList.add('bd-date-inp');
    dateInp2.addEventListener('change', () => { boardSetDate(dateInp2.value); paintFilterMobile(); paint(); });
    const dateRow = h('div', { class: 'm2-fpills bd-date-m' });
    dateRow.appendChild(dateInp2);
    const pills = [
      ['部门', _boardFilter.dept, state.departments.map(d => ({ v: d, t: d }))],
      ['类型', _boardFilter.cycle, [
        { v: 'daily', t: '每日必做' }, { v: 'weekly', t: '每周必做' },
        { v: 'monthly', t: '每月必做' }, { v: 'once', t: '专项任务' }
      ], true],
      ['状态', _boardFilter.status, [{ v: 'active', t: '进行中' }, { v: 'stopped', t: '已停止' }]]
    ];
    const row = h('div', { class: 'm2-fpills' });
    pills.forEach(([label, set, opts, single]) => row.appendChild(h('button', {
      class: 'm2-fpill' + (set.size ? ' on' : ''),
      onclick: () => openM2FilterSheet(label, opts, set, !!single)
    }, [label, set.size ? h('span', { class: 'n' }, String(set.size)) : null, h('span', { class: 'car' }, '▾')])));
    row.appendChild(h('button', {
      class: 'm2-fpill' + (_boardFilter.onlyProblem ? ' on' : ''),
      onclick: () => { _boardFilter.onlyProblem = !_boardFilter.onlyProblem; problemChk.checked = _boardFilter.onlyProblem; paintFilterMobile(); paint(); }
    }, ['只看逾期']));
    filterBox.appendChild(dateRow);
    filterBox.appendChild(row);
  }

  /* 弹出式多选面板 */
  function openM2FilterSheet(label, opts, set, single) {
    const body = h('div', { class: 'm2-sheet' });
    const paintSheet = () => {
      clear(body);
      opts.forEach(o => {
        const on = set.has(o.v);
        body.appendChild(h('button', {
          class: 'm2-opt' + (on ? ' on' : ''),
          onclick: () => {
            if (single) {           /* 单选：点一个就替换，再点同一个取消，选完收起 */
              const was = set.has(o.v);
              set.clear();
              if (!was) set.add(o.v);
              paintFilterMobile(); paint();
              if (typeof closeTopModal === 'function') closeTopModal();
              return;
            }
            on ? set.delete(o.v) : set.add(o.v);
            paintSheet(); paintFilterMobile(); paint();
          }
        }, [h('span', { class: 't', text: o.t }), h('span', { class: 'ck', text: on ? '✓' : '' })]));
      });
    };
    paintSheet();
    openModal({
      title: label,
      sub: '可多选，点一下即生效',
      body: body,
      footer: [
        h('button', { class: 'btn', onclick: () => { set.clear(); paintSheet(); paintFilterMobile(); paint(); } }, '清空'),
        h('button', { class: 'btn btn-primary', onclick: () => closeTopModal() }, '完成')
      ]
    });
  }
  paintFilter();
  setPageActions([
    M2() ? null : h('button', { class: 'btn btn-sm', onclick: exportBoard }, '导出督办表 CSV')
  ]);

  paint();
  wrap.appendChild(filterBox); wrap.appendChild(boardBox);
  window.__pageRefresh = paint;
  return wrap;
}


/* 手机端督办：某任务的全部门店状态 */
function openBoardTaskDetail(t) {
  const p = taskProgress(t, boardNow(), boardAsOf());
  const stores = allStores();
  const body = h('div', { class: 'store-list' }, stores.map(s => {
    const cell = p.cells.find(c => c.storeId === s.id);
    const st = cell ? cell.status : 'na';
    const M = STATUS_META[st] || STATUS_META.na;
    return h('div', {
      class: 'si',
      onclick: () => { if (cell) { closeTopModal(); openCellDetail(t, s.id, cell); } }
    }, [
      h('div', { class: 'nm', text: s.name }),
      h('span', { class: 'si-pill ' + (st === 'na' ? 'na' : st), text: M.label }),
      cell ? h('span', { class: 'si-go', text: '›' }) : null
    ]);
  }));
  openModal({
    title: t.title,
    sub: cycleDesc(t) + ' · ' + t.dept + ' · 本期 ' + (p.done || 0) + '/' + (p.expected || 0) + ' 家完成',
    body: body,
    footer: [h('button', { class: 'btn', onclick: () => closeTopModal() }, '关闭')]
  });
}

function openTaskBoardFor(t) {
  _boardFilter.dept = new Set([t.dept]);
  _boardFilter.cycle = new Set([t.cycle]);
  _boardFilter.status = new Set();
  _boardFilter.onlyProblem = false;
  go('hq-board');
}

function openCellDetail(t, storeId, cell) {
  const s = getStore(storeId);
  const M = STATUS_META[cell ? cell.status : 'na'];
  const rec = cell ? cell.rec : null;
  const due = cell ? cell.due : occDue(t, periodDate(t, new Date()));
  const body = h('div', {}, [
    h('dl', { class: 'dl' }, [
      h('dt', {}, '门店'), h('dd', {}, s.name + '（店长 ' + s.mgr + '）'),
      h('dt', {}, '任务'), h('dd', {}, t.title),
      h('dt', {}, '任务类型'), h('dd', {}, tagNode(CYCLE_LABEL[t.cycle], CYCLE_TAG[t.cycle])),
      h('dt', {}, '本期截止'), h('dd', {}, ymdhm(due)),
      h('dt', {}, '当前状态'), h('dd', {}, (function () {
        const v = rec ? openVerdict(rec) : null;
        if (!v) return tagNode(M.label, M.tag);
        return h('span', { class: 'row', style: { gap: '6px' } }, [
          v.needRedo ? tagNode('待重做', 'tag-red') : tagNode('未完成', 'tag-gray')
        ]);
      })()),
      h('dt', {}, '发布部门'), h('dd', {}, t.dept + ' · ' + t.creatorName)
    ]),
    rec ? h('div', { class: 'mt14' }, [
      h('div', { class: 'fhint', style: { margin: '0 0 6px' }, text: '门店提交内容（' + (rec.by || '') + ' · ' + ymdhm(rec.doneAt) + ' · ' + timelinessLabel(rec, due) + '）' }),
      h('div', { class: 'done-box' }, [h('div', { class: 'db-c', text: rec.text || '（未填写说明）' }), mediaNode(rec.images, rec.videos), linksNode(rec.links)]),
      excuseSummaryNode(rec) || null
    ]) : h('div', { class: 'mt14' }, [
      h('div', { class: 'empty', style: { padding: '26px' } }, [
        h('span', { class: 'eico' }, cell && cell.status === 'overdue' ? '⏰' : '🕓'),
        h('div', { text: cell && cell.status === 'overdue' ? '门店已超过截止时间，尚未提交任何内容' : '门店尚未提交，任务仍在进行中' })
      ])
    ])
  ]);
  openModal({ title: '门店执行明细', sub: s.name + ' · ' + t.title, body: body, footer: [h('button', { class: 'btn', onclick: () => closeTopModal() }, '关闭')] });
}

function exportBoard() {
  const rows = [['任务', '类型', '截止规则', '发布部门', '发布人', '门店', '本期截止', '状态', '提交时间', '提交人', '完成说明', '时效/延期审批']];
  tasksFilteredForExport().forEach(t => {
    const p = taskProgress(t, boardNow(), boardAsOf());
    p.cells.forEach(c => {
      const s = getStore(c.storeId);
      const M = STATUS_META[c.status] || STATUS_META.na;
      rows.push([t.title, CYCLE_LABEL[t.cycle], cycleDesc(t), t.dept, t.creatorName, s ? s.name : '',
        c.due ? ymdhm(c.due) : '', M.label, c.rec ? ymdhm(c.rec.doneAt) : '', c.rec ? c.rec.by : '', c.rec ? c.rec.text : '',
        c.rec ? timelinessLabel(c.rec, c.due) : '']);
    });
  });
  downloadText('任务督办明细_' + _boardDate + '.csv', toCsv(rows));
  toast('已导出 CSV', 'ok');
}
function tasksFilteredForExport() {
  return state.tasks.filter(t => {
    if (t.redacted) return false;
    if (_boardFilter.dept.size && !_boardFilter.dept.has(t.dept)) return false;
    if (_boardFilter.cycle.size && !_boardFilter.cycle.has(t.cycle)) return false;
    if (_boardFilter.status.size && !_boardFilter.status.has(t.status)) return false;
    if (_boardFilter.onlyProblem && !taskProgress(t, boardNow(), boardAsOf()).overdue) return false;
    return true;
  });
}

/* =========================================================
   数据统计
   ========================================================= */
/* 2026-12-24：回到前台会自动 refreshFromServer 并重新 go 当前页；把用户主动选的
   统计区间/页签按账号存进 sessionStorage，刷新后不再打回默认「本月」。不保存默认值。 */
let _hqStatsRange = null;
let _hqStatsTab = 'store';
let _hqStatsUid = null;
function _hqStatsStore(key) {
  const uid = (typeof me !== 'undefined' && me && me.id) ? me.id : '';
  return 'cwsj_hq_stats_v1:' + uid + ':' + key;
}
function _loadHqStatsRange() {
  const uid = (typeof me !== 'undefined' && me && me.id) ? me.id : '';
  if (_hqStatsUid !== uid) { _hqStatsUid = uid; _hqStatsRange = null; _hqStatsTab = 'store'; }
  if (!_hqStatsRange) {
    try {
      const raw = sessionStorage.getItem(_hqStatsStore('range'));
      const r = raw ? JSON.parse(raw) : null;
      const f = r && r.from ? new Date(r.from + 'T00:00:00') : null;
      const t = r && r.to ? new Date(r.to + 'T00:00:00') : null;
      if (f && t && !isNaN(f.getTime()) && !isNaN(t.getTime()) && f <= t) {
        _hqStatsRange = { from: startOfDay(f), to: startOfDay(t) };
      }
    } catch (_) {}
  }
  try {
    const tb = sessionStorage.getItem(_hqStatsStore('tab'));
    if (tb === 'store' || tb === 'demand' || tb === 'publish') _hqStatsTab = tb;
  } catch (_) {}
}
function _saveHqStatsRange(r) {
  try { sessionStorage.setItem(_hqStatsStore('range'), JSON.stringify({ from: ymd(r.from), to: ymd(r.to) })); } catch (_) {}
}
function _saveHqStatsTab(t) {
  try { sessionStorage.setItem(_hqStatsStore('tab'), t); } catch (_) {}
}
function pageHqStats() {
  _loadHqStatsRange();
  const wrap = h('div');
  /* 统计区间：默认「本月」（1 号 ~ 今天）；已选过的沿用会话内选择 */
  const _now0 = new Date();
  let range = _hqStatsRange || {
    from: new Date(_now0.getFullYear(), _now0.getMonth(), 1),
    to: new Date(_now0.getFullYear(), _now0.getMonth(), _now0.getDate())
  };
  const rangeDays = () => Math.round((range.to - range.from) / 86400000) + 1;
  const rangeEnd = () => new Date(range.to.getFullYear(), range.to.getMonth(), range.to.getDate(), 23, 59, 59);
  const rangeText = () => range.from.getFullYear() + '-' + String(range.from.getMonth() + 1).padStart(2, '0') + '-' + String(range.from.getDate()).padStart(2, '0')
    + ' ~ ' + range.to.getFullYear() + '-' + String(range.to.getMonth() + 1).padStart(2, '0') + '-' + String(range.to.getDate()).padStart(2, '0');
  const rangeLabel = () => rangeText() + ' · ' + rangeDays() + ' 天';
  let tab = _hqStatsTab;
  const tabsBar = h('div', { class: 'tabs chip-tabs m2-keep' });
  const body = h('div');

  function paint() {
    clear(tabsBar);
    [['store', '门店任务考核'], ['demand', '需求处理考核'], ['publish', '部门任务发布']].forEach(([k, l]) => {
      tabsBar.appendChild(h('div', { class: 'tab' + (tab === k ? ' active' : ''), onclick: () => { tab = k; _hqStatsTab = k; _saveHqStatsTab(k); paint(); } }, l));
    });
    clear(body);
    if (tab === 'store') paintStore();
    else if (tab === 'demand') paintDemand();
    else paintPublish();
  }

  function paintStore() {
    const ov = companyOverview(rangeDays(), rangeEnd());
    /* 只列本期有任务实例的门店：应完成 = 0 的直接不出现 */
    const rank = ov.rows.filter(r => r.expected > 0).sort((a, b) => b.rate - a.rate);
    const acfg = getAssessCfg();
    const scores = {};
    rank.forEach(r => { scores[r.storeId] = storeAssessScore(r, acfg); });
    /* 主指标独占一块，其余四个收成紧凑小格（不再五张等权卡） */
    body.appendChild(h('div', { class: 'stats-split' }, [
      statLead(ov.total.rate.toFixed(1) + '%', '全区完成率',
        ov.total.done + '/' + ov.total.expected + ' 完成 · ' + ov.total.ontime + ' 按时'
          + (ov.total.excused ? '（含延期获批 ' + ov.total.excused + '）' : '')),
      h('div', { class: 'stats-mini' }, [
        statNode(String(ov.total.expected), '应完成任务实例'),
        statNode(String(ov.total.done), '已完成'),
        statNode(String(ov.total.missed), '逾期未提交'),
        statNode(ov.total.ontimeRate.toFixed(1) + '%', '按时完成率')
      ])
    ]));
    /* 考核规则：拆成可扫的标签，不再是一句 60 字长文 */
    body.appendChild(h('div', { class: 'st-rule' }, [
      h('span', { class: 'st-rule-k', text: '考核口径' }),
      h('span', { class: 'st-rule-i', text: '比例折算' }),
      h('span', { class: 'st-rule-i', text: '完成率 ' + acfg.completionWeight + ' / 按时率 ' + acfg.ontimeWeight }),
      h('span', { class: 'st-rule-i', text: '周期权重 ' + [acfg.cycleWeights.daily, acfg.cycleWeights.weekly, acfg.cycleWeights.monthly, acfg.cycleWeights.once].join('/') }),
      h('span', { class: 'st-rule-i', text: '未交 -' + [acfg.cycleMissDeduct.daily, acfg.cycleMissDeduct.weekly, acfg.cycleMissDeduct.monthly, acfg.cycleMissDeduct.once].join('/') }),
      h('span', { class: 'st-rule-i', text: '逾期提交 -' + acfg.lateSubmitDeduct }),
      h('span', { class: 'st-rule-i', text: '延期获批＝视同按时' }),
      h('span', { class: 'st-rule-i', text: '警告 -' + (acfg.warnDeduct || 0) }),
      h('span', { class: 'st-rule-i', text: '合格线 ' + acfg.passLine })
    ]));
    body.appendChild(h('div', { class: 'card mt14' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [h('h3', {}, '各门店完成率排名'), h('div', { class: 'cd', text: rangeText() + ' · ' + rangeDays() + ' 天 · 用于门店考核' })])]),
      h('div', { class: 'card-body' }, !rank.length ? h('div', { class: 'st-empty' }, [
        h('span', { class: 'st-empty-ic', html: iconSvg('chart', 16) }),
        h('span', { class: 'st-empty-t', text: '本期还没有门店完成记录' }),
        h('span', { class: 'st-empty-s', text: '有提交后这里会按完成率排序' })
      ]) : barChart(rank.map(r => ({
        name: r.store.name,
        value: r.rate,
        text: r.rate.toFixed(1) + '%　(' + r.done + '/' + r.expected + ')',
        /* 三档：达标绿 / 正常蓝 / 偏低琥珀 */
        color: r.rate >= 90 ? 'var(--ok)' : r.rate >= 60 ? 'var(--brand)' : 'var(--warn)'
      })), { max: 100 }))
    ]));
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }, class: 'mt14' });
    grid.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [
        h('h3', {}, '全区任务结果构成'),
        h('div', { class: 'cd', text: '应完成 ' + ov.total.expected + ' 个任务实例 · 悬停查看占比' })
      ])]),
      h('div', { class: 'card-body' }, donutHover([
        { k: '按时完成', v: ov.total.ontime, c: 'ok' },
        { k: '逾期完成', v: ov.total.late, c: 'warn' },
        { k: '逾期未提交', v: ov.total.missed, c: 'bad' }
      ], { centerLabel: '实例数' }))
    ]));
    /* 各周期（按全公司聚合） */
    const cycleAgg = { daily: { e: 0, d: 0, o: 0 }, weekly: { e: 0, d: 0, o: 0 }, monthly: { e: 0, d: 0, o: 0 }, once: { e: 0, d: 0, o: 0 } };
    ov.rows.forEach(r => {
      ['daily', 'weekly', 'monthly', 'once'].forEach(k => {
        cycleAgg[k].e += r.byCycle[k].expected; cycleAgg[k].d += r.byCycle[k].done; cycleAgg[k].o += r.byCycle[k].ontime;
      });
    });
    grid.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [h('h3', {}, '各周期完成率'), h('div', { class: 'cd', text: '每日 / 每周 / 每月必做 / 专项任务' })])]),
      h('div', { class: 'card-body' }, ['daily', 'weekly', 'monthly', 'once'].map(k => {
        const a = cycleAgg[k], r2 = pct(a.d, a.e);
        return h('div', { class: 'st-cyc' }, [
          h('span', { class: 'st-cyc-k', text: CYCLE_LABEL[k] }),
          h('span', { class: 'st-cyc-bar' }, h('span', {
            class: 'st-cyc-fill' + (r2 ? '' : ' zero'), style: { width: r2 + '%' }
          })),
          h('span', { class: 'st-cyc-v', text: a.d + '/' + a.e }),
          h('span', { class: 'st-cyc-p', text: r2.toFixed(1) + '%' })
        ]);
      }))
    ]));
    body.appendChild(grid);

    const tbl = h('table', { class: 'tbl' }, [
      h('thead', {}, h('tr', {}, [
        h('th', { class: 'st-th-rank' }, '排名'), h('th', {}, '门店'), h('th', { class: 'num' }, '应完成'),
        h('th', { class: 'num' }, '已完成'), h('th', { class: 'num' }, '完成率'), h('th', { class: 'num' }, '按时'),
        h('th', { class: 'num' }, '逾期完成'), h('th', { class: 'num' }, '逾期未交'), h('th', { class: 'num' }, '警告'),
        h('th', { class: 'num' }, '考核得分'), h('th', {}, '考核建议')
      ])),
      h('tbody', {}, rank.map((r, i) => {
        const sc = scores[r.storeId];
        return h('tr', {}, [
          h('td', { class: 'st-rank' }, String(i + 1)),
          h('td', {}, [
            h('div', { class: 'st-store', text: r.store.name }),
            h('div', { class: 'st-city', text: r.city || '' })
          ]),
          h('td', { class: 'num' }, String(r.expected)),
          h('td', { class: 'num' }, String(r.done)),
          h('td', { class: 'num' }, r.rate.toFixed(1) + '%'),
          h('td', { class: 'num' }, String(r.ontime)),
          h('td', { class: 'num' }, String(r.late)),
          h('td', { class: 'num' + (r.missed ? ' bad' : '') }, String(r.missed)),
          h('td', { class: 'num' + (r.warnN ? ' bad' : '') }, String(r.warnN || 0)),
          h('td', { class: 'num' }, h('a', {
            href: 'javascript:void(0)', style: { fontWeight: '600', color: sc.pass ? 'var(--ok-tx)' : 'var(--danger-tx)' },
            onclick: () => openScoreDetail(r.store.name, sc, acfg)
          }, sc.total.toFixed(1))),
          h('td', {}, h('span', { class: 'st-grade ' + (sc.pass ? 'pass' : 'fail'), text: sc.pass ? '合格' : '不合格' }))
        ]);
      }))
    ]);
    body.appendChild(h('div', { class: 'sub-group' }, [h('h4', {}, '门店考核明细'), h('div', { class: 'tbl-wrap' }, tbl)]));
  }

  /** 考核得分明细弹窗 */
  function openScoreDetail(name, sc, cfg) {
    const labels = { daily: '每日', weekly: '每周', monthly: '每月', once: '专项' };
    const rows = ['daily', 'weekly', 'monthly', 'once'].map(function (k) {
      const b = sc.cycles && sc.cycles[k];
      if (!b) return null;
      return h('tr', {}, [
        h('td', {}, labels[k]),
        h('td', { class: 'num' }, String(b.expected)),
        h('td', { class: 'num' }, b.rate.toFixed(1) + '%'),
        h('td', { class: 'num' }, b.ontimeRate.toFixed(1) + '%'),
        h('td', { class: 'num' }, b.raw.toFixed(1)),
        h('td', { class: 'num' }, b.late + '×' + b.lateDeduct),
        h('td', { class: 'num' }, b.missed + '×' + b.missDeduct),
        h('td', { class: 'num' }, b.score.toFixed(1)),
        h('td', { class: 'num' }, String(b.weight))
      ]);
    }).filter(Boolean);
    rows.push(
      h('tr', {}, [h('td', { colspan: '8', style: { fontWeight: '700' } }, '加权得分'), h('td', { class: 'num', style: { fontWeight: '700' } }, sc.weighted.toFixed(1))]),
      h('tr', {}, [h('td', { colspan: '8' }, '警告 ' + sc.warnN + ' 次 × ' + sc.warnDeduct), h('td', { class: 'num' }, sc.warningDeduct ? '-' + sc.warningDeduct.toFixed(1) : '0.0')]),
      h('tr', {}, [h('td', { colspan: '8', style: { fontWeight: '700' } }, '总分'), h('td', { class: 'num', style: { fontWeight: '700' } }, sc.total.toFixed(1) + ' 分')])
    );
    openModal({
      title: '考核得分明细', sub: name + ' · 比例折算模式',
      wide: true,
      body: h('div', {}, [
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, [
          h('thead', {}, h('tr', {}, [
            h('th', {}, '周期'), h('th', { class: 'num' }, '应完成'), h('th', { class: 'num' }, '完成率'),
            h('th', { class: 'num' }, '按时率'), h('th', { class: 'num' }, '原始分'),
            h('th', { class: 'num' }, '逾期提交'), h('th', { class: 'num' }, '逾期未交'),
            h('th', { class: 'num' }, '周期得分'), h('th', { class: 'num' }, '权重')
          ])),
          h('tbody', {}, rows)
        ])),
        h('div', { class: 'fhint mt10', text: '总分 = 周期加权分 - 警告扣分；周期分 = 原始分 - 逾期提交/未交扣分。延期获批视同按时：计入按时率、不扣逾期分；待审批和驳回仍按逾期。合格线 ' + cfg.passLine + ' 分。' })
      ]),
      footer: [h('button', { class: 'btn', onclick: () => closeTopModal() }, '关闭')]
    });
  }

  function paintDemand() {
    const ds = demandStats(rangeDays(), rangeEnd(), range.to);
    body.appendChild(statRow(6, [
      statNode(String(ds.total), '本期门店提交需求'),
      statNode(ds.passRate.toFixed(1) + '%', '评估通过率', ds.passRate >= 70 ? 'ok' : 'warn'),
      statNode(String(ds.assigned + ds.approved), '待处理（含待派发）', 'warn'),
      statNode(String(ds.completed + ds.confirmed), '已处理完成', 'ok'),
      statNode(ds.avgHandleMs ? dur(ds.avgHandleMs) : '—', '平均处理时长', 'info'),
      statNode(String(ds.overdueHandled), '超期处理/待办', ds.overdueHandled ? 'danger' : 'ok')
    ]));
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }, class: 'mt14' });
    grid.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [h('h3', {}, '需求状态分布')])]),
      h('div', { class: 'card-body' }, donutChart([
        { label: '待评估', value: ds.pending, color: 'var(--info)' },
        { label: '待派发', value: ds.approved, color: 'var(--warn)' },
        { label: '处理中', value: ds.assigned, color: 'var(--brand)' },
        { label: '已完成/已确认', value: ds.completed + ds.confirmed, color: 'var(--ok)' },
        { label: '已驳回', value: ds.rejected, color: 'var(--danger)' }
      ], { centerLabel: '需求总数' }))
    ]));
    grid.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [h('h3', {}, '各部门需求处理量')])]),
      h('div', { class: 'card-body' }, ds.byDept.length ? barChart(ds.byDept.slice().sort((a, b) => b.assigned - a.assigned).map(x => ({
        name: x.dept, value: x.assigned,
        text: x.assigned + ' 件（完成 ' + x.done + '）',
        color: DEPT_COLOR[x.dept] || 'var(--brand)'
      }))) : emptyNode('本期没有派发记录', null, 'chart'))
    ]));
    body.appendChild(grid);

    const personRows = ds.byPerson.length ? ds.byPerson.map(x => {
      const rate = pct(x.onTime, x.assigned);
      const ps = personAssessScore(x, getAssessCfg(), ds.window);
      return h('tr', {}, [
        h('td', {}, x.name),
        h('td', {}, tagNode(x.dept, 'tag-line')),
        h('td', { class: 'num' }, String(x.assigned)),
        h('td', { class: 'num' }, String(x.done)),
        h('td', { class: 'num' }, String(x.onTime)),
        h('td', { class: 'num' }, String(x.overdue)),
        h('td', { class: 'num' }, x.msN ? dur(x.msSum / x.msN) : '—'),
        h('td', { class: 'num' }, h('span', {
          style: { fontWeight: '700', color: ps.pass ? 'var(--ok-tx)' : 'var(--danger-tx)' },
          title: '超期 ' + x.overdue + ' 次 × ' + getAssessCfg().demandOverdueDeduct + ' + 退回重做 ' + ps.reopenN + ' 次 × ' + getAssessCfg().demandFailDeduct
        }, ps.total.toFixed(1))),
        h('td', {}, tagNode(rate >= 90 && x.assigned >= 2 ? '优秀' : x.overdue ? '需改进' : '正常', rate >= 90 && x.assigned >= 2 ? 'tag-green' : x.overdue ? 'tag-red' : 'tag-gray'))
      ]);
    }) : [h('tr', {}, h('td', { colspan: '9', style: { textAlign: 'center', color: 'var(--text-3)', padding: '22px' } }, '本期暂无'))];

    const pt = h('table', { class: 'tbl' }, [
      h('thead', {}, h('tr', {}, [
        h('th', {}, '责任人'), h('th', {}, '部门'), h('th', { class: 'num' }, '被派发'), h('th', { class: 'num' }, '已完成'),
        h('th', { class: 'num' }, '按期完成'), h('th', { class: 'num' }, '超期/逾期'), h('th', { class: 'num' }, '平均处理时长'),
        h('th', { class: 'num' }, '考核得分'), h('th', {}, '考核提示')
      ])),
      h('tbody', {}, personRows)
    ]);
    body.appendChild(h('div', { class: 'sub-group' }, [
      h('h4', {}, '管理公司需求处理考核明细'),
      h('div', { class: 'tbl-wrap' }, pt),
      h('div', { class: 'fhint mt10', text: '平均处理时长 = 责任人接到派发 → 提交处理结果 的平均耗时；「按期完成」以派发时设定的期望完成时间为准；考核得分 = 100 − 超期次数 × ' + getAssessCfg().demandOverdueDeduct + ' − 被退回重做次数 × ' + getAssessCfg().demandFailDeduct + '（规则在「考核设置」中配置）。' })
    ]));
  }

  function paintPublish() {
    const tp = taskPublishStats(rangeDays(), rangeEnd(), range.to);
    const list = tp.byDept.slice().sort((a, b) => b.tasks - a.tasks);
    const totalTasks = list.reduce((a, b) => a + b.tasks, 0);
    const totalCovers = list.reduce((a, b) => a + b.covers, 0);
    body.appendChild(statRow(4, [
      statNode(String(totalTasks), '本期新发布任务数'),
      statNode(String(totalCovers), '覆盖门店任务次数'),
      statNode(String(list.reduce((a, b) => a + b.overdue, 0)), '当前逾期门店数', 'danger'),
      statNode(String(list.reduce((a, b) => a + b.open, 0)), '当前未完成门店数', 'warn')
    ]));
    body.appendChild(h('div', { class: 'card mt14' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [h('h3', {}, '各部门任务发布量')])]),
      h('div', { class: 'card-body' }, list.length ? barChart(list.map(x => ({
        name: x.dept, value: x.tasks, text: x.tasks + ' 个任务 / 覆盖 ' + x.covers + ' 店次', color: DEPT_COLOR[x.dept] || 'var(--brand)'
      }))) : emptyNode('本期没有新发布任务', '📝'))
    ]));
    const tbl = h('table', { class: 'tbl' }, [
      h('thead', {}, h('tr', {}, [
        h('th', {}, '发布部门'), h('th', { class: 'num' }, '任务数'), h('th', { class: 'num' }, '覆盖门店次数'),
        h('th', { class: 'num' }, '本期应完成'), h('th', { class: 'num' }, '已完成'), h('th', { class: 'num' }, '完成率'),
        h('th', { class: 'num' }, '逾期门店数'), h('th', { class: 'num' }, '临期门店数')
      ])),
      h('tbody', {}, list.map(x => h('tr', {}, [
        h('td', {}, tagNode(x.dept, 'tag-line')),
        h('td', { class: 'num' }, String(x.tasks)),
        h('td', { class: 'num' }, String(x.covers)),
        h('td', { class: 'num' }, String(x.expected)),
        h('td', { class: 'num' }, String(x.done)),
        h('td', { class: 'num' }, pct(x.done, x.expected).toFixed(1) + '%'),
        h('td', { class: 'num' }, String(x.overdue)),
        h('td', { class: 'num' }, String(x.dueSoon))
      ])))
    ]);
    body.appendChild(h('div', { class: 'sub-group' }, [h('h4', {}, '部门发布明细'), h('div', { class: 'tbl-wrap' }, tbl)]));
  }


  const rangeBtn = h('button', {
    class: 'btn btn-sm dr-trigger', type: 'button', title: '选择统计区间',
    onclick: () => openDateRange({
      from: range.from, to: range.to,
      onPick: r => { range = r; _hqStatsRange = r; _saveHqStatsRange(r); rangeBtn.lastChild.textContent = rangeLabel(); paint(); }
    })
  }, [
    h('span', { html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 11h18"/></svg>' }),
    h('span', { text: rangeLabel() })
  ]);
  const toolBar = h('div', { class: 'row', style: { marginBottom: '12px', flexWrap: 'wrap', gap: '10px', alignItems: 'center' } }, [
    rangeBtn,
    h('span', { style: { flex: '1' } }),
    h('button', { class: 'btn btn-sm btn-primary', onclick: () => openAssessSettingsModal(paint) }, '考核设置'),
    h('button', { class: 'btn btn-sm', onclick: () => { exportDemands(range); } }, '导出需求台账')
  ]);
  paint();
  wrap.appendChild(toolBar); wrap.appendChild(tabsBar); wrap.appendChild(body);
  window.__pageRefresh = paint;
  return wrap;
}

/* =========================================================
   考核设置
   ========================================================= */
function openAssessSettingsModal(onDone) {
  const c = getAssessCfg();
  let saveBtn = null;
  const fmt = function (v) {
    const n = Number(v);
    return isNaN(n) ? '0' : String(Math.round(n * 10) / 10);
  };
  const num = function (v, min, max, step, label) {
    return inputNode({
      type: 'number', value: v, min: min, max: max, step: step || 1,
      class: 'input assess-input', inputmode: 'decimal', 'aria-label': label
    });
  };
  const ref = {
    completionWeight: num(c.completionWeight, 0, 100, 1, '完成率占比'),
    ontimeWeight: num(c.ontimeWeight, 0, 100, 1, '按时率占比'),
    lateSubmitDeduct: num(c.lateSubmitDeduct, 0, 100, 0.5, '逾期提交每次扣分'),
    warnDeduct: num(c.warnDeduct, 0, 100, 0.5, '警告每次扣分'),
    passLine: num(c.passLine, 0, 100, 5, '合格线'),
    demandOverdueDeduct: num(c.demandOverdueDeduct, 0, 100, 0.5, '处理超期每次扣分'),
    demandFailDeduct: num(c.demandFailDeduct, 0, 100, 0.5, '被门店退回重做每次扣分'),
    cycleWeights: {},
    cycleMiss: {}
  };
  const CYCLE_META = [
    ['daily', CYCLE_LABEL.daily, '每天一次'],
    ['weekly', CYCLE_LABEL.weekly, '每周一次'],
    ['monthly', CYCLE_LABEL.monthly, '每月一次'],
    ['once', CYCLE_LABEL.once, '一次性交付']
  ];
  CYCLE_META.forEach(function (m) {
    ref.cycleWeights[m[0]] = num(c.cycleWeights[m[0]], 0, 100, 1, m[1] + '权重');
    ref.cycleMiss[m[0]] = num(c.cycleMissDeduct[m[0]], 0, 100, 0.5, m[1] + '逾期未交每次扣分');
  });
  const field = function (label, control, hint, required) {
    const id = control.id || uid('assess-field');
    control.id = id;
    return h('div', { class: 'assess-field' }, [
      h('label', { class: 'assess-field-label', for: id }, [
        label, required ? h('span', { class: 'req' }, '*') : null
      ]),
      control,
      hint ? h('div', { class: 'assess-field-hint', text: hint }) : null
    ]);
  };
  const allInputs = function () {
    return [
      ref.completionWeight, ref.ontimeWeight, ref.lateSubmitDeduct, ref.warnDeduct, ref.passLine,
      ref.demandOverdueDeduct, ref.demandFailDeduct
    ].concat(CYCLE_META.map(function (m) { return ref.cycleWeights[m[0]]; }))
      .concat(CYCLE_META.map(function (m) { return ref.cycleMiss[m[0]]; }));
  };

  const cycleGrid = h('div', { class: 'assess-cycle-grid' }, [
    h('div', { class: 'assess-cycle-head' }, [
      h('span', { text: '周期' }), h('span', { text: '权重' }), h('span', { text: '未交每次扣' })
    ])
  ].concat(CYCLE_META.map(function (m) {
    return h('div', { class: 'assess-cycle-row' }, [
      h('div', { class: 'assess-cycle-name' }, [
        h('span', { class: 'acn', text: m[1] }),
        h('span', { class: 'acd', text: m[2] })
      ]),
      ref.cycleWeights[m[0]],
      ref.cycleMiss[m[0]]
    ]);
  })));

  const bar = h('div', { class: 'assess-bar', 'aria-hidden': 'true' });
  const legend = h('div', { class: 'assess-legend' });
  const passLineNum = h('b', { text: fmt(c.passLine) });
  const summaryMode = h('span', { class: 'assess-side-mode', text: '比例折算' });
  const summaryLine = h('div', { class: 'assess-side-detail' });
  const splitStatus = h('span', { class: 'assess-status' });
  const weightStatus = h('span', { class: 'assess-status' });
  const footNote = h('span', { class: 'assess-foot-note', 'aria-live': 'polite' }, '保存后立即生效');
  const demandFormula = h('div', { class: 'fhint' });

  function paintSummary() {
    const cw = Number(ref.completionWeight.value) || 0;
    const ow = Number(ref.ontimeWeight.value) || 0;
    const weights = CYCLE_META.map(function (m) {
      return Math.max(0, Number(ref.cycleWeights[m[0]].value) || 0);
    });
    const totalW = weights.reduce(function (a, b) { return a + b; }, 0);
    clear(bar);
    clear(legend);
    weights.forEach(function (w, i) {
      const opacity = String(1 - i * 0.16);
      if (w > 0) {
        bar.appendChild(h('i', { style: { width: (totalW ? w / totalW * 100 : 0) + '%', opacity: opacity } }));
      }
      legend.appendChild(h('div', { class: 'assess-legend-row' }, [
        h('span', { class: 'assess-legend-dot', style: { opacity: opacity } }),
        h('span', { text: CYCLE_META[i][1] }),
        h('b', { text: fmt(w) })
      ]));
    });
    summaryLine.textContent = '周期内：完成率 ' + fmt(cw) + ' / 按时率 ' + fmt(ow);
    passLineNum.textContent = fmt(ref.passLine.value);
    demandFormula.textContent = '需求得分 = 100 - 超期次数 × ' + fmt(ref.demandOverdueDeduct.value)
      + ' - 被退回重做次数 × ' + fmt(ref.demandFailDeduct.value) + '。';
  }

  function validate() {
    const empty = allInputs().some(function (el) {
      return el.value === '' || isNaN(Number(el.value)) || Number(el.value) < 0;
    });
    const cw = Number(ref.completionWeight.value) || 0;
    const ow = Number(ref.ontimeWeight.value) || 0;
    const split = cw + ow;
    const totalW = CYCLE_META.reduce(function (a, m) {
      return a + (Number(ref.cycleWeights[m[0]].value) || 0);
    }, 0);
    const splitOk = Math.abs(split - 100) < 0.001;
    const weightOk = Math.abs(totalW - 100) < 0.001;
    const valid = !empty && splitOk && weightOk;
    if (saveBtn) saveBtn.disabled = !valid;
    splitStatus.textContent = splitOk ? '合计 ' + fmt(split) + ' / 100'
      : '合计 ' + fmt(split) + ' / 100，' + (split < 100 ? '还差 ' + fmt(100 - split) : '超出 ' + fmt(split - 100));
    splitStatus.className = 'assess-status ' + (splitOk ? 'ok' : 'bad');
    weightStatus.textContent = weightOk ? '合计 ' + fmt(totalW) + ' / 100'
      : '合计 ' + fmt(totalW) + ' / 100，' + (totalW < 100 ? '还差 ' + fmt(100 - totalW) : '超出 ' + fmt(totalW - 100));
    weightStatus.className = 'assess-status ' + (weightOk ? 'ok' : 'bad');
    footNote.textContent = empty ? '有字段未填或小于 0'
      : (!splitOk || !weightOk ? '请让两个占比合计 100，并让周期权重合计 100' : '保存后立即生效');
    return valid;
  }

  function save() {
    if (!validate()) return;
    const cw = Number(ref.completionWeight.value) || 0;
    const ow = Number(ref.ontimeWeight.value) || 0;
    saveAssessCfg({
      mode: 'ratio', base: 100, completionWeight: cw, ontimeWeight: ow,
      lateSubmitDeduct: Number(ref.lateSubmitDeduct.value) || 0,
      overdueMissDeduct: Number(ref.cycleMiss.monthly.value) || 0,
      warnDeduct: Number(ref.warnDeduct.value) || 0,
      cycleWeights: {
        daily: Number(ref.cycleWeights.daily.value) || 0,
        weekly: Number(ref.cycleWeights.weekly.value) || 0,
        monthly: Number(ref.cycleWeights.monthly.value) || 0,
        once: Number(ref.cycleWeights.once.value) || 0
      },
      cycleMissDeduct: {
        daily: Number(ref.cycleMiss.daily.value) || 0,
        weekly: Number(ref.cycleMiss.weekly.value) || 0,
        monthly: Number(ref.cycleMiss.monthly.value) || 0,
        once: Number(ref.cycleMiss.once.value) || 0
      },
      demandOverdueDeduct: Number(ref.demandOverdueDeduct.value) || 0,
      demandFailDeduct: Number(ref.demandFailDeduct.value) || 0,
      passLine: Number(ref.passLine.value) || 0
    });
    inst.close();
    toast('考核规则已保存', 'ok');
    onDone && onDone();
  }

  const aside = h('aside', { class: 'assess-side' }, [
    h('div', { class: 'assess-side-head' }, [
      h('span', { class: 'assess-kicker', text: '门店任务考核' }),
      h('h4', { text: '周期加权' })
    ]),
    h('div', { class: 'assess-scale' }, [h('b', { text: '100' }), h('span', { text: '分' })]),
    h('div', { class: 'assess-passline' }, ['合格线 ', passLineNum, ' 分']),
    bar,
    legend,
    h('div', { class: 'assess-side-line' }, [summaryMode, summaryLine]),
    h('p', { class: 'assess-side-note', text: '四个周期各自算分，再按权重合成；逾期、未交、警告按规则扣分。' })
  ]);

  const form = h('div', { class: 'assess-form' }, [
    h('section', { class: 'assess-section' }, [
      h('div', { class: 'assess-section-head' }, [
        h('h4', { text: '完成率与按时率' })
      ]),
      h('div', { class: 'assess-two' }, [
        field('完成率占比', ref.completionWeight, '两者合计 100', true),
        field('按时率占比', ref.ontimeWeight, '不含基础分', true)
      ]),
      h('div', { class: 'assess-status-row', 'aria-live': 'polite' }, [
        h('span', { text: '周期内占比' }), splitStatus
      ])
    ]),
    h('section', { class: 'assess-section' }, [
      h('div', { class: 'assess-section-head' }, [
        h('h4', { text: '周期权重与未交扣分' }),
        h('span', { class: 'assess-section-note', text: '没有任务的周期不参与加权' })
      ]),
      cycleGrid,
      h('div', { class: 'assess-status-row', 'aria-live': 'polite' }, [
        h('span', { text: '权重' }), weightStatus
      ]),
      h('div', { class: 'fhint', text: '未结案的不合格/警告不算逾期未交，不触发未交扣分；警告另按次扣总分。' })
    ]),
    h('section', { class: 'assess-section' }, [
      h('div', { class: 'assess-section-head' }, [h('h4', { text: '通用扣分与合格线' })]),
      h('div', { class: 'assess-global' }, [
        field('逾期提交每次扣', ref.lateSubmitDeduct, '补交', true),
        field('警告每次扣', ref.warnDeduct, '没做却点了提交', true),
        field('合格线', ref.passLine, '分', true)
      ])
    ]),
    h('details', { class: 'assess-demand' }, [
      h('summary', {}, '需求处理考核（管理公司责任人）'),
      h('div', { class: 'assess-two' }, [
        field('处理超期每次扣', ref.demandOverdueDeduct, '超过期望完成时间', true),
        field('被门店退回重做每次扣', ref.demandFailDeduct, null, true)
      ]),
      demandFormula
    ])
  ]);

  allInputs().forEach(function (el) {
    el.addEventListener('input', function () { paintSummary(); validate(); });
  });
  saveBtn = h('button', {
    class: 'btn btn-primary', type: 'button', disabled: true, onclick: save
  }, '保存规则');

  const inst = openModal({
    title: '考核设置',
    sub: '配置门店任务与需求处理的计分规则，保存后立即生效',
    wide: true,
    className: 'assess-modal',
    body: h('div', { class: 'assess-layout' }, [aside, form]),
    footer: [
      footNote,
      h('button', { class: 'btn', type: 'button', onclick: () => inst.close() }, '取消'),
      saveBtn
    ]
  });
  paintSummary();
  validate();
}

/* =========================================================
   管理员后台（门店 / 分区 / 部门 / 账号 / 权限）
   ========================================================= */
/* 管理员后台当前子页。放模块级而不是 pageAdmin 内部：
   页面被重新渲染（切回浏览器标签触发的静默刷新、保存后重绘）时不会跳回「门店与分区」。
   2026-11-25 用户反馈：点进「部门与账号」过一会儿自己跳回去。 */
let _adminTab = 'store';
let _dingSub = 'bind';   /* 钉钉提醒的子页：账号绑定 / 发送记录 */

function pageAdmin() {
  if (!isAdmin()) return emptyNode('仅管理员可访问此页面', '🔒');
  const wrap = h('div');
  let tab = _adminTab;
  const ADMIN_TABS = [['store', '部门'], ['staff', '人员'], ['audit', '操作日志'], ['ding', '钉钉提醒']];
  const tabsBar = h('div', { class: 'tabs chip-tabs m2-keep admin-tabs', role: 'tablist', 'aria-label': '管理员后台' });
  const body = h('div', { class: 'admin-tabpanel', id: 'admin-tabpanel', role: 'tabpanel' });

  function activateAdminTab(k) {
    tab = k; _adminTab = k;
    paint();
    const current = tabsBar.querySelector('[role="tab"][aria-selected="true"]');
    if (current) { try { current.focus({ preventScroll: true }); } catch (_) { current.focus(); } }
  }

  /* 页签是按钮不是 div：Tab 进入当前页签，左右方向键 / Home / End 切换，激活后焦点留在新页签。 */
  tabsBar.addEventListener('keydown', e => {
    const keys = ADMIN_TABS.map(x => x[0]);
    const idx = keys.indexOf(tab);
    if (idx < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % keys.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + keys.length) % keys.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = keys.length - 1;
    if (next < 0) return;
    e.preventDefault();
    activateAdminTab(keys[next]);
  });

  function paint() {
    clear(tabsBar);
    ADMIN_TABS.forEach(([k, l]) => {
      const on = tab === k;
      tabsBar.appendChild(h('button', {
        class: 'tab admin-tab' + (on ? ' active' : ''), type: 'button', role: 'tab',
        id: 'admin-tab-' + k, 'aria-selected': on ? 'true' : 'false', 'aria-controls': 'admin-tabpanel',
        tabindex: on ? '0' : '-1', onclick: () => activateAdminTab(k)
      }, l));
    });
    body.setAttribute('aria-labelledby', 'admin-tab-' + tab);
    clear(body);
    if (tab === 'store') paintStoreTab();
    else if (tab === 'staff') paintStaffTab();
    else if (tab === 'audit') paintAuditTab();
    else if (tab === 'ding') paintDingTab();
    else paintSnapTab();
  }


  /* 后端存的是 UTC ISO，这里转成本地时间显示（+8） */
  function fmtLocal(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 19);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
           p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  /* ---------- 提醒记录（只读，管理员 + 管委会） ---------- */
  /* host 为空时挂到当前 tab 的主体；钉钉提醒页会传自己的容器进来 */
  let nlogState = { days: 7, status: 'all', scenario: '', person: '', q: '', more: false };
  function paintNotifyLogTab(host) {
    const root = host || body;
    const ST_LABEL = { sent: '已发送', skipped: '被拦截', dry: '预演', pending: '待发', sending: '发送中', deferred: '免打扰' };
    const ST_COLOR = { sent: 'var(--ok)', skipped: 'var(--danger)', dry: 'var(--text-3)', pending: 'var(--warn)', sending: 'var(--warn)', deferred: 'var(--warn)' };
    const SCEN = { A1:'新任务',A2:'临期',A3:'逾期',A4:'催办',A5:'门店已提交',
                   B1:'待评估',B2:'待派发',B3:'已驳回',B4:'派单',B5:'待确认',B6:'已确认',B7:'退回',B8:'临近完成',
                   C1:'超期',C2:'评估堆积',C3:'确认堆积',TEST:'测试',VERIFY:'验证' };
    const state = nlogState;

    const head = h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap' } });
    const info = h('span', { class: 'fhint', style: { margin: '0' }, text: '加载中' });
    const body2 = h('div', {});
    const moreBox = h('div', { class: 'row', style: { gap: '8px', marginBottom: '10px', flexWrap: 'wrap', display: state.more ? '' : 'none' } });

    function chip(label, active, onClick) {
      return h('div', { class: 'tab' + (active ? ' active' : ''), style: { cursor: 'pointer' }, onclick: onClick }, label);
    }

    const daysRow = h('div', { class: 'tabs', style: { flexWrap: 'wrap' } });
    const stRow = h('div', { class: 'tabs', style: { flexWrap: 'wrap' } });

    function repaintChips() {
      clear(daysRow); clear(stRow);
      [[1,'今天'],[7,'近 7 天'],[30,'近 30 天'],[0,'全部时间']].forEach(([d, l]) =>
        daysRow.appendChild(chip(l, state.days === d, () => { state.days = d; repaintChips(); load(); })));
      [['all','全部状态'],['sent','已发送'],['skipped','被拦截'],['dry','预演']].forEach(([v, l]) =>
        stRow.appendChild(chip(l, state.status === v, () => { state.status = v; repaintChips(); load(); })));
    }

    const scenSel = selectNode(Object.keys(SCEN).map(k => ({ v: k, t: SCEN[k] })), state.scenario || '', { placeholder: '全部场景', style: { width: '150px' } });
    scenSel.addEventListener('change', () => { state.scenario = scenSel.value; load(); });
    const personInp = inputNode({ value: state.person || '', placeholder: '收件人 ID（如 ST04 / HQ17）', style: { width: '210px' } });
    const qInp = inputNode({ value: state.q || '', placeholder: '关键词（标题/内容/任务ID）', style: { width: '230px' } });
    const searchBtn = h('button', { class: 'btn btn-sm', onclick: () => { state.person = personInp.value.trim(); state.q = qInp.value.trim(); load(); } }, '查询');
    moreBox.appendChild(scenSel); moreBox.appendChild(personInp); moreBox.appendChild(qInp); moreBox.appendChild(searchBtn);

    const moreBtn = h('button', { class: 'btn btn-sm btn-ghost', onclick: () => {
      state.more = !state.more; moreBox.style.display = state.more ? '' : 'none';
    } }, '更多筛选');
    const exportBtn = h('button', { class: 'btn btn-sm btn-ghost', onclick: async () => {
      const p = new URLSearchParams({ days: String(state.days), status: state.status, scenario: state.scenario, person: state.person, q: state.q });
      try {
        const r = await fetch(apiUrl('/api/notify/export?' + p.toString()), {
          headers: { Authorization: 'Bearer ' + localStorage.getItem('cwsj_token_v1') }
        });
        if (!r.ok) {
          let j = null; try { j = await r.json(); } catch (_) {}
          toast((j && j.msg) || ('导出失败（' + r.status + '）'), 'err'); return;
        }
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'notify-log-' + ymd(new Date()) + '.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) { toast('导出失败：' + (e.message || '网络错误'), 'err'); }
    } }, '导出 CSV');

    /* 时间与状态是两组选择器，中间留空隙 + 竖分隔，避免看成一组 */
    head.appendChild(daysRow);
    head.appendChild(h('span', { class: 'nlog-sep' }));
    head.appendChild(stRow);
    head.appendChild(moreBtn); head.appendChild(exportBtn);
    head.appendChild(h('span', { style: { flex: '1' } })); head.appendChild(info);
    root.appendChild(head);
    root.appendChild(moreBox);
    root.appendChild(body2);
    repaintChips();

    function load() {
      info.textContent = '加载中';
      const p = new URLSearchParams({ limit: '200', status: state.status });
      if (state.days) p.set('days', String(state.days));
      if (state.scenario) p.set('scenario', state.scenario);
      if (state.person) p.set('person', state.person);
      if (state.q) p.set('q', state.q);
      fetch(((window.Api && window.Api.base) || '') + '/api/notify/log?' + p.toString(), { headers: DING_AUTH() })
        .then(r => r.json())
        .then(r => {
          clear(body2);
          if (!r.ok) { info.textContent = r.msg || '读取失败'; return; }
          info.textContent = '共 ' + r.total + ' 条' + (r.rows.length < r.total ? '（显示最近 ' + r.rows.length + ' 条）' : '');
          if (!r.rows.length) { body2.appendChild(h('div', { class: 'fhint', style: { padding: '30px 0', textAlign: 'center' }, text: '没有符合条件的记录' })); return; }
          /* 手机端：表格换成卡片，避免「标题」被挤成一行一个字 */
          const mobile = window.matchMedia('(max-width: 900px)').matches;
          if (mobile) {
            const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
            r.rows.forEach(row => {
              const who = getStore(row.person_id) || getHq(row.person_id);
              list.appendChild(h('div', {
                style: { border: '1px solid var(--line)', borderRadius: '10px', padding: '10px 12px', background: 'var(--panel)' }
              }, [
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '5px' } }, [
                  h('span', { style: { fontSize: '11.5px', color: 'var(--text-3)', fontVariantNumeric: 'tabular-nums' }, text: fmtLocal(row.sent_at || row.created_at) }),
                  tagNode(SCEN[row.scenario] || row.scenario, 'tag-gray'),
                  h('span', { style: { flex: '1' } }),
                  h('span', { style: { fontSize: '12px', fontWeight: '700', color: ST_COLOR[row.status] || 'var(--text-2)' }, text: ST_LABEL[row.status] || row.status }),
                ]),
                h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px', marginBottom: '3px' } }, [
                  h('b', { style: { fontSize: '13.5px' }, text: who ? who.name : row.person_id }),
                  h('span', { style: { fontSize: '11px', color: 'var(--text-3)' }, text: row.person_id }),
                ]),
                row.title ? h('div', { style: { fontSize: '13px', color: 'var(--text)', lineHeight: '1.5' }, text: row.title }) : null,
                row.reason ? h('div', { style: { fontSize: '11.5px', color: 'var(--danger)', marginTop: '3px' }, text: '原因：' + row.reason }) : null,
              ]));
            });
            body2.appendChild(list);
            return;
          }
          const wrap = h('div', { class: 'card', style: { padding: '0', overflow: 'hidden' } });
          const tb = h('tbody');
          r.rows.forEach(row => {
            const who = getStore(row.person_id) || getHq(row.person_id);
            tb.appendChild(h('tr', {}, [
              h('td', { style: { whiteSpace: 'nowrap', fontSize: '12px' }, text: fmtLocal(row.sent_at || row.created_at) }),
              h('td', { style: { whiteSpace: 'nowrap' } }, [
                h('div', { style: { fontSize: '12.5px', fontWeight:'700' }, text: who ? who.name : row.person_id }),
                h('div', { class: 'fhint', style: { margin: '0', fontSize: '11px' }, text: row.person_id }),
              ]),
              h('td', { style: { whiteSpace: 'nowrap' } }, [tagNode(SCEN[row.scenario] || row.scenario, 'tag-gray')]),
              h('td', { style: { fontSize: '12.5px' } }, [
                h('div', { text: row.title || '—' }),
                row.reason ? h('div', { class: 'fhint', style: { margin: '2px 0 0', fontSize: '11px' }, text: row.reason }) : null,
              ]),
              h('td', { style: { whiteSpace: 'nowrap' } }, [
                h('span', { style: { fontSize: '12px', fontWeight:'700', color: ST_COLOR[row.status] || 'var(--text-2)' }, text: ST_LABEL[row.status] || row.status })
              ]),
            ]));
          });
          wrap.appendChild(h('div', { class: 'tbl-wrap' }, [h('table', { class: 'tbl' }, [
            h('thead', {}, [h('tr', {}, ['时间', '收件人', '场景', '标题', '状态'].map(x => h('th', {}, x)))]),
            tb
          ])]));
          body2.appendChild(wrap);
        })
        .catch(e => { info.textContent = '网络错误：' + e.message; });
    }
    load();
  }

  /* ---------- 数据快照 ---------- */
  function paintSnapTab() {
    const head = h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap' } });
    const info = h('span', { class: 'fhint', style: { margin: '0' }, text: '加载中' });
    head.appendChild(h('button', {
      class: 'btn btn-sm', onclick: () => {
        fetch(((window.Api && window.Api.base) || '') + '/api/snapshots', { method: 'POST', headers: DING_AUTH(), body: JSON.stringify({ summary: '手动快照' }) })
          .then(r => r.json()).then(x => { toast(x.ok ? '已创建快照' : (x.msg || '失败'), x.ok ? null : 'err'); paint(); });
      }
    }, '立即创建快照'));
    head.appendChild(info);
    body.appendChild(head);
    const list = h('div', { class: 'task-list' });
    body.appendChild(list);
    /* 最近改动：可单条恢复 */
    const chBox = h('div', { class: 'card mt14', style: { padding: '10px 12px' } });
    const chList = h('div', {});
    chBox.appendChild(h('div', { style: { fontSize: '13px', fontWeight:'700', marginBottom: '6px' }, text: '最近改动（可单条恢复）' }));
    chBox.appendChild(chList);
    body.appendChild(chBox);
    fetch(((window.Api && window.Api.base) || '') + '/api/changes?limit=20', { headers: DING_AUTH() }).then(r => r.json()).then(r => {
      if (!r.ok) { chList.appendChild(h('div', { class: 'fhint', text: r.msg || '读取失败' })); return; }
      if (!r.rows.length) { chList.appendChild(h('div', { class: 'fhint', text: '暂无改动记录' })); return; }
      const NAME = { tasks: '任务', demands: '提需', contacts: '联系人' };
      const ACT = { create: '新增', update: '修改', delete: '删除' };
      r.rows.forEach(row => {
        chList.appendChild(h('div', {
          class: 'row', style: { gap: '8px', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--line-2)' }
        }, [
          h('span', { style: { fontSize: '12px' }, text: (NAME[row.entity] || row.entity) + ' · ' + (ACT[row.action] || row.action) }),
          h('span', { class: 'fhint', style: { margin: '0' }, text: row.entity_id + ' · ' + (row.at || '').slice(5, 16).replace('T', ' ') }),
          h('span', { style: { flex: '1' } }),
          h('button', {
            class: 'btn btn-xs', onclick: () => confirmDialog({
              title: '恢复这条改动？',
              message: '把 ' + (NAME[row.entity] || row.entity) + '「' + row.entity_id + '」恢复到这次' + (ACT[row.action] || '') + '之前的状态，其它数据不受影响。',
              okText: '恢复',
              onOk: () => fetch(((window.Api && window.Api.base) || '') + '/api/changes/' + row.id + '/restore', { method: 'POST', headers: DING_AUTH() })
                .then(x => x.json())
                .then(x => { toast(x.ok ? '已恢复单条' : (x.msg || '恢复失败'), x.ok ? null : 'err'); if (x.ok) setTimeout(() => location.reload(), 700); })
            })
          }, '恢复')
        ]));
      });
    }).catch(() => chList.appendChild(h('div', { class: 'fhint', text: '网络错误' })));

    fetch(((window.Api && window.Api.base) || '') + '/api/snapshots', { headers: DING_AUTH() }).then(r => r.json()).then(r => {
      if (!r.ok) { info.textContent = r.msg || '读取失败'; return; }
      info.textContent = '保留最近 ' + r.keep + ' 份 · 共 ' + r.rows.length + ' 份';
      r.rows.forEach(row => {
        list.appendChild(h('div', { class: 'card', style: { padding: '10px 12px', marginBottom: '8px' } }, [
          h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, [
            h('b', { text: 'v' + row.version }),
            h('span', { class: 'fhint', style: { margin: '0' }, text: (row.created_at || '').slice(0, 19).replace('T', ' ') + ' · ' + (row.actor || '—') }),
            tagNode(Math.round(row.size / 1024) + ' KB', 'tag-line')
          ]),
          h('div', { class: 'fhint', style: { margin: '4px 0 6px' }, text: row.summary || '' }),
          h('button', {
            class: 'btn btn-xs', onclick: () => confirmDialog({
              title: '回滚到这个版本？', message: '将把全库恢复到 v' + row.version + '（' + (row.created_at || '').slice(0, 19).replace('T', ' ') + '）。当前数据会先存一份快照，可再次回滚。',
              danger: true, okText: '回滚',
              onOk: () => {
                fetch(((window.Api && window.Api.base) || '') + '/api/snapshots/' + row.id + '/restore', { method: 'POST', headers: DING_AUTH() })
                  .then(x => x.json())
                  .then(x => { toast(x.ok ? '已回滚到 v' + x.from : (x.msg || '回滚失败'), x.ok ? null : 'err'); if (x.ok) setTimeout(() => location.reload(), 800); });
              }
            })
          }, '回滚到此版本')
        ]));
      });
    }).catch(() => { info.textContent = '网络错误'; });
  }

  /* ---------- 钉钉提醒 ---------- */
  const DING_AUTH = () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('cwsj_token_v1') });
  let dFilter = 'all', dq = '';
  function paintDingTab() {
    /* 子切换：账号绑定 / 发送记录（原「提醒记录」独立页并入这里）
       dSub 放模块级：静默刷新重绘时不跳回「账号绑定」 */
    const subBar = h('div', { class: 'tabs chip-tabs m2-keep dg-sub' });
    const pane = h('div');
    [['bind', '账号绑定'], ['log', '发送记录']].forEach(([k, l]) => {
      subBar.appendChild(h('div', {
        class: 'tab' + (_dingSub === k ? ' active' : ''), onclick: () => { _dingSub = k; paint(); }
      }, l));
    });
    body.appendChild(subBar);
    body.appendChild(pane);
    if (_dingSub === 'log') { paintNotifyLogTab(pane); return; }

    let allRows = [];
    const countBar = h('div', { class: 'dg-counts' });
    const info = h('span', { class: 'dg-meta', text: '加载中' });
    const tblBox = h('div');
    const searchInput = inputNode({
      value: dq,
      placeholder: '搜索姓名 / 账号 / 钉钉名',
      oninput: e => { dq = e.target.value.trim(); render(); }
    });
    const btnR = h('button', {
      class: 'btn btn-sm',
      onclick: async () => {
        btnR.disabled = true; btnR.textContent = '刷新中…';
        const r = await fetch(apiUrl('/api/ding/refresh'), { method: 'POST', headers: DING_AUTH() })
          .then(x => x.json()).catch(e => ({ ok: false, msg: e.message }));
        btnR.disabled = false; btnR.textContent = '刷新通讯录';
        if (r.ok) { toast('已刷新 ' + r.count + ' 人'); paint(); } else toast(r.msg || '刷新失败', 'err');
      }
    }, '刷新通讯录');

    function stateOf(row) { return row.dup ? 'dup' : (row.dingUserid ? 'bound' : 'unbound'); }
    function matched(row) {
      if (dFilter !== 'all' && stateOf(row) !== dFilter) return false;
      if (!dq) return true;
      return (row.name + row.userId + (row.dingName || '')).toLowerCase().indexOf(dq.toLowerCase()) >= 0;
    }

    function renderCounts() {
      clear(countBar);
      const n = k => allRows.filter(x => stateOf(x) === k).length;
      [['all', '全部', allRows.length], ['bound', '已绑定', n('bound')],
       ['unbound', '未绑定', n('unbound')], ['dup', '重复', n('dup')]].forEach(([k, label, num]) => {
        countBar.appendChild(h('button', {
          class: 'dg-chip' + (dFilter === k ? ' on' : '') + (k === 'dup' && num ? ' warn' : ''),
          type: 'button',
          onclick: () => { dFilter = k; render(); }
        }, [h('span', { class: 'dg-chip-l', text: label }), h('span', { class: 'dg-chip-n', text: String(num) })]));
      });
    }

    /* 部门分组（与通讯录同一套结构）：总部按部门，门店单独一组 */
    function deptOf(row) {
      if (row.type === 'store') return '门店';
      const h = getHq(row.userId);
      return (h && h.dept) || '总部';
    }
    function render() {
      renderCounts();
      clear(tblBox);
      const rows = allRows.filter(matched);
      if (!rows.length) {
        tblBox.appendChild(h('div', { class: 'dg-empty', text: allRows.length ? '没有匹配的账号' : '还没有账号' }));
        return;
      }
      const order = (state.departments || []).slice();
      if (order.indexOf('门店') < 0) order.push('门店');
      const groups = {};
      rows.forEach(x => { const d = deptOf(x); (groups[d] = groups[d] || []).push(x); });
      const keys = order.filter(d => groups[d]).concat(Object.keys(groups).filter(d => order.indexOf(d) < 0));

      keys.forEach(dep => {
        const list = groups[dep].slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'));
        const sec = h('section', { class: 'dg-sec' });
        const boundN = list.filter(x => stateOf(x) === 'bound').length;
        sec.appendChild(h('div', { class: 'dg-sec-head' }, [
          h('h3', { class: 'dg-sec-t', text: dep }),
          h('span', { class: 'dg-sec-n', text: list.length + ' 人' }),
          dep !== '门店' ? h('span', { class: 'dg-sec-s', text: '已绑定 ' + boundN + '/' + list.length }) : null
        ]));
        const grid = h('div', { class: 'dg-grid' });
        list.forEach(row => {
          const st = stateOf(row);
          const stText = st === 'dup' ? '重复' : (st === 'bound' ? '已绑定' : '未绑定');
          grid.appendChild(h('div', { class: 'dg-card' }, [
            h('div', { class: 'dg-card-top' }, [
              h('span', { class: 'dg-st ' + st }, [h('span', { class: 'dg-dot' })]),
              h('span', { class: 'dg-card-name', text: row.name }),
              h('span', { class: 'dg-card-id', text: row.userId }),
              h('span', { class: 'dg-card-st ' + st, text: stText })
            ]),
            h('div', { class: 'dg-card-sub', text: '钉钉：' + (row.dingName || '—') }),
            h('div', { class: 'dg-card-act' }, [
              h('button', { class: 'btn btn-xs', onclick: () => openDingBind(row) }, st === 'bound' ? '改绑' : '绑定'),
              st === 'bound' ? h('button', { class: 'btn btn-xs', onclick: () => testDing(row) }, '测试') : null
            ])
          ]));
        });
        sec.appendChild(grid);
        tblBox.appendChild(sec);
      });
    }

    pane.appendChild(h('div', { class: 'dg-bar' }, [
      countBar,
      h('div', { class: 'dg-search' }, [searchInput]),
      btnR
    ]));
    pane.appendChild(info);
    pane.appendChild(tblBox);

    fetch(apiUrl('/api/ding/list'), { headers: DING_AUTH() }).then(r => r.json()).then(r => {
      if (!r.ok) { info.textContent = r.msg || '读取失败'; return; }
      allRows = r.rows || [];
      info.textContent = '钉钉通讯录 ' + r.peopleCount + ' 人'
        + (r.snapshotAt ? ' · 快照 ' + r.snapshotAt.slice(0, 16).replace('T', ' ') : '');
      render();
    }).catch(() => { info.textContent = '网络错误'; });
  }

  function testDing(row) {
    toast('正在发送…');
    fetch(apiUrl('/api/ding/test'), { method: 'POST', headers: DING_AUTH(), body: JSON.stringify({ userId: row.userId }) })
      .then(r => r.json())
      .then(r => toast(r.ok ? '已发送给 ' + (row.dingName || row.name) : (r.msg || '发送失败'), r.ok ? null : 'err'))
      .catch(() => toast('网络错误', 'err'));
  }

  function openDingBind(row) {
    const input = h('input', { class: 'inp', placeholder: '搜索钉钉姓名或门店', style: { width: '100%' } });
    const box = h('div', { style: { maxHeight: '46vh', overflow: 'auto', marginTop: '8px' } });
    const inst = openModal({
      title: '绑定钉钉账号', sub: row.name + '（' + row.userId + '）',
      body: h('div', {}, [input, box]),
      footer: [
        h('button', { class: 'btn', onclick: () => inst.close() }, '关闭'),
        h('button', { class: 'btn btn-danger', onclick: () => {
          fetch(apiUrl('/api/ding/bind'), { method: 'POST', headers: DING_AUTH(), body: JSON.stringify({ userId: row.userId }) })
            .then(r => r.json()).then(() => { inst.close(); paint(); toast('已解绑'); });
        } }, '解除绑定')
      ]
    });
    const search = () => {
      clear(box);
      fetch(apiUrl('/api/ding/people?q=' + encodeURIComponent(input.value.trim())), { headers: DING_AUTH() })
        .then(r => r.json()).then(r => {
          if (!r.ok) { box.appendChild(h('div', { class: 'fhint', text: r.msg || '读取失败' })); return; }
          (r.rows || []).forEach(p => {
            box.appendChild(h('div', {
              class: 'card', style: { padding: '9px 11px', marginBottom: '6px', cursor: 'pointer' },
              onclick: () => {
                fetch(apiUrl('/api/ding/bind'), { method: 'POST', headers: DING_AUTH(),
                  body: JSON.stringify({ userId: row.userId, dingUserid: p.userid }) })
                  .then(x => x.json())
                  .then(x => { if (x.ok) { inst.close(); paint(); toast('已绑定 ' + x.dingName); } else toast(x.msg || '绑定失败', 'err'); });
              }
            }, [
              h('div', { style: { fontSize: '13px', fontWeight:'700' }, text: p.name + (p.title ? ' · ' + p.title : '') }),
              h('div', { class: 'fhint', style: { margin: '2px 0 0' }, text: (JSON.parse(p.depts || '[]') || []).slice(0, 3).join(' / ') })
            ]));
          });
          if (!r.rows || !r.rows.length) box.appendChild(h('div', { class: 'fhint', text: '没找到匹配的人' }));
        });
    };
    input.addEventListener('input', () => { clearTimeout(input._t); input._t = setTimeout(search, 250); });
    search();
  }

  /* ---------- 操作日志 ---------- */
  let aFrom = '', aTo = '', aUser = '', aQ = '';
  function paintAuditTab() {
    const PAGE_SIZE = 50;
    const fmt = window.AuditFormat;
    /* 默认区间：今天 00:00:00 ~ 23:59:59 */
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    if (!aFrom) aFrom = ymd(now) + ' 00:00:00';
    if (!aTo) aTo = ymd(now) + ' 23:59:59';

    /* 时间用一个框（与数据统计同一个选择器） */
    const ymdOf = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    const parseYmd = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(); };
    let dFrom = parseYmd(aFrom), dTo = parseYmd(aTo);
    const rangeText = h('span', { class: 'al-range-t' });
    function syncRange() {
      const days = Math.round((dTo - dFrom) / 86400000) + 1;
      rangeText.textContent = ymdOf(dFrom) + ' ~ ' + ymdOf(dTo) + ' · ' + days + ' 天';
      aFrom = ymdOf(dFrom) + ' 00:00:00';
      aTo = ymdOf(dTo) + ' 23:59:59';
      rangeBtn.setAttribute('aria-label', '操作时间：' + rangeText.textContent);
    }
    const rangeBtn = h('button', {
      class: 'al-range', type: 'button', title: '选择操作时间区间', 'aria-haspopup': 'dialog',
      onclick: () => openDateRange({
        from: dFrom, to: dTo, title: '选择操作时间区间',
        onPick: ({ from, to }) => { dFrom = from; dTo = to; syncRange(); load(true); }
      })
    }, [h('span', { class: 'al-range-ic', html: iconSvg('calendar', 14) }), rangeText]);
    syncRange();

    const inUser = inputNode({ value: aUser, placeholder: '姓名或门店', id: 'al-user', autocomplete: 'off' });
    const inQ = inputNode({ value: aQ, placeholder: '动作或详情关键词', id: 'al-q', autocomplete: 'off' });
    const btnGo = h('button', { class: 'btn btn-primary al-go', type: 'button', onclick: () => load(true) }, '查询');
    const countEl = h('div', { class: 'al-count', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', tabindex: '-1' });
    const orderEl = h('span', { class: 'al-order', text: '按时间倒序' });
    const summary = h('div', { class: 'al-summary' }, [countEl, orderEl]);
    const resultBox = h('div', { class: 'al-results', 'aria-busy': 'false' });
    let list = [];
    let total = 0;
    let fetched = 0;
    let exhausted = false;
    let loading = false;
    let reqSeq = 0;

    function renderLoading() {
      clear(resultBox);
      summary.hidden = true;
      resultBox.appendChild(h('div', { class: 'al-state', role: 'status' }, [
        h('span', { class: 'al-spin', 'aria-hidden': 'true' }),
        h('div', { class: 'al-state-title', text: '正在读取操作记录…' })
      ]));
    }

    function renderEmpty() {
      clear(resultBox);
      summary.hidden = false;
      countEl.textContent = '共 0 条';
      orderEl.hidden = true;
      resultBox.appendChild(h('div', { class: 'al-state' }, [
        h('span', { class: 'al-state-ic', 'aria-hidden': 'true', html: iconSvg('inbox', 22) }),
        h('div', { class: 'al-state-title', text: '没有符合条件的操作记录' }),
        h('div', { class: 'al-state-text', text: '可以扩大日期范围，或减少操作人、操作内容筛选。' })
      ]));
    }

    function renderError(message) {
      clear(resultBox);
      summary.hidden = true;
      resultBox.appendChild(h('div', { class: 'al-state al-state-error', role: 'alert' }, [
        h('span', { class: 'al-state-ic is-error', 'aria-hidden': 'true', html: iconSvg('alert', 22) }),
        h('div', { class: 'al-state-title', text: '操作日志读取失败' }),
        h('div', { class: 'al-state-text', text: message || '请检查网络连接后重试。' }),
        h('button', { class: 'btn al-retry-btn', type: 'button', onclick: () => load(true) }, '重试')
      ]));
    }

    function buildAuditRow(row) {
      const p = fmt.present(row, window.AUDIT_LABEL || {});
      const event = h('div', { class: 'al-event' });
      event.appendChild(h('span', { class: 'al-act', text: p.label }));
      if (p.status) {
        event.appendChild(h('span', { class: 'al-flag al-flag-danger' }, [
          h('span', { class: 'al-flag-ic', 'aria-hidden': 'true', html: iconSvg('alert', 12) }),
          h('span', { text: p.status })
        ]));
      }
      let panel = null;
      if (p.summary) {
        event.appendChild(h('span', { class: 'al-sep', 'aria-hidden': 'true', text: '·' }));
        event.appendChild(h('span', { class: 'al-detail', text: p.summary }));
      }
      if (p.rawDisplay) {
        const panelId = uid('al-detail');
        panel = h('div', { class: 'al-detail-panel', id: panelId, hidden: 'hidden' }, [
          h('div', { class: 'al-detail-head' }, [
            h('span', { class: 'al-detail-title', text: '原始记录' }),
            h('code', { class: 'al-code', text: p.action })
          ]),
          h('pre', { class: 'al-raw', text: p.rawDisplay })
        ]);
        const btn = h('button', {
          class: 'al-disclosure', type: 'button', 'aria-expanded': 'false', 'aria-controls': panelId
        }, [
          h('span', { class: 'al-disc-label', text: '查看详情' }),
          h('span', { class: 'al-disc-ic', 'aria-hidden': 'true', html: iconSvg('chevron', 14) })
        ]);
        btn.addEventListener('click', () => {
          const open = btn.getAttribute('aria-expanded') === 'true';
          btn.setAttribute('aria-expanded', open ? 'false' : 'true');
          btn.querySelector('.al-disc-label').textContent = open ? '查看详情' : '收起详情';
          if (open) panel.setAttribute('hidden', 'hidden');
          else panel.removeAttribute('hidden');
        });
        event.appendChild(btn);
      }
      const tdBody = h('td', { class: 'al-body' }, [event]);
      if (panel) tdBody.appendChild(panel);
      const at = row.at ? String(row.at) : '—';
      return h('tr', { 'data-audit-id': row.id === null || row.id === undefined ? '' : row.id, 'data-action': p.action }, [
        h('td', { class: 'al-time' }, h('time', { datetime: at.replace(' ', 'T'), text: at })),
        h('td', { class: 'al-user' + (p.who === '系统' ? ' is-system' : ''), text: p.who }),
        tdBody
      ]);
    }

    function renderRows(fromMore) {
      clear(resultBox);
      summary.hidden = false;
      orderEl.hidden = false;
      countEl.textContent = '共 ' + total + ' 条 · 已显示 ' + list.length + ' 条';
      const tbody = h('tbody');
      list.forEach(row => tbody.appendChild(buildAuditRow(row)));
      const table = h('table', { class: 'tbl al-tbl', 'aria-label': '操作日志记录' }, [
        h('thead', {}, h('tr', {}, [
          h('th', { class: 'al-c-time', scope: 'col', text: '操作时间' }),
          h('th', { class: 'al-c-user', scope: 'col', text: '操作人' }),
          h('th', { class: 'al-c-body', scope: 'col', text: '操作内容' })
        ])),
        tbody
      ]);
      resultBox.appendChild(h('div', { class: 'al-wrap' }, table));
      if (!exhausted && fetched < total) {
        const more = h('button', {
          class: 'btn al-more-btn', type: 'button',
          onclick: () => { if (!loading) load(false, true); }
        }, '加载更多（还有 ' + Math.max(1, total - list.length) + ' 条）');
        resultBox.appendChild(h('div', { class: 'al-foot' }, more));
      }
      if (fromMore) {
        requestAnimationFrame(() => {
          const nextBtn = resultBox.querySelector('.al-more-btn');
          const target = nextBtn || countEl;
          try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
        });
      }
    }

    function load(reset, fromMore) {
      syncRange();
      aUser = inUser.value.trim(); aQ = inQ.value.trim();
      if (!reset && (loading || !list.length)) return;
      const seq = ++reqSeq;
      if (reset) {
        list = []; total = 0; fetched = 0; exhausted = false; loading = true;
        btnGo.disabled = true;
        resultBox.setAttribute('aria-busy', 'true');
        renderLoading();
      } else {
        loading = true;
        const oldBtn = resultBox.querySelector('.al-more-btn');
        if (oldBtn) { oldBtn.disabled = true; oldBtn.textContent = '正在加载…'; }
      }
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(reset ? 0 : fetched) });
      if (aFrom) qs.set('from', aFrom);
      if (aTo) qs.set('to', aTo);
      if (aUser) qs.set('user', aUser);
      if (aQ) {
        qs.set('q', aQ);
        /* 「登录」「提交完成」这类中文词，翻成 action 代码一起查 */
        const hits = Object.keys(window.AUDIT_LABEL || {})
          .filter(k => AUDIT_LABEL[k].indexOf(aQ) >= 0);
        if (hits.length) qs.set('actions', hits.join(','));
      }
      fetch(apiUrl('/api/audit?' + qs.toString()), {
        headers: { Authorization: 'Bearer ' + localStorage.getItem('cwsj_token_v1') }
      }).then(r => r.json()).then(r => {
        if (seq !== reqSeq) return;
        if (!r.ok) {
          const e = new Error(r.msg || '读取失败'); e.userFacing = true; throw e;
        }
        loading = false;
        btnGo.disabled = false;
        resultBox.setAttribute('aria-busy', 'false');
        total = Number(r.total) || 0;
        const incoming = r.rows || [];
        if (reset) {
          list = incoming.slice();
          fetched = incoming.length;
        } else {
          /* 审计日志只增不删：翻页期间若来了新记录，offset 会整体后移。
             按 id 去重，游标仍按实际取回的条数前进，避免同一条日志显示两次。 */
          fetched += incoming.length;
          const seen = new Set(list.map(x => x.id));
          incoming.forEach(x => {
            if (x && x.id !== null && x.id !== undefined) {
              if (seen.has(x.id)) return;
              seen.add(x.id);
            }
            list.push(x);
          });
        }
        if (incoming.length === 0) exhausted = true;
        /* 翻页途中新写入的日志会让旧快照的总数大于本次实际能取到的并集；
           到底后按本次已展示的条数收口，避免出现「已显示 486 / 共 488」却没有加载按钮。 */
        if ((exhausted || fetched >= total) && list.length < total) total = list.length;
        if (!list.length) { renderEmpty(); return; }
        renderRows(!!fromMore);
      }).catch(err => {
        if (seq !== reqSeq) return;
        loading = false;
        btnGo.disabled = false;
        resultBox.setAttribute('aria-busy', 'false');
        const msg = err && err.userFacing ? err.message : '请检查网络连接后重试。';
        if (fromMore && list.length) {
          renderRows(false);
          const retryBtn = resultBox.querySelector('.al-more-btn');
          if (retryBtn) retryBtn.textContent = '加载失败，点击重试';
        } else {
          renderError(msg);
        }
      });
    }

    [inUser, inQ].forEach(el => el.addEventListener('keydown', e => { if (e.key === 'Enter') load(true); }));
    const page = h('div', { class: 'al-page' });
    page.appendChild(h('div', { class: 'al-bar' }, [
      h('div', { class: 'al-f' }, [
        h('span', { class: 'al-k', text: '操作时间' }),
        rangeBtn
      ]),
      h('div', { class: 'al-f al-f-user' }, [
        h('label', { class: 'al-k', for: 'al-user', text: '操作人' }),
        inUser
      ]),
      h('div', { class: 'al-f al-f-q' }, [
        h('label', { class: 'al-k', for: 'al-q', text: '操作内容' }),
        inQ
      ]),
      btnGo
    ]));
    page.appendChild(summary);
    page.appendChild(resultBox);
    body.appendChild(page);
    load(true);
  }

  /* ---------- 门店与分区 ---------- */
  function paintStoreTab() {
    /* 分区管理 */
    const regionBar = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '6px' } });
    state.regions.forEach(r => {
      const n = state.stores.filter(s => s.regionId === r.id).length;
      regionBar.appendChild(h('span', { class: 'row', style: { gap: '4px', alignItems: 'center', margin: '0' } }, [
        tagNode(r.name + ' · ' + n + ' 店', 'tag-blue'),
        h('button', {
          class: 'btn btn-xs', title: '删除分区', onclick: () => confirmDialog({
            title: '删除分区', message: '删除「' + r.name + '」后，该分区下的门店将变为「未分区」，确定继续？', danger: true, okText: '删除',
            onOk: () => { removeRegion(r.id); toast('分区已删除'); paint(); }
          })
        }, '×')
      ]));
    });
    regionBar.appendChild(h('button', {
      class: 'btn btn-sm', onclick: () => {
        const name = inputNode({ placeholder: '分区名称，例如：华南区' });
        const inst = openModal({
          title: '新增门店分区', narrow: true,
          body: fgroup('分区名称', name, null, true),
          footer: [
            h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
            h('button', { class: 'btn btn-primary', onclick: () => { const v = name.value.trim(); if (!v) { toast('请填写分区名称', 'err'); return; } addRegion(v); inst.close(); toast('分区已创建', 'ok'); paint(); } }, '创建')
          ]
        });
      }
    }, '+ 新增分区'));
    body.appendChild(h('div', { class: 'sub-group' }, [h('h4', {}, '门店分区'), regionBar]));

    /* 部门表：总部（虚拟）+ 门店；人数从人员表按部门聚合 */
    const tblBox = h('div', { class: 'tbl-wrap mt10' });
    body.appendChild(h('div', { class: 'sub-group' }, [
      h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } }, [
        h('h4', { style: { margin: 0 } }, '部门（总部 + ' + state.stores.length + ' 家门店）'),
        h('div', { class: 'row', style: { gap: '8px', margin: 0 } }, [
          h('button', {
            class: 'btn btn-sm',
            onclick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true; btn.textContent = '查钉钉…';
              try {
                const r = await Api.syncDingStores({ apply: false });
                const cands = r.candidates || [];
                btn.disabled = false; btn.textContent = '同步钉钉门店';
                if (!cands.length) { toast('钉钉里没有新门店（都已同步）', 'ok'); return; }
                confirmDialog({
                  title: '发现 ' + cands.length + ' 个新门店',
                  message: '钉钉里这些部门平台还没有，点「同步」就会建店并给里面的人建号：\n'
                    + cands.map((c) => '· ' + c.name + '（' + c.city + '）').join('\n'),
                  okText: '同步 ' + cands.length + ' 个',
                  onOk: async () => {
                    const a = await Api.syncDingStores({ apply: true });
                    const st = (a.provision && a.provision.stat) || {};
                    toast('已建 ' + (a.created || []).length + ' 家店，新建号 ' + (st.created || 0) + ' 个', 'ok');
                    paint();
                  },
                });
              } catch (err) {
                btn.disabled = false; btn.textContent = '同步钉钉门店';
                toast(err.message, 'err');
              }
            },
          }, '同步钉钉门店'),
          h('button', { class: 'btn btn-sm btn-primary m2-hide-mobile', onclick: () => openStoreEditor(null, paint) }, '+ 新增门店'),
        ])
      ]),
      tblBox,
      h('div', { class: 'fhint mt10', text: '总部是虚拟部门：总部人员挂它，切到「总部」才有管理视角。门店旧账号已停用，人员统一用手机号登录。' })
    ]));

    const counts = {};
    function renderDeptTable() {
      const head = h('tr', {}, [h('th', {}, '部门'), h('th', {}, '类型'), h('th', {}, '城市'),
        h('th', {}, '负责人'), h('th', {}, '人数'), h('th', {}, '分区'), h('th', {}, '状态'), h('th', {}, '操作')]);
      const hqRow = h('tr', {}, [
        h('td', {}, [h('div', { style: { fontWeight: '700' } }, '总部'),
          h('div', { class: 'fhint', style: { margin: 0 } }, '虚拟部门 · HQ')]),
        h('td', {}, tagNode('总部', 'tag-blue')),
        h('td', {}, '—'),
        h('td', {}, '—'),
        h('td', {}, String(counts.HQ || 0)),
        h('td', {}, '—'),
        h('td', {}, tagNode('正常', 'tag-green')),
        h('td', { class: 'op-cell' }, h('span', { class: 'fhint' }, '不可删'))
      ]);
      const rows = state.stores.map((s) => {
        const regionSel = selectNode([{ v: '', t: '未分区' }].concat(state.regions.map((x) => ({ v: x.id, t: x.name }))), s.regionId || '', {
          style: { width: '120px' },
          onchange: async (e) => { await updateStore(s.id, { regionId: e.target.value || null }); toast('已更新分区'); paint(); },
        });
        return h('tr', { style: s.enabled === false ? { opacity: '.5' } : null }, [
          h('td', {}, [
            h('div', { style: { fontWeight: '700' } }, s.name),
            h('div', { class: 'fhint', style: { margin: 0 } },
              s.id + (s.addr ? ' · ' + s.addr : '') + (s.joinedAt ? ' · 加入 ' + String(s.joinedAt).slice(0, 10) : '')),
          ]),
          h('td', {}, tagNode('门店', 'tag-line')),
          h('td', {}, s.city || '—'),
          h('td', {}, s.mgr || '—'),
          h('td', {}, String(counts[s.id] || 0)),
          h('td', {}, regionSel),
          h('td', {}, s.enabled === false ? tagNode('已停用', 'tag-red') : tagNode('正常', 'tag-green')),
          h('td', { class: 'op-cell' }, rowActions(
            h('button', { class: 'btn btn-xs', onclick: () => openStoreEditor(s, paint) }, '编辑'),
            [
              ['删除门店', () => confirmDialog({
                title: '删除门店', message: '将删除「' + s.name + '」及其全部任务完成记录，不可恢复！确定继续？', danger: true, okText: '确认删除',
                onOk: async () => { await removeStore(s.id); toast('门店已删除'); paint(); },
              }), 'danger'],
            ]
          ))
        ]);
      });
      clear(tblBox);
      tblBox.appendChild(h('table', { class: 'tbl' }, [h('thead', {}, head), h('tbody', {}, [hqRow].concat(rows))]));
    }

    renderDeptTable();   /* 先出表（人数为 0），人数拿到后重画一次 */
    Api.adminPeople({ limit: 1000 }).then((r) => {
      (r.rows || []).forEach((u) => (u.depts || []).forEach((d) => { counts[d] = (counts[d] || 0) + 1; }));
      renderDeptTable();
    }).catch(() => {});
  }

  /* 重置密码：换店长时收回旧密码的唯一手段（账号属于门店，不随人走） */
  function openResetPwd(target, onDone) {
    const pwd = inputNode({ value: '', placeholder: '新密码，至少 6 位' });
    const inst = openModal({
      title: '重置密码 · ' + (target.account || target.name || ''),
      narrow: true,
      body: fgroup('新密码', pwd, '重置后旧密码立即失效，请把新密码告知当前使用人', true),
      footer: [
        h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
        h('button', {
          class: 'btn btn-primary', onclick: async () => {
            const v = pwd.value.trim();
            if (v.length < 6) { toast('新密码至少 6 位', 'err'); return; }
            try {
              const r = await Api.adminResetPwd({ account: target.account }, v);
              toast((r && r.msg) || '密码已重置', 'ok');
              inst.close(); onDone && onDone();
            } catch (e) { toast(e.message, 'err'); }
          }
        }, '确认重置')
      ]
    });
  }

  function openStoreEditor(s, onDone) {
    const isNew = !s;
    s = s || { name: '', city: '', addr: '', mgr: '', phone: '', code: nextStoreCode(), account: '', regionId: '', enabled: true };
    const ref = {
      name: inputNode({ value: s.name, placeholder: '例如：上海五角场万达店' }),
      city: inputNode({ value: s.city, placeholder: '城市' }),
      addr: inputNode({ value: s.addr || '', placeholder: '商场 + 楼层 + 铺位号' }),
      mgr: inputNode({ value: s.mgr || '', placeholder: '店长姓名' }),
      phone: inputNode({ value: s.phone || '', placeholder: '联系电话' }),
      /* 加入日期：留空 = 从任务起始就算（老店保持原样）；填了 = 之前的期次不算应完成 */
      joinedAt: h('input', { class: 'inp', type: 'date', value: (s.joinedAt || '').slice(0, 10) })
    };
    const regionSel = selectNode([{ v: '', t: '未分区' }].concat(state.regions.map(x => ({ v: x.id, t: x.name }))), s.regionId || '');
    const inst = openModal({
      title: isNew ? '新增门店' : '编辑门店',
      body: h('div', { class: 'fgrid c2' }, [
        fgroup('门店名称', ref.name, null, true),
        fgroup('城市', ref.city, null, true),
        fgroup('详细地址', ref.addr),
        fgroup('店长', ref.mgr, null, true),
        fgroup('联系电话', ref.phone),
        fgroup('所属分区', regionSel),
        fgroup('加入日期', ref.joinedAt, '新店填上线日期，之前的历史期次不算「应完成」；老店留空')
      ]),
      footer: [
        h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
        h('button', {
          class: 'btn btn-primary', onclick: async () => {
            if (!ref.name.value.trim() || !ref.city.value.trim() || !ref.mgr.value.trim()) { toast('请填写门店名称 / 城市 / 店长', 'err'); return; }
            /* 门店不再有登录账号：内部编号当 account 占位，登录一律走人员手机号 */
            const account = s.account || s.code || ('dept' + Date.now());
            const dup = state.stores.find(x => (x.account || x.code) === account && x.id !== s.id);
            if (dup) { toast('门店编号冲突：' + account + '，请重试', 'err'); return; }
            const patch = {
              name: ref.name.value.trim(), city: ref.city.value.trim(), addr: ref.addr.value.trim(),
              mgr: ref.mgr.value.trim(), phone: ref.phone.value.trim(),
              account, pwd: '',
              regionId: regionSel.value || null,
              joinedAt: ref.joinedAt.value || ''
            };
            try {
              if (isNew) { await addStore(patch); toast('门店已创建，账号 ' + account, 'ok'); }
              else { await updateStore(s.id, patch); toast('门店信息已更新', 'ok'); }
              inst.close(); onDone && onDone();
            } catch (err) { toast(err.message, 'err'); }
          }
        }, isNew ? '创建门店' : '保存修改')
      ]
    });
  }

  /* ---------- 人员（手机号即账号） ----------
     2026-11-30：门店侧的人由钉钉同步自动建号，这里只做两件事：
     看名单、改角色/开关。角色一改立即生效（服务端每次请求回库读角色）。 */
  function paintStaffTabLegacy() {
    const f = { store: '', role: '', enabled: false, q: '' };
    const info = h('span', { class: 'stf-cnt' }, '加载中…');
    const tblBox = h('div', { class: 'tbl-wrap mt10' });
    const storeName = {};
    (state.stores || []).forEach(s => { storeName[s.id] = s.name; });

    /* 筛选条：选择器只占自己的宽度，角色用 chip（选项少，点一下比拉下拉快） */
    const storeSel = selectNode([{ v: '', t: '全部门店' }].concat(
      (state.stores || []).map(s => ({ v: s.id, t: s.name }))), '', { 'aria-label': '按门店筛选' });
    storeSel.addEventListener('change', () => { f.store = storeSel.value; load(); });

    const roleWrap = h('div', { class: 'row', style: { gap: '6px', margin: '0' } });
    function paintRoles() {
      clear(roleWrap);
      [['', '全部角色'], ['店长', '店长'], ['管理组', '管理组'], ['员工', '员工']].forEach(([v, t]) => {
        roleWrap.appendChild(h('div', {
          class: 'tab stf-chip' + (f.role === v ? ' active' : ''),
          onclick: () => { f.role = v; paintRoles(); load(); }
        }, t));
      });
    }
    paintRoles();

    const qInput = h('input', { class: 'input stf-q', placeholder: '搜姓名或手机号', 'aria-label': '搜索姓名或手机号' });
    let qTimer = null;
    qInput.addEventListener('input', () => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => { f.q = qInput.value.trim(); load(); }, 250);
    });

    const onChip = h('div', {
      class: 'tab stf-chip' + (f.enabled ? ' active' : ''),
      onclick: () => {
        f.enabled = !f.enabled;
        onChip.classList.toggle('active', f.enabled);
        load();
      }
    }, '只看可登录');

    const bar = h('div', { class: 'stf-bar' }, [storeSel, roleWrap, qInput, onChip, info]);

    body.appendChild(h('div', { class: 'sub-group' }, [
      h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } }, [
        h('h4', { style: { margin: 0 } }, '员工'),
        h('button', {
          class: 'btn btn-sm',
          onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true; btn.textContent = '同步中…';
            try {
              const r = await Api.dingRefresh();
              const s = (r.provision && r.provision.stat) || {};
              toast('同步完成：新增 ' + (s.created || 0) + ' · 更新 ' + (s.updated || 0)
                + ' · 离职停用 ' + ((r.offboarded && r.offboarded.changes) || 0));
              load();
            } catch (err) { toast(err.message, 'err'); }
            btn.disabled = false; btn.textContent = '同步钉钉';
          }
        }, '同步钉钉')
      ]),
      h('div', { class: 'fhint', style: { margin: '4px 0 0' },
        text: '手机号即登录账号，初始密码统一；改角色立即生效，停用后该手机号登录不了。' }),
      bar, tblBox
    ]));

    async function load() {
      info.textContent = '加载中…';
      try {
        const r = await Api.staffList({ store: f.store, role: f.role, enabled: f.enabled ? '1' : '', q: f.q });
        render(r.rows || []);
      } catch (e) {
        clear(tblBox);
        info.textContent = '加载失败：' + e.message;
      }
    }

    function render(rows) {
      info.textContent = '共 ' + rows.length + ' 人';
      if (!rows.length) {
        clear(tblBox);
        tblBox.appendChild(h('div', { class: 'fhint', text: '没有符合条件的人。' }));
        return;
      }
      const trs = rows.map(u => {
        const rolePick = selectNode([{ v: '店长', t: '店长' }, { v: '管理组', t: '管理组' }, { v: '员工', t: '员工' }], u.role);
        rolePick.setAttribute('aria-label', u.name + ' 的角色');
        rolePick.style.width = '96px';
        rolePick.addEventListener('change', async () => {
          try {
            await Api.staffRole(u.id, rolePick.value, u.enabled ? 1 : 0);
            toast(u.name + ' → ' + rolePick.value, 'ok');
            load();
          } catch (e) { toast(e.message, 'err'); load(); }
        });
        return h('tr', { 'data-staff-id': u.id, style: u.enabled ? null : { opacity: '.55' } }, [
          h('td', {}, [h('div', { style: { fontWeight: '700' } }, u.name),
            h('div', { class: 'fhint', style: { margin: 0 } }, u.title || '—')]),
          h('td', {}, u.mobile || '—'),
          h('td', {}, storeName[u.store_id] || u.store_id || '—'),
          h('td', {}, rolePick),
          h('td', {}, u.enabled ? tagNode('可登录', 'tag-green') : tagNode('停用', 'tag-red')),
          h('td', { class: 'op-cell' }, h('button', {
            class: 'btn btn-xs',
            onclick: () => confirmDialog({
              title: (u.enabled ? '停用' : '启用') + '人员',
              message: (u.enabled ? '停用后「' + u.name + '」的手机号将无法登录。' : '启用后「' + u.name + '」可用手机号 + 初始密码登录。'),
              danger: !!u.enabled,
              okText: u.enabled ? '停用' : '启用',
              onOk: async () => {
                await Api.staffRole(u.id, u.role, u.enabled ? 0 : 1);
                toast('已' + (u.enabled ? '停用' : '启用'));
                load();
              }
            })
          }, u.enabled ? '停用' : '启用'))
        ]);
      });
      clear(tblBox);
      tblBox.appendChild(h('table', { class: 'tbl' }, [
        h('thead', {}, h('tr', {}, [
          h('th', {}, '姓名 / 职务'), h('th', {}, '手机号'), h('th', {}, '门店'),
          h('th', {}, '角色'), h('th', {}, '状态'), h('th', {}, '操作')
        ])),
        h('tbody', {}, trs)
      ]));
    }

    load();
  }

  /* ---------- 人员（手机号即账号 / 多部门 / 档位）2026-12-11 ----------
     一个人一个账号，可挂多个部门；档位决定能干什么，部门决定能看哪家店。 */
  const PERSON_TIERS = ['店长', '管理组', '技术', '店员', '总部'];

  /* 重置某个人的人员账号密码（管理员用；登录账号 = 手机号） */
  function openResetPersonPwd(row) {
    const pwd = inputNode({ value: '', placeholder: '新密码，至少 6 位；留空用初始密码 Cwsj123456' });
    const inst = openModal({
      title: '重置密码 · ' + row.name,
      sub: '账号 ' + (row.mobile || ''),
      narrow: true,
      body: fgroup('新密码', pwd, '重置后旧密码立即失效，把这串密码告诉本人'),
      footer: [
        h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
        h('button', {
          class: 'btn btn-primary',
          onclick: async () => {
            const v = pwd.value.trim() || 'Cwsj123456';
            if (v.length < 6) { toast('新密码至少 6 位', 'err'); return; }
            try {
              const r = await Api.adminResetPwd({ id: row.id }, v);
              toast((r && r.msg) || '密码已重置', 'ok');
              inst.close();
            } catch (e) { toast(e.message, 'err'); }
          },
        }, '确认重置'),
      ],
    });
  }

  function openPersonEditor(row, opts, onDone) {
    const isNew = !row;
    const src = row || { name: '', mobile: '', depts: ['HQ'], tier: '店员', position: '', enabled: true };
    const nameI = inputNode({ value: src.name || '', placeholder: '姓名' });
    const mobileI = inputNode({ value: src.mobile || '', placeholder: '11 位手机号（登录账号）' });
    const posI = inputNode({ value: src.position || '', placeholder: '职位，例如 运营总监 / 店助 / 游乐教练' });
    const tierSel = selectNode(PERSON_TIERS.map((t) => ({ v: t, t })), src.tier || '店员');
    const onI = h('input', { type: 'checkbox' });
    onI.checked = src.enabled !== false;
    const adminI = h('input', { type: 'checkbox' });
    adminI.checked = !!src.admin;
    const commitI = h('input', { type: 'checkbox' });
    commitI.checked = !!src.committee;
    const noNotifyI = h('input', { type: 'checkbox' });
    noNotifyI.checked = !!src.noNotify;
    const picked = new Set((src.depts || []).slice());
    const hqDeptOpts = (Array.isArray(opts.hqDepts) && opts.hqDepts.length
      ? opts.hqDepts
      : ['总部'].concat(state.departments || [])).filter((d, i, a) => d && a.indexOf(d) === i);
    if (src.hqDept && hqDeptOpts.indexOf(src.hqDept) < 0) hqDeptOpts.push(src.hqDept);
    const hqDeptSel = selectNode(hqDeptOpts.map((d) => ({ v: d, t: d })), src.hqDept || '总部');
    const hqDeptField = fgroup('总部部门', hqDeptSel, null, false);
    const deptBox = h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px 16px', maxHeight: '200px', overflow: 'auto', padding: '4px 0' } });
    function syncHqDept() { hqDeptField.style.display = picked.has('HQ') ? '' : 'none'; }
    (opts.depts || []).forEach((d) => {
      const cb = h('input', { type: 'checkbox' });
      cb.checked = picked.has(d.id);
      cb.addEventListener('change', () => { if (cb.checked) picked.add(d.id); else picked.delete(d.id); syncHqDept(); });
      deptBox.appendChild(h('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontWeight: '400' } }, [cb, d.name]));
    });
    syncHqDept();

    const inst = openModal({
      title: isNew ? '新增人员' : '编辑人员',
      body: h('div', {}, [
        h('div', { class: 'fgrid c2' }, [
          fgroup('姓名', nameI, null, true),
          fgroup('手机号（账号）', mobileI, null, true),
          fgroup('职位', posI, null, true),
          fgroup('权限档位', tierSel, null, true),
          fgroup('可登录', h('label', { class: 'switch' }, [onI, h('span', { text: '允许用手机号登录' })]))
        ]),
        h('div', { class: 'fgroup' }, [
          h('label', {}, ['总部身份（只有挂「总部」部门时生效）']),
          h('label', { class: 'switch' }, [adminI, h('span', { text: '管理员（可进管理员后台、维护人员与部门）' })]),
          h('label', { class: 'switch', style: { marginTop: '6px' } }, [commitI, h('span', { text: '管委会（可评估提需、派发）' })]),
          hqDeptField
        ]),
        h('div', { class: 'fgroup' }, [
          h('label', {}, ['钉钉提醒']),
          h('label', { class: 'switch' }, [noNotifyI, h('span', { text: '不接收钉钉提醒（站内消息照常，仍可钉钉登录）' })])
        ]),
        h('div', { class: 'fgroup' }, [
          h('label', {}, ['部门（可多选，第一个门店为主归属）']),
          deptBox,
          h('div', { class: 'fhint', style: { marginTop: '6px' }, text: '挂「总部」＝能切到总部视角（管理员才有后台权限）；挂门店＝门店视角。' })
        ])
      ]),
      footer: [
        isNew ? null : h('button', {
          class: 'btn btn-danger',
          style: { marginRight: 'auto' },
          onclick: () => confirmDialog({
            title: '删除人员',
            message: '确定删除「' + src.name + '」？删除后这个手机号不能再登录，历史记录保留；'
              + '如果这个人是从钉钉同步来的，下次同步会把他重新建回来。',
            danger: true, okText: '删除',
            onOk: async () => {
              try {
                await Api.adminPeopleDelete(row.id);
                toast('已删除 ' + src.name, 'ok');
                inst.close(); onDone && onDone();
              } catch (e) { toast(e.message, 'err'); }
            },
          }),
        }, '删除'),
        isNew ? null : h('button', {
          class: 'btn',
          style: { marginRight: '8px' },
          onclick: () => openResetPersonPwd(src),
        }, '重置密码'),
        h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
        h('button', {
          class: 'btn btn-primary',
          onclick: async (e) => {
            const btn = e.currentTarget;
            const payload = {
              name: nameI.value.trim(), mobile: mobileI.value.trim(), position: posI.value.trim(),
              depts: Array.from(picked), tier: tierSel.value, enabled: onI.checked ? 1 : 0,
              admin: adminI.checked, committee: commitI.checked, noNotify: noNotifyI.checked,
            };
            if (picked.has('HQ')) payload.hqDept = hqDeptSel.value;
            if (!payload.name) { toast('请填姓名', 'err'); return; }
            if (!/^1\d{10}$/.test(payload.mobile)) { toast('手机号要 11 位', 'err'); return; }
            if (!payload.depts.length) { toast('至少选一个部门', 'err'); return; }
            btn.disabled = true;
            try {
              if (isNew) await Api.adminPeopleCreate(payload);
              else await Api.adminPeoplePatch(row.id, payload);
              toast(isNew ? '已新增' : '已保存', 'ok');
              inst.close(); onDone && onDone();
            } catch (err) { toast(err.message, 'err'); }
            btn.disabled = false;
          }
        }, isNew ? '新增' : '保存')
      ]
    });
  }

  function paintStaffTab() {
    const f = { dept: '', position: '', enabled: false, q: '' };
    const info = h('span', { class: 'stf-cnt' }, '加载中…');
    const tblBox = h('div', { class: 'tbl-wrap mt10' });
    let OPT = { depts: [{ id: 'HQ', name: '总部' }], tiers: PERSON_TIERS, hqDepts: ['总部'].concat(state.departments || []) };
    /* 部门名优先用门店表兜底：选项还没加载完也不会显示成 ST01 */
    const storeNameOf = {};
    (state.stores || []).forEach((s) => { storeNameOf[s.id] = s.name; });
    const deptName = (id) => {
      if (id === 'HQ') return '总部';
      const d = (OPT.depts || []).find((x) => x.id === id);
      return (d && d.name) || storeNameOf[id] || id;
    };

    /* 筛选：部门用 chips（南昌一店 / 南昌二店 …），职位用下拉（店长 / 管理组 …） */
    const deptChips = h('div', { class: 'row', style: { gap: '6px', margin: '0', flexWrap: 'wrap' } });
    function paintDeptChips() {
      clear(deptChips);
      [['', '全部部门']].concat((OPT.depts || []).map((d) => [d.id, d.name])).forEach(([v, t]) => {
        deptChips.appendChild(h('div', {
          class: 'tab stf-chip' + (f.dept === v ? ' active' : ''),
          onclick: () => { f.dept = v; paintDeptChips(); load(); },
        }, t));
      });
    }
    paintDeptChips();

    /* 职位下拉：候选来自库里已经出现的具体职位（运营总监 / 店助 / 游乐教练 …） */
    const posSel = selectNode([{ v: '', t: '全部职位' }], '');
    posSel.setAttribute('aria-label', '按职位筛选');
    function paintPosSel() {
      clear(posSel);
      posSel.appendChild(h('option', { value: '' }, '全部职位'));
      ((OPT.positions || PERSON_TIERS) || []).forEach((p) => posSel.appendChild(h('option', { value: p }, p)));
      posSel.value = f.position || '';
    }
    paintPosSel();
    posSel.addEventListener('change', () => { f.position = posSel.value; load(); });

    const qInput = h('input', { class: 'input stf-q', placeholder: '搜姓名或手机号' });
    let qTimer = null;
    qInput.addEventListener('input', () => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => { f.q = qInput.value.trim(); load(); }, 250);
    });
    const onChip = h('div', {
      class: 'tab stf-chip' + (f.enabled ? ' active' : ''),
      onclick: () => { f.enabled = !f.enabled; onChip.classList.toggle('active', f.enabled); load(); },
    }, '只看可登录');

    body.appendChild(h('div', {}, [
      h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } }, [
        h('h4', { style: { margin: 0 } }, '人员'),
        h('div', { class: 'row', style: { gap: '8px', margin: 0 } }, [
          h('button', { class: 'btn btn-sm btn-primary', onclick: () => openPersonEditor(null, OPT, load) }, '+ 新增人员'),
          h('button', {
            class: 'btn btn-sm',
            onclick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true; btn.textContent = '同步中…';
              try {
                const r = await Api.dingRefresh();
                const s = (r.provision && r.provision.stat) || {};
                toast('同步完成：新增 ' + (s.created || 0) + ' · 更新 ' + (s.updated || 0));
                load();
              } catch (err) { toast(err.message, 'err'); }
              btn.disabled = false; btn.textContent = '同步钉钉';
            },
          }, '同步钉钉')
        ])
      ]),
      h('div', { class: 'fhint', style: { margin: '4px 0 0' }, text: '一个人一个账号（手机号），可挂多个部门；职位决定能干什么，部门决定能看哪家店。' }),
      h('div', { class: 'stf-bar' }, [deptChips, posSel, qInput, onChip, info]),
      tblBox
    ]));

    async function load() {
      info.textContent = '加载中…';
      try {
        const r = await Api.adminPeople({ dept: f.dept, position: f.position, enabled: f.enabled ? '1' : '', q: f.q });
        render(r.rows || []);
      } catch (e) { clear(tblBox); info.textContent = '加载失败：' + e.message; }
    }

    function render(rows) {
      info.textContent = '共 ' + rows.length + ' 人';
      if (!rows.length) { clear(tblBox); tblBox.appendChild(h('div', { class: 'fhint', text: '没有符合条件的人。' })); return; }
      const trs = rows.map((u) => h('tr', { style: u.enabled ? null : { opacity: '.55' } }, [
        h('td', {}, h('div', { style: { fontWeight: '700' } }, u.name)),
        h('td', {}, u.mobile || '—'),
        h('td', {}, (u.depts || []).map(deptName).join(' / ') || '—'),
        h('td', {}, u.position || u.title || '—'),
        h('td', {}, u.enabled ? tagNode('可登录', 'tag-green') : tagNode('停用', 'tag-red')),
        h('td', { class: 'op-cell' }, [
          h('button', { class: 'btn btn-xs', onclick: () => openPersonEditor(u, OPT, load) }, '编辑'),
          h('button', {
            class: 'btn btn-xs',
            onclick: () => confirmDialog({
              title: (u.enabled ? '停用' : '启用') + '人员',
              message: (u.enabled ? '停用后「' + u.name + '」的手机号将无法登录。' : '启用后「' + u.name + '」可用手机号登录。'),
              danger: !!u.enabled, okText: u.enabled ? '停用' : '启用',
              onOk: async () => {
                try {
                  await Api.adminPeoplePatch(u.id, { enabled: u.enabled ? 0 : 1 });
                  toast('已' + (u.enabled ? '停用' : '启用'));
                  load();
                } catch (err) { toast((u.enabled ? '停用' : '启用') + '失败：' + (err && err.message ? err.message : '请重试'), 'err'); }
              },
            })
          }, u.enabled ? '停用' : '启用')
        ])
      ]));
      clear(tblBox);
      tblBox.appendChild(h('table', { class: 'tbl' }, [
        h('thead', {}, h('tr', {}, [h('th', {}, '姓名'), h('th', {}, '手机号'), h('th', {}, '部门'),
          h('th', {}, '职位'), h('th', {}, '状态'), h('th', {}, '操作')])),
        h('tbody', {}, trs)
      ]));
    }

    Api.adminPeopleOptions().then((r) => {
      OPT = r;
      paintDeptChips();
      paintPosSel();
      load();          /* 选项到位后重渲染一遍，部门列才会是店名而不是 STxx */
    }).catch(() => {});

    load();
  }


  paint();
  wrap.appendChild(tabsBar); wrap.appendChild(body);
  window.__pageRefresh = paint;
  return wrap;
}

/* ---------------- 管理公司路由表 ---------------- */
const PAGE_HQ = {
  workbench: () => pageWorkbench(),
  'hq-demands': () => pageHqDemands(),
  more: () => pageMore(),
  'hq-tasks': () => pageHqTasks(),
  'hq-board': () => pageHqBoard(),
  'hq-excuses': () => pageHqExcuses(),
  'hq-contacts': () => pageContacts(),
  'hq-stats': () => pageHqStats(),
  'admin': () => pageAdmin()
};

