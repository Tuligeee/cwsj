/* =========================================================
   view-store.js — 共享组件 + 门店端页面
   ========================================================= */

const STATUS_META = {
  normal: { cls: '', label: '进行中', tag: 'tag-gray', cd: 'cd-normal' },
  due: { cls: 'st-due', label: '即将到期', tag: 'tag-yellow', cd: 'cd-due' },
  overdue: { cls: 'st-overdue', label: '已逾期', tag: 'tag-red', cd: 'cd-over' },
  rejected: { cls: 'st-overdue', label: '待重做', tag: 'tag-red', cd: 'cd-over' },
  done: { cls: 'st-done', label: '已完成', tag: 'tag-green', cd: 'cd-done' },
  /* 逾期完成不是「按时完成」：用警示色，待审批/驳回时更不能显示成绿色已完成。 */
  late: { cls: 'st-due', label: '逾期完成', tag: 'tag-yellow', cd: 'cd-due' },
  na: { cls: '', label: '不适用', tag: 'tag-gray', cd: 'cd-normal' }
};
const PRIORITY_TIP = { 1: '低', 2: '较低', 3: '一般', 4: '重要', 5: '非常重要' };
function redoExpired(v) {
  return !!(v && v.needRedo && v.redoDue && Date.now() > new Date(v.redoDue).getTime());
}

/* =========================================================
   任务卡片
   ========================================================= */
function renderTaskCard(item, opts) {
  opts = opts || {};
  const t = item.task;
  const m = Object.assign({}, item.later
    ? { cls: '', label: (String(t.showFrom || '') + ' 开始'), tag: 'tag-gray', cd: 'cd-normal' }
    : (item.notStarted ? { cls: '', label: '待生效', tag: 'tag-gray', cd: 'cd-normal' } : (STATUS_META[item.status] || STATUS_META.normal)));
  /* 判定后：需要重做的统一显示「待重做」；已定案（不要求重做，含每日任务）显示「未完成」 */
  const _v0 = item.rec ? openVerdict(item.rec) : null;
  if (_v0) {
    m.label = _v0.needRedo ? '待重做' : '未完成';
    m.tag = _v0.needRedo ? 'tag-red' : 'tag-gray';
    m.cls = 'st-overdue';
  }
  /* 待审批仍按逾期：标题上给明确状态，避免「逾期完成」被误读成已经没事。 */
  if (!_v0 && item.rec && isExcusePending(item.rec)) { m.label = '逾期待审批'; m.tag = 'tag-yellow'; }
  /* 整卡可点进详情（2026-11-06）：取消底部「详情」按钮 */
  const card = h('div', {
    class: 'task-card ' + m.cls, dataset: { taskId: t.id || '' },
    style: { cursor: 'pointer' },
    onclick: (ev) => { if (ev.target.closest('a,button,img')) return; openTaskDetail(item, opts); }
  });

  /* 头部 */
  const meta = h('div', { class: 'tc-meta' }, [
    tagNode(CYCLE_LABEL[t.cycle], CYCLE_TAG[t.cycle]),
    h('span', {}, cycleDesc(t)),
    h('span', { class: 'sep' }, '·'),
    h('span', {}, t.dept + ' · ' + t.creatorName + ' 发布'),
    h('span', { class: 'sep' }, '·'),
    h('span', {}, '重要程度'),
    starsNode(t.priority)
  ]);
  if (opts.showStore) {
    const s = getStore(opts.storeId);
    meta.appendChild(h('span', { class: 'sep' }, '·'));
    meta.appendChild(h('span', { style: { fontWeight:'700', color: 'var(--text-2)' } }, '受派门店：' + (s ? s.name : '—')));
  }
  card.appendChild(h('div', { class: 'tc-head' }, [
    h('div', { style: { flex: '1', minWidth: '0' } }, [
      h('div', { class: 'tc-title', text: t.title }),
      meta
    ]),
    h('div', { class: 'tc-right' }, [tagNode(m.label, m.tag)])
  ]));

  /* 正文 */
  if (t.content) card.appendChild(h('div', { class: 'tc-body', text: t.content }));
  const tImg = thumbsNode(t.images);
  if (tImg) card.appendChild(h('div', {}, [h('div', { class: 'fhint', style: { marginTop: '9px', marginBottom: '0' }, text: '任务附件图片' }), tImg]));
  const tLink = linksNode(t.links);
  if (tLink) card.appendChild(tLink);

  /* 完成反馈 */
  if (item.rec) {
    const r = item.rec;
    const box = h('div', { class: 'done-box' + (isEffectivelyLate(r, item.due) ? ' is-late' : '') }, [
      h('div', { class: 'db-t' }, [
        h('span', {}, '✓ 门店已提交（' + (r.by || '') + '）'),
        h('span', { style: { fontWeight: '400' } }, ymdhm(r.doneAt) + ' · ' + timelinessLabel(r, item.due))
      ]),
      r.text ? h('div', { class: 'db-c', text: r.text }) : null
    ]);
    const ri = mediaNode(r.images, r.videos);
    if (ri) box.appendChild(ri);
    const rl = linksNode(r.links);
    if (rl) box.appendChild(rl);
    card.appendChild(box);
  } else if (item.status === 'overdue') {
    card.appendChild(h('div', {
      class: 'done-box', style: { background: 'var(--danger-bg)', color: 'var(--danger-tx)' },
      text: '该任务已超过截止时间且未提交，系统已记录逾期。请尽快补交并说明原因。'
    }));
  }

  /* 底部 */
  const firstDue = item.notStarted ? firstDueAfter(t) : null;
  const theVerdict = item.rec ? openVerdict(item.rec) : null;
  const hasAnyVerdict = !!(item.rec && Array.isArray(item.rec.verdicts) && item.rec.verdicts.length);
  const cd = h('span', { class: 'countdown ' + m.cd },
    theVerdict
      ? (theVerdict.needRedo && theVerdict.redoDue
        ? (redoExpired(theVerdict)
          ? ('重做已超时（截止 ' + ymdhm(new Date(theVerdict.redoDue)) + '）')
          : ('判定不合格 · 请于 ' + ymdhm(new Date(theVerdict.redoDue)) + ' 前重做并重新提交'))
        : '发布人已判定不合格，本次不要求重做')
      : (item.later
        ? (String(t.showFrom || '') + ' 开始显示 · 今日截止 ' + ymdhm(item.due))
        : (item.notStarted
          ? ('生效 ' + (t.startDate || '—') + (firstDue ? ' · 首次到期 ' + ymdhm(firstDue) : ''))
          : (item.rec ? ('完成于 ' + ymdhm(item.rec.doneAt)) : (ymdhm(item.due) + ' · ' + countdown(item.due))))));
  const footLeft = h('div', { class: 'row' }, [
    h('span', { class: 'fhint', style: { margin: '0' }, text: item.notStarted ? '本期状态：' : (theVerdict ? '当前状态：' : (t.cycle === 'daily' ? '今日截止：' : (t.cycle === 'once' ? '截止时间：' : '本期截止：'))) }),
    cd
  ]);
  const btns = h('div', { class: 'row' });
  /* 人员身份里也可能有只能看不能交的（服务端没给 submit cap）：
     卡片照常渲染，但不给提交/撤销按钮，避免点开才报 403 */
  if (opts.mode === 'store' && opts.canSubmit !== false) {
    if (item.rec) {
      /* 判定已定案（不要求重做，含所有每日任务）→ 本期不再给提交入口：
         每日任务按规则不给重做，其它任务判了"不要求重做"就是结论，也不再开放提交 */
      if (!theVerdict || (theVerdict.needRedo && !redoExpired(theVerdict))) {
        btns.appendChild(h('button', {
          class: theVerdict ? 'btn btn-sm btn-primary' : 'btn btn-sm',
          onclick: () => openDoneModal(item, opts.onDone)
        }, theVerdict ? '重做并重新提交' : '修改提交'));
      }
      /* 被判定的提交不允许撤销（否则一击撤销就能抹掉警告）；已结案的历史判定也保留 */
      if (!theVerdict && !hasAnyVerdict) btns.appendChild(h('button', {
        class: 'btn btn-sm btn-ghost', onclick: () => confirmDialog({
          title: '撤销提交', message: '撤销后该任务回到「未完成」状态，会重新进入逾期/临期统计。确定继续？',
          danger: true, okText: '确定撤销',
          onOk: async () => {
            try { await revokeDone(t.id, me.id, item.key); toast('已撤销提交'); opts.onDone && opts.onDone(); }
            catch (e) { toast('撤销失败：' + e.message, 'err'); }
          }
        })
      }, '撤销'));
    } else if (!item.notStarted && !item.later) {
      btns.appendChild(h('button', { class: 'btn btn-sm btn-primary', onclick: () => openDoneModal(item, opts.onDone) }, '提交完成'));
    }
  }
  btns.addEventListener('click', (ev) => ev.stopPropagation());
  card.appendChild(h('div', { class: 'tc-foot' }, [footLeft, btns]));
  return card;
}

/* ---------------- 提交完成弹窗 ---------------- */
function openDoneModal(item, onDone) {
  const t = item.task;
  /* 2026-11-13：「修改提交」原来开的是空表单，一点保存就把上一次的说明和图片整条覆盖成空
     （苏州一店 17:48 交的 20 张图，21:39 再交一次后变成 0 张）→ 编辑必须回填 */
  const editing = item.rec || null;
  const text = textareaNode({ placeholder: '填写完成情况说明，例如：已完成全部 3 台机器自检，2 号机出卡偶发延迟已报修。', rows: '4' });
  if (editing && editing.text) text.value = editing.text;
  const images = (editing && Array.isArray(editing.images)) ? editing.images.slice() : [];
  const videos = (editing && Array.isArray(editing.videos)) ? editing.videos.slice() : [];
  const links = (editing && Array.isArray(editing.links))
    ? editing.links.map(l => ({ title: l.title || '', url: l.url || '' }))
    : [];
  /* 图片和视频共用同一个媒体区：一个格子阵列，图片在前、视频在后 */
  const up = imgUploader(images, null, 30, videos);
  const le = linkEditor(links, null);
  const requireImg = (t.priority >= 4);
  /* 逾期才出现「延期原因」：填了 → 交任务发布人审批；不填 → 普通逾期提交。
     编辑旧记录时，若上一版已有申请则把理由带回来；再次保存＝新的提交版本，旧结论不沿用。 */
  const prevExcuse = editing ? excuseLatest(editing) : null;
  const willBeLate = item.status === 'overdue'
    || (editing ? isActuallyLate(editing, item.due) : false)
    || Date.now() > new Date(item.due).getTime() + 60000;
  let excuse = null;
  let excuseGroup = null;
  if (willBeLate) {
    const idBase = 'excuse-' + String(t.id || 'task').replace(/[^a-zA-Z0-9_-]/g, '') + '-' + Date.now().toString(36);
    const excuseId = idBase + '-reason';
    const hintId = idBase + '-hint';
    excuse = textareaNode({
      id: excuseId, class: 'textarea excuse-reason-input', rows: '3', maxlength: '500',
      'aria-describedby': hintId,
      placeholder: '选填。例如：总部资料晚到、系统故障、突发情况等，请说明造成本次推迟的具体原因。'
    });
    if (prevExcuse && prevExcuse.reason) excuse.value = prevExcuse.reason;
    const excuseHint = !prevExcuse
      ? '填了交发布人审批：通过按正常提交计；待审批或驳回仍按逾期。不填则直接按逾期提交。'
      : prevExcuse.status === 'pending'
        ? '等待发布人审批，期间仍按逾期计。修改并保存会重新提交审批。'
        : prevExcuse.status === 'approved'
          ? '发布人已批准上一版；再次保存会撤销原批准，需发布人重新审批。'
          : prevExcuse.status === 'rejected'
            ? '上次申请已被驳回。保留原因并保存会重新申请；清空原因则按普通逾期提交。'
            : '本次保存后会重新提交发布人审批；待审批期间仍按逾期计。';
    excuseGroup = h('div', { class: 'fgroup' }, [
      h('label', { for: excuseId }, '延期原因（选填）'),
      excuse,
      h('div', { class: 'fhint excuse-hint', id: hintId, text: excuseHint }),
    ]);
  }

  const inst = openModal({
    title: editing ? '修改提交内容' : '提交任务完成情况',
    sub: t.title + '　|　' + cycleDesc(t),
    body: h('div', {}, [
      h('div', {
        class: 'done-box', style: { background: 'var(--panel-2)', color: 'var(--text-2)', marginBottom: '16px' }
      }, [
        h('div', { class: 'db-t' }, [
          h('span', { text: CYCLE_LABEL[t.cycle] + ' · ' + t.dept }),
          h('span', { style: { fontWeight: '400' }, text: '截止 ' + ymdhm(item.due) })
        ]),
        h('div', { class: 'db-c' }, t.content || '（无详细说明）')
      ]),
      fgroup('完成说明', text, null, true),
      excuseGroup,
      fgroup('图片 / 视频凭证', up, requireImg ? '该任务重要程度 ' + t.priority + ' 星，建议上传现场照片或视频' : null),
      fgroup('相关链接（可选）', le, '可填写报表、工单、在线文档等链接'),
      editing ? h('div', { class: 'fhint', style: { margin: '6px 0 0' }, text: '本次是对 ' + ymdhm(editing.doneAt) + ' 那次提交的修改，原有说明、图片和视频已带出，删掉的内容不会保留' }) : null
    ]),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-primary', onclick: async () => {
          const txt = text.value.trim();
          if (!txt) { toast('请填写完成说明', 'err'); return; }
          if (up.__mediaBusy && up.__mediaBusy()) {
            toast('还有图片/视频未上传完成或失败，请处理后再提交', 'err');
            return;
          }
          const excuseText = excuse ? String(excuse.value || '').trim() : '';
          if (excuse && excuseText.length > 500) {
            toast('延期原因最多 500 字（当前 ' + excuseText.length + ' 字）', 'err');
            excuse.focus();
            return;
          }
          try {
            const payload = { text: txt, images: images.slice(), links: links.filter(l => l.url), videos: videos.slice() };
            /* 不在逾期表单里就不带这个字段；逾期表单里显式发送（空串 = 不申请/撤回旧批准）。 */
            if (excuse) payload.excuseReason = excuseText;
            const savedRec = await submitDone(t.id, me.id, item.key, payload);
            inst.close();
            if (savedRec && isExcusePending(savedRec)) {
              toast((editing ? '已保存并重新提交审批' : '提交成功，等待发布人审批') + '（待审批期间仍按逾期计）', 'ok');
            } else if (savedRec && isEffectivelyLate(savedRec, item.due)) {
              toast((editing ? '已保存修改' : '提交成功') + '（本次按逾期提交计）', 'ok');
            } else {
              toast(editing ? '已保存修改' : ('提交成功' + (item.status === 'overdue' ? '（本次为逾期补交）' : '')), 'ok');
            }
            onDone && onDone();
          } catch (e) {
            /* 提交失败绝不关弹窗：内容要留在页面上，让人能重试 */
            toast('提交失败：' + e.message + '（内容仍在本页）', 'err');
          }
        }
      }, editing ? '保存修改' : (item.status === 'overdue' ? '逾期补交' : '提交完成'))
    ]
  });
}

/* ---------------- 任务详情 ---------------- */
function openTaskDetail(item, opts) {
  const t = item.task;
  /* 门店端：只看自己 —— 顶部本期状态，底部我的提交记录；总部端：保持原来的受派门店明细 */
  if (isStoreSide()) {
    /* 记录按需拉：先补这个任务的历史再开详情，失败也照开（用已有数据） */
    return ensureTaskRecords(t.id).then(
      function () { openStoreTaskDetail(t, item); },
      function () { openStoreTaskDetail(t, item); });
  }
  const p = taskProgress(t);
  const st = t.storeIds.map(sid => {
    const i = p.cells.find(c => c.storeId === sid);
    return { store: getStore(sid), status: i ? i.status : 'na', cell: i || null };
  });
  const body = h('div', {}, [
    h('dl', { class: 'dl' }, [
      h('dt', {}, '任务类型'), h('dd', {}, tagNode(CYCLE_LABEL[t.cycle], CYCLE_TAG[t.cycle])),
      h('dt', {}, '截止规则'), h('dd', {}, cycleDesc(t)),
      h('dt', {}, '重要程度'), h('dd', {}, h('span', { class: 'row' }, [starsNode(t.priority, true), h('span', { class: 'fhint', style: { margin: '0' }, text: PRIORITY_TIP[t.priority] })])),
      h('dt', {}, '发布部门'), h('dd', {}, t.dept + ' · ' + t.creatorName),
      h('dt', {}, '发布时间'), h('dd', {}, ymdhm(t.createdAt)),
      h('dt', {}, '提醒规则'), h('dd', {}, desclineText(t)),
      h('dt', {}, '受派门店'), h('dd', {}, t.storeIds.length + ' 家：' + t.storeIds.map(id => { const s = getStore(id); return s ? s.name : id; }).join('、')),
      h('dt', {}, '本期进度'), h('dd', {}, h('span', { class: 'row' }, [
        h('span', { style: { fontWeight:'700' }, text: p.done + ' / ' + p.expected + ' 家完成' }),
        tagNode('逾期 ' + p.overdue + ' 家', p.overdue ? 'tag-red' : 'tag-gray'),
        tagNode('临期 ' + p.dueSoon + ' 家', p.dueSoon ? 'tag-yellow' : 'tag-gray')
      ]))
    ]),
    t.content ? h('div', { class: 'mt14' }, [h('div', { class: 'fhint', style: { margin: '0 0 6px' }, text: '任务说明' }), h('div', { class: 'tc-body', style: { marginTop: '0' }, text: t.content })]) : null,
    thumbsNode(t.images), linksNode(t.links),
    h('div', { class: 'sub-group' }, [h('h4', {}, '受派门店明细'),
      h('div', { class: 'tbl-wrap', style: { maxHeight: '280px' } }, buildStoreStatusTable(st, t)),
      h('div', { class: 'fhint mt10', style: { margin: '8px 0 0' }, text: '点门店可查看该店在这条任务上的提交记录' })
    ])
  ]);
  openModal({ title: '任务详情', sub: t.title, wide: true, body: body, footer: [h('button', { class: 'btn', onclick: () => closeTopModal() }, '关闭')] });
}

/* ================= 门店端任务详情（2026-11-09） =================
   门店只关心「这一期我要不要交、我交了没」，以及「我前几期交了什么」。
   所以顶部去掉「x / 6 家完成」这类跨店信息，底部把「受派门店明细」换成自己的提交记录。 */
function storeTaskHistory(task, days, storeId) {
  const now = new Date();
  const sid = storeId || me.id;
  const from = addDays(startOfDay(now), -(days - 1));
  const out = [];
  const loopKeys = new Set();
  const push = (due, pk) => {
    const key = pk || occKey(task, due);
    const rec = getRecord(task.id, sid, key);
    const st = occStatus(due, task, rec, now);
    out.push({ due: due, key: key, rec: rec, status: st, missed: !rec && due.getTime() < now.getTime() });
  };
  if (task.cycle === 'once') {
    if (!task.deadline) return out;
    const due = new Date(task.deadline);
    if (due.getTime() >= from.getTime()) push(due);
    return out;
  }
  for (let i = 0; i < days; i++) {
    const day = addDays(from, i);
    if (!taskActiveOn(task, day)) continue;
    const due = occDue(task, day);
    /* 同一期只记一行（周/月任务会连续命中好几天；次日截止的每日任务 due 落在下一天） */
    const k0 = occKey(task, day);
    if (loopKeys.has(k0)) continue;
    loopKeys.add(k0);
    if (due.getTime() > now.getTime() && !getRecord(task.id, sid, k0)) continue;  /* 还没到的那期不算 */
    push(due, k0);
  }
  /* 2026-11-16：提前提交（本期还没到期就交了）时，记录挂在"未来那一期"，
     上面的循环只走过去的日期，永远枚举不到 → 提交记录空白。
     这里把「已有记录但没被枚举到」的期次补上，用记录自带的 due 还原。 */
  const seen = new Set(out.map(o => o.key));
  (state.records || []).forEach(r => {
    if (r.taskId !== task.id || r.storeId !== sid) return;
    if (seen.has(r.periodKey)) return;
    let due = r.due ? new Date(r.due) : null;
    if (!due || isNaN(due.getTime())) return;
    if (due.getTime() < from.getTime()) return;   /* 比统计窗口更早的不补 */
    out.push({
      due: due, key: r.periodKey, rec: r,
      status: occStatus(due, task, r, now), missed: false
    });
    seen.add(r.periodKey);
  });
  return out.sort((a, b) => b.due - a.due);
}

/* ================= 判定：不合格 / 警告（2026-11-14） =================
   总部在「门店提交记录」里逐期判定：
     · 不合格：必须写原因，可要求 24 小时内重做（每日任务不支持）
     · 警告：认定「没做却点了提交」，不写原因，可要求重做，确认后不可撤回
   判定后门店重交即自动结案；次数永久保留，进考核（警告按次扣分）。 */
function verdictBar(t, storeId, rec) {
  const v = openVerdict(rec);
  if (v) {
    const warn = v.kind === 'warn';
    const overdue = v.needRedo && v.redoDue && new Date(v.redoDue).getTime() < Date.now();
    return h('div', { class: 'rec-verdict', style: { marginTop: '8px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' } }, [
      tagNode(warn ? '已警告' : '已判不合格', 'tag-red'),
      h('span', { class: 'fhint', style: { margin: '0' },
        text: (v.reason ? '原因：' + v.reason + ' · ' : '')
          + (v.needRedo ? ('待重做，截止 ' + ymdhm(new Date(v.redoDue))) : '不要求重做')
          + (v.byName ? ' · ' + v.byName : '') }),
      overdue ? tagNode('已超时未重做', 'tag-red') : null
    ].filter(Boolean));
  }
  /* 2026-12-21 批次1 P1#5：和服务端 /api/record/verdict 同口径，
     没有判定权限的人不渲染按钮，避免必然 403。 */
  if (!me || !isHq()) return null;
  if (!me.isAdmin && t.creatorId !== me.id && (t.privacy || !me.isCommittee)) return null;

  const daily = t.cycle === 'daily';
  /* 2026-11-16：判定动作重新设计——两条不同的处置路径，用颜色和图标区分，
     并补一行后果说明，避免两个灰按钮分不清哪个是「不合格」哪个是「警告」 */
  const ICON_FAIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>';
  const ICON_WARN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
  return h('div', { class: 'verdict-actions' }, [
    h('span', { class: 'va-label', text: '判定' }),
    h('button', {
      class: 'btn-verdict btn-verdict-fail', type: 'button', title: '要求门店整改并重新提交',
      onclick: (e) => { e.stopPropagation(); openVerdictModal(t, storeId, rec, 'fail'); }
    }, [h('span', { class: 'bv-ico', html: ICON_FAIL }), h('span', { text: '判定不合格' })]),
    h('button', {
      class: 'btn-verdict btn-verdict-warn', type: 'button', title: '认定「没做却点了提交」，计入考核',
      onclick: (e) => { e.stopPropagation(); openVerdictModal(t, storeId, rec, 'warn'); }
    }, [h('span', { class: 'bv-ico', html: ICON_WARN }), h('span', { text: '标记警告' })]),
    h('span', { class: 'va-hint', text: daily ? '不合格会通知门店 · 每日任务不支持重做' : '不合格会通知门店 24 小时内重做 · 警告计入考核' })
  ]);
}

/** 判定成功后重新取数并重绘当前页（判定落在服务端，本地 state 已过期） */
async function reloadAfterVerdict() {
  try {
    const b = await Api.bootstrap();
    window.__BOOT_STATE = b.state;
    window.__BOOT_ME = b.me;
    loadState();
    if (typeof go === 'function' && typeof currentRoute !== 'undefined' && currentRoute) go(currentRoute, true);
  } catch (e) { toast('判定已保存，刷新页面可看到最新状态', 'warn'); }
}

function openVerdictModal(t, storeId, rec, kind) {
  const isWarn = kind === 'warn';
  const daily = t.cycle === 'daily';
  const store = getStore(storeId);
  const reason = textareaNode({ rows: '3', value: '', placeholder: '写清哪里不合格、要改成什么样（会原样发给门店）' });
  let needRedo = !daily;
  const redoSw = switchNode(needRedo, daily ? '每日任务不支持重做（次日进入新一期）' : '要求在 24 小时内重做', v => { needRedo = v; });
  if (daily) { redoSw.style.opacity = '.55'; redoSw.style.pointerEvents = 'none'; }

  const chk = h('input', { type: 'checkbox', style: { width: '16px', height: '16px', verticalAlign: '-2px' } });
  const okBtn = h('button', {
    class: 'btn btn-primary',
    onclick: async () => {
      if (isWarn && !chk.checked) { toast('请先勾选确认', 'err'); return; }
      if (!isWarn && !String(reason.value || '').trim()) { toast('请填写不合格原因', 'err'); reason.focus(); return; }
      okBtn.disabled = true;
      try {
        await Api.verdictRecord({
          taskId: t.id, storeId: storeId, periodKey: rec.periodKey,
          kind: kind, reason: isWarn ? '' : String(reason.value).trim(), needRedo: needRedo
        });
        inst.close();
        await reloadAfterVerdict();
        toast(isWarn ? '已标记警告' : '已判定不合格，门店会收到通知', 'ok');
      } catch (e) {
        okBtn.disabled = false;
        toast(e.message || '判定失败', 'err');
      }
    }
  }, isWarn ? '标记警告（不可撤回）' : '判定不合格');
  if (isWarn) { okBtn.disabled = true; okBtn.style.opacity = '.5'; }
  chk.addEventListener('change', () => {
    okBtn.disabled = !chk.checked;
    okBtn.style.opacity = chk.checked ? '1' : '.5';
  });

  const body = h('div', {}, [
    h('div', { class: 'fhint', style: { marginBottom: '10px' },
      text: (store ? store.name + ' · ' : '') + ymd(rec.due ? new Date(rec.due) : new Date())
        + ' 这一期 · 门店提交于 ' + ymdhm(rec.doneAt) }),
    isWarn ? null : fgroup('不合格原因', reason, '必填，门店会在钉钉通知里看到', true),
    h('div', { class: 'sub-group', style: { margin: '0' } }, [redoSw]),
    isWarn ? h('label', { class: 'row', style: { marginTop: '12px', gap: '8px', alignItems: 'center' } }, [
      chk, h('span', { text: '我已确认该店本期确实没有执行（标记后不可撤回）' })
    ]) : null
  ].filter(Boolean));

  const inst = openModal({
    title: isWarn ? '标记警告' : '判定不合格',
    sub: t.title,
    narrow: true,
    body: body,
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      okBtn
    ]
  });
}

function openStoreTaskDetail(t, item, opt) {
  opt = opt || {};
  const sid = opt.storeId || me.id;
  const self = sid === me.id && isStoreSide();
  const storeObj = getStore(sid);
  const storeName = storeObj ? storeObj.name : sid;
  /* ---- 本期（卡片带过来的那一期）真实状态，不用跨店统计 ---- */
  const _curPd = periodDate(t, new Date());
  const curDue = item && item.due ? new Date(item.due) : occDue(t, _curPd);
  const curKey = item && item.key ? item.key : occKey(t, _curPd);
  const curRec = getRecord(t.id, sid, curKey);
  const curStatus = occStatus(curDue, t, curRec, new Date());
  const curMeta = Object.assign({}, STATUS_META[curStatus] || STATUS_META.normal);
  if (curRec && isExcusePending(curRec)) { curMeta.label = '逾期待审批'; curMeta.tag = 'tag-yellow'; }

  const histBox = h('div', { class: 'rec-hist' });
  let histDays = 30;

  function paintHist() {
    clear(histBox);
    const rows = storeTaskHistory(t, histDays, sid);
    if (!rows.length) {
      histBox.appendChild(emptyNode('这个任务还没有需要提交的期次', null, 'checklist'));
      return;
    }
    rows.forEach(r => {
      const item2 = h('div', { class: 'rec-item' + (r.rec ? '' : ' rec-miss') });
      const imgs = (r.rec && r.rec.images) ? r.rec.images : [];
      const thumbs = h('div', { class: 'rec-thumbs' });
      imgs.slice(0, 3).forEach((src, i) => thumbs.appendChild(h('img', {
        class: 'rec-thumb', src: thumbSrc(src), alt: '', loading: 'lazy', decoding: 'async',
        onerror: function () { if (this.dataset.fb) return; this.dataset.fb = '1'; this.src = imgSrc(src); },
        onclick: (ev) => { ev.stopPropagation(); openViewer(imgs, i, ev.currentTarget); }
      })));
      if (imgs.length > 3) thumbs.appendChild(h('span', { class: 'rec-more-n', text: '+' + (imgs.length - 3) }));
      /* 视频：一格播放角标，点开就是播放器（2026-12-03） */
      const rv = (r.rec && Array.isArray(r.rec.videos)) ? r.rec.videos : [];
      rv.forEach(v => {
        if (!v || !v.url) return;
        thumbs.appendChild(h('span', {
          class: 'rec-thumb rec-thumb-vid', title: '看视频 ' + fmtSec(v.duration),
          onclick: (ev) => { ev.stopPropagation(); openPlayer(v.url, v.poster); }
        }, [h('span', { class: 'vid-play', html: VID_PLAY_SVG }), h('span', { class: 'vid-dur', text: fmtSec(v.duration) })]));
      });

      const tState = r.rec ? timelinessState(r.rec, r.due) : '';
      const showLate = tState === 'pending' || tState === 'rejected' || tState === 'late';
      const row = h('div', { class: 'rec-row' }, [
        h('div', { class: 'rec-l' }, [
          h('div', { class: 'rec-d', text: ymd(r.due) }),
          h('div', { class: 'rec-c', text: CYCLE_LABEL[t.cycle] })
        ]),
        h('div', { class: 'rec-m' }, [
          h('span', { class: 'rec-s ' + (r.rec ? (openVerdict(r.rec) ? 'is-miss' : (showLate ? 'is-late' : 'is-ok')) : (r.missed ? 'is-miss' : 'is-wait')),
            text: r.rec
              ? (openVerdict(r.rec) ? (openVerdict(r.rec).kind === 'warn' ? '已警告' : '已判不合格') : timelinessShort(r.rec, r.due))
              : (r.missed ? '未提交' : '待提交') }),
          h('span', { class: 'rec-x', text: r.rec ? (String(r.rec.text || '').split('\n')[0] || '—') : '—' }),
          thumbs
        ]),
        h('div', { class: 'rec-r', text: r.rec ? ymdhm(r.rec.doneAt) : '—' })
      ]);

      if (r.rec) {
        const more = h('div', { class: 'rec-full' }, [
          h('div', { class: 'rec-full-t', text: r.rec.text || '（无说明）' }),
          mediaNode(r.rec.images, r.rec.videos),
          linksNode(r.rec.links)
        ]);
        more.style.display = 'none';
        row.style.cursor = 'pointer';
        row.onclick = (ev) => { if (ev.target.closest('a,img')) return; more.style.display = more.style.display === 'none' ? '' : 'none'; };
        item2.appendChild(row);
        item2.appendChild(more);
        const en = excuseSummaryNode(r.rec);
        if (en) item2.appendChild(en);
        if (!self) {
          const vb = verdictBar(t, sid, r.rec);
          if (vb) item2.appendChild(vb);
        }
      } else {
        item2.appendChild(row);
      }
      histBox.appendChild(item2);
    });

    /* 更早的记录（最多回溯 90 天） */
    const all = storeTaskHistory(t, 90, sid);
    if (histDays < 90 && all.length > rows.length) {
      histBox.appendChild(h('button', {
        class: 'btn btn-sm mt10', onclick: () => { histDays = 90; paintHist(); }
      }, '显示更早（' + (all.length - rows.length) + ' 条）'));
    }
  }
  paintHist();

  const body = h('div', {}, [
    h('dl', { class: 'dl' }, [
      h('dt', {}, '任务类型'), h('dd', {}, tagNode(CYCLE_LABEL[t.cycle], CYCLE_TAG[t.cycle])),
      h('dt', {}, '截止规则'), h('dd', {}, cycleDesc(t)),
      h('dt', {}, '发布部门'), h('dd', {}, t.dept + ' · ' + t.creatorName),
      h('dt', {}, '本期状态'), h('dd', {}, h('span', { class: 'row' }, (function () {
        const v = curRec ? openVerdict(curRec) : null;
        if (!v) return [tagNode(curMeta.label, curMeta.tag),
          h('span', { class: 'fhint', style: { margin: '0' }, text: '本期截止 ' + ymdhm(curDue) })];
        return [
          v.needRedo ? tagNode('待重做', 'tag-red') : tagNode('未完成', 'tag-gray'),
          h('span', { class: 'fhint', style: { margin: '0' },
            text: v.needRedo && v.redoDue ? ('重做截止 ' + ymdhm(new Date(v.redoDue))) : '本期不再开放提交' })
        ];
      })())),
      h('dt', {}, self ? '我提交了没' : '门店提交了没'), h('dd', {}, curRec
        ? h('span', { class: 'rec-state ' + (isEffectivelyLate(curRec, curDue) ? 'miss' : 'ok'), text: '已提交 · ' + ymdhm(curRec.doneAt) + ' · ' + timelinessLabel(curRec, curDue) })
        : h('span', { class: 'rec-state miss', text: curStatus === 'overdue' ? '还没提交（已逾期）' : '还没提交' })),
      h('dt', {}, '提醒规则'), h('dd', {}, desclineText(t))
    ]),
    (function () {
      const v = curRec ? openVerdict(curRec) : null;
      if (!v) return null;
      const warn = v.kind === 'warn';
      return h('div', {
        class: 'done-box',
        style: { background: '#FDECEC', color: '#8B1D1D', marginTop: '12px' }
      }, [
        h('div', { class: 'db-c', style: { fontWeight: '700' },
          text: warn ? '已被标记「警告」' : ('判定不合格' + (v.needRedo ? ' · 待重做' : '')) }),
        warn ? null : h('div', { class: 'db-c', text: '原因：' + (v.reason || '—') }),
        h('div', { class: 'db-c', text: v.needRedo && v.redoDue
          ? ('请在 ' + ymdhm(new Date(v.redoDue)) + ' 前重新提交（重新提交后判定自动结案）')
          : '本次不要求重做，如需说明请联系发布人' })
      ].filter(Boolean));
    })(),
    t.content ? h('div', { class: 'mt14' }, [h('div', { class: 'fhint', style: { margin: '0 0 6px' }, text: '任务说明' }), h('div', { class: 'tc-body', style: { marginTop: '0' }, text: t.content })]) : null,
    thumbsNode(t.images), linksNode(t.links),
    h('div', { class: 'sub-group' }, [h('h4', {}, self ? '我的提交记录' : '提交记录'), histBox])
  ]);
  openModal({ title: self ? '任务详情' : '门店任务详情', sub: self ? t.title : (t.title + ' · ' + storeName), wide: true, body: body, footer: [h('button', { class: 'btn', onclick: () => closeTopModal() }, '关闭')] });
}

function desclineText(t) {
  const r = t.remindBeforeMin;
  const a = r > 0 ? '到期前 ' + dur(r * 60000) + ' 提醒' : '不提前提醒';
  return a + (t.remindOverdue ? '；过期未完成持续提醒' : '；过期不提醒');
}
function buildStoreStatusTable(st, task) {
  const tb = h('tbody');
  st.forEach(x => {
    const m = STATUS_META[x.status] || STATUS_META.normal;
    const cell = x.cell || null;
    /* 判定后标签按判定类型显示：不合格 / 警告（需要重做的再挂一个「待重做」） */
    const v = (cell && cell.rec) ? openVerdict(cell.rec) : null;
    const tags = v
      ? [v.needRedo ? tagNode('待重做', 'tag-red') : tagNode('未完成', 'tag-gray')]
      : [tagNode(m.label, m.tag)];
    const tr = h('tr', { class: task ? 'clickable' : '' }, [
      h('td', {}, x.store ? x.store.name : '—'),
      h('td', {}, x.store ? x.store.mgr : '—'),
      h('td', {}, h('span', { class: 'row', style: { gap: '6px' } }, tags)),
      task ? h('td', { class: 'rec-go' }, '看提交记录 ›') : null
    ]);
    /* 2026-11-09：点门店 → 弹出该门店在这条任务上的提交记录 */
    if (task && x.store) {
      tr.onclick = () => openStoreTaskDetail(task, cell ? {
        due: cell.due, key: cell.key, rec: cell.rec, status: cell.status
      } : {}, { storeId: x.store.id });
    }
    tb.appendChild(tr);
  });
  return h('table', { class: 'tbl' }, [
    h('thead', {}, h('tr', {}, [h('th', {}, '门店'), h('th', {}, '店长'), h('th', {}, '本期状态'), task ? h('th', {}, '') : null].filter(Boolean))),
    tb
  ]);
}

/* =========================================================
   需求卡片 / 流程 / 详情
   ========================================================= */
function demandFlowNode(d, opts) {
  opts = opts || {};
  const s = [2, 0, 0, 0, 0];
  if (d.status === 'pending') s[1] = 1;
  else if (d.status === 'rejected') s[1] = 3;
  else {
    s[1] = 2;
    if (d.status === 'approved') s[2] = 1;
    else {
      s[2] = 2;
      if (d.status === 'assigned') s[3] = 1;
      else { s[3] = 2; s[4] = d.status === 'confirmed' ? 2 : 1; }
    }
  }

  /* 每一步的「完成时间 + 操作人」。数据早就在各节点对象里（review/assign/complete/confirm），
     以前只摆在弹窗最底部的流转记录里，步骤条上看不到 → 用户以为"没有时间"。
     （2026-10-22 用户要求：像钉钉审批流一样每步都能看到谁在什么时候做的） */
  const store = (typeof getStore === 'function' ? getStore(d.storeId) : null) || {};
  const meta = [
    { at: d.createdAt, by: store.mgr || d.storeName || '' },
    { at: d.review && d.review.at, by: d.review && d.review.byName },
    { at: d.assign && d.assign.at, by: d.assign && d.assign.toName },
    { at: d.complete && d.complete.at, by: d.complete && d.complete.byName },
    { at: d.confirm && d.confirm.at, by: d.confirm && (store.mgr || '门店') },
  ];

  const wrap = h('div', { class: 'flow' });
  DEMAND_FLOW.forEach((label, i) => {
    const cls = s[i] === 2 ? 'done' : s[i] === 1 ? 'on' : s[i] === 3 ? 'rej' : '';
    const m = meta[i] || {};
    wrap.appendChild(h('div', { class: 'flow-step ' + (s[i] === 3 ? 'rej' : cls) }, [
      h('div', { class: 'fs-row' }, [
        h('span', { class: 'fs-dot', html: s[i] === 2 ? iconSvg('check', 10) : s[i] === 3 ? iconSvg('x', 10) : String(i + 1) }),
        h('span', { text: label })
      ]),
      opts.showMeta
        ? (m.at
          ? h('div', { class: 'fs-meta', text: mdhm(m.at) + (m.by ? ' · ' + m.by : '') })
          : (s[i] === 1 ? h('div', { class: 'fs-meta on-going', text: '进行中' }) : null))
        : null
    ]));
    if (i < DEMAND_FLOW.length - 1) wrap.appendChild(h('span', { class: 'flow-line' }));
  });

  const box = h('div', { class: 'flow-box' }, [wrap]);

  /* 顶部总耗时：已归档算「全程」，在途算「已流转」，驳回算到驳回那一刻 */
  if (opts.showMeta && d.createdAt) {
    const start = new Date(d.createdAt).getTime();
    const endRaw = d.confirm && d.confirm.at ? d.confirm.at
      : d.status === 'rejected' && d.review ? d.review.at : null;
    const end = endRaw ? new Date(endRaw).getTime() : Date.now();
    const label = d.status === 'confirmed' ? '全程耗时' : endRaw ? '处理耗时' : '已流转';
    box.appendChild(h('div', { class: 'flow-total', text: label + ' ' + dur(Math.max(0, end - start)) }));
  }
  return box;
}
function renderDemandCard(d, opts) {
  opts = opts || {};
  const st = DEMAND_STATUS[d.status] || DEMAND_STATUS.pending;
  const card = h('div', {
    class: 'demand-card ' + st.cls,
    dataset: { demandId: d.id || '' },
    style: opts.clickable === false ? null : { cursor: 'pointer' },
    onclick: opts.onClick
  });
  card.appendChild(h('div', { class: 'tc-head' }, [
    h('div', { style: { flex: '1', minWidth: '0' } }, [
      h('div', { class: 'tc-title', text: d.title }),
      h('div', { class: 'tc-meta' }, [
        tagNode(st.label, st.tag),
        h('span', { class: 'code-tag', text: d.code }),
        h('span', { class: 'sep' }, '·'),
        h('span', {}, d.storeName),
        h('span', { class: 'sep' }, '·'),
        h('span', {}, ago(d.createdAt) + '提交')
      ])
    ]),
    h('div', { class: 'tc-right' }, [
      d.assign ? tagNode('→ ' + d.assign.toName + '（' + d.assign.dept + '）', 'tag-purple')
        : h('span', { class: 'expect-txt', text: '期望 ' + (d.targetDept || '不限部门') }),
      canDeleteDemand(d) ? h('button', {
        class: 'btn btn-xs btn-del',
        onclick: (e) => { if (e && e.stopPropagation) e.stopPropagation(); confirmDeleteDemand(d, opts.onDeleted); }
      }, '删除') : null
    ])
  ]));
  if (d.desc) card.appendChild(h('div', { class: 'demand-body', text: d.desc }));
  const im = thumbsNode(d.images); if (im) card.appendChild(im);
  const lk = linksNode(d.links); if (lk) card.appendChild(lk);
  if (d.review && d.review.result === 'reject') {
    card.appendChild(h('div', { class: 'done-box', style: { background: 'var(--danger-bg)', color: 'var(--danger-tx)' } },
      h('div', {}, '驳回意见：' + d.review.comment)));
  }
  card.appendChild(demandFlowNode(d));
  return card;
}

/* 删除确认 */
function confirmDeleteDemand(d, onDone) {
  const inst = openModal({
    title: '删除这条需求？',
    sub: d.code + ' · ' + d.title,
    body: h('div', { class: 'fhint', style: { margin: '0' } },
      '删除后不能恢复，这条需求的处理记录也会一起消失。'),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-danger',
        onclick: async () => {
          try {
            const ok = await deleteDemandById(d.id);
            if (ok === false) { toast('当前状态不能删除', 'err'); return; }
            inst.close(); toast('已删除', 'ok'); onDone && onDone();
          } catch (err) { toast('删除失败：' + (err && err.message ? err.message : '请重试'), 'err'); }
        }
      }, '删除')
    ]
  });
}

function openDemandDetail(d, opts) {
  opts = opts || {};
  let inst = null;

  /* 操作后自我刷新 —— 详情弹窗里的按钮是**打开时**按当时状态生成的。
     评估通过/派发/完成处理后，状态和按钮都变了，必须关掉重开一次；
     否则用户看到的是旧状态，以为「没反应」，还得手动刷新页面（2026-10-22 的真实反馈）。 */
  function rebuild() {
    const fresh = (typeof findDemand === 'function' ? findDemand(d.id) : null) || d;
    if (inst) inst.close();
    openDemandDetail(fresh, opts);
    opts.onAction && opts.onAction();      // 背后的列表也一起刷
  }

  const st = DEMAND_STATUS[d.status] || DEMAND_STATUS.pending;
  const rows = [
    h('dt', {}, '需求编号'), h('dd', {}, h('span', { class: 'code-tag', text: d.code })),
    h('dt', {}, '提出门店'), h('dd', {}, d.storeName),
    h('dt', {}, '期望部门'), h('dd', {}, d.targetDept || '不限'),
    h('dt', {}, '提交时间'), h('dd', {}, ymdhm(d.createdAt)),
    h('dt', {}, '当前状态'), h('dd', {}, tagNode(st.label, st.tag))
  ];
  if (d.review) {
    rows.push(h('dt', {}, '评估结果'), h('dd', {}, (d.review.result === 'pass' ? '✅ 通过' : '⛔ 驳回') + '　' + d.review.byName + '　' + ymdhm(d.review.at)));
    rows.push(h('dt', {}, '评估意见'), h('dd', {}, d.review.comment || '—'));
  }
  if (d.assign) {
    rows.push(h('dt', {}, '责任人'), h('dd', {}, d.assign.toName + '（' + d.assign.dept + '）'));
    rows.push(h('dt', {}, '期望完成'), h('dd', {}, d.assign.expectDate + (d.assign.note ? '　—　' + d.assign.note : '')));
  }
  if (d.confirm) rows.push(h('dt', {}, '门店评价'), h('dd', {}, h('span', { class: 'row' }, [starsNode(d.confirm.rating), h('span', {}, d.confirm.comment || '')])));

  const body = h('div', {}, [
    h('dl', { class: 'dl' }, rows),
    h('div', { class: 'mt14' }, [
      h('div', { class: 'fhint', style: { margin: '0 0 6px' }, text: '需求描述' }),
      h('div', { class: 'tc-body', style: { marginTop: '0' }, text: d.desc || '（无）' })
    ]),
    d.images && d.images.length ? h('div', { class: 'mt14' }, [h('div', { class: 'fhint', style: { margin: '0 0 6px' }, text: '需求图片' }), thumbsNode(d.images)]) : null,
    linksNode(d.links),
    d.complete ? h('div', { class: 'mt14' }, [
      h('div', { class: 'fhint', style: { margin: '0 0 6px' }, text: '处理结果（' + d.complete.byName + ' · ' + ymdhm(d.complete.at) + '）' }),
      h('div', { class: 'done-box' }, [
        h('div', { class: 'db-c', text: d.complete.text || '（未填写说明）' }),
        thumbsNode(d.complete.images),
        linksNode(d.complete.links)
      ])
    ]) : null,
    h('div', { class: 'sub-group' }, [h('h4', {}, '处理流程'), demandFlowNode(d, { showMeta: true })]),
    h('div', { class: 'sub-group' }, [h('h4', {}, '流转记录'), timelineNode(d.logs)])
  ]);

  /* 支持两种来源：getActions(dd, after) 工厂函数（按钮随状态变），或已经算好的按钮数组 */
  const src = typeof opts.getActions === 'function' ? opts.getActions(d, rebuild) : (opts.actions || []);
  const actions = src.slice();
  /* 被驳回的需求：提出门店可以修改后重新提交（否则门店只能重新提一条，历史就断了） */
  if (isStoreSide() && d.storeId === me.id && d.status === 'rejected') {
    actions.push(h('button', {
      class: 'btn btn-primary',
      onclick: () => openNewDemandModal(rebuild, d)
    }, '修改并重新提交'));
  }
  if (opts.allowStoreConfirm && isStoreSide() && d.storeId === me.id && d.status === 'completed') {
    actions.push(h('button', { class: 'btn', onclick: () => openReopenModal(d, rebuild) }, '退回重做'));
    actions.push(h('button', { class: 'btn btn-ok', onclick: () => openConfirmModal(d, rebuild) }, '确认完成'));
  }
  actions.push(h('button', { class: 'btn btn-ghost', onclick: () => closeTopModal() }, '关闭'));

  inst = openModal({
    title: '需求详情', sub: d.title, wide: true, body: body, footer: actions
  });
  return inst;
}

function openConfirmModal(d, onDone) {
  let rating = 5;
  const comment = textareaNode({ placeholder: '（可选）对本次处理的评价', rows: '3' });
  const inst = openModal({
    title: '确认需求已完成', narrow: true,
    body: h('div', {}, [
      h('div', { class: 'done-box', style: { marginBottom: '15px' } }, [
        h('div', { class: 'db-t' }, [h('span', {}, d.title), h('span', { style: { fontWeight: '400' }, text: d.complete ? ymdhm(d.complete.at) : '' })]),
        h('div', { class: 'db-c', text: d.complete ? (d.complete.text || '') : '' })
      ]),
      fgroup('处理质量评分', starPicker(5, v => { rating = v; })),
      fgroup('评价（可选）', comment)
    ]),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', { class: 'btn btn-ok', onclick: async () => {
        try {
          await confirmDemand(d.id, rating, comment.value.trim());
          inst.close(); toast('已确认归档', 'ok'); onDone && onDone();
        } catch (err) { toast('确认失败：' + (err && err.message ? err.message : '请重试'), 'err'); }
      } }, '确认完成')
    ]
  });
}
function openReopenModal(d, onDone) {
  const c = textareaNode({ placeholder: '请说明需要重做的原因', rows: '3' });
  const inst = openModal({
    title: '退回重做', narrow: true,
    body: fgroup('退回原因', c, '退回后该需求会回到「处理中」，责任人需重新提交处理结果', true),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-danger', onclick: async () => {
          if (!c.value.trim()) { toast('请填写退回原因', 'err'); return; }
          try {
            await reopenDemand(d.id, c.value.trim());
            inst.close(); toast('已退回，等待重新处理', 'ok'); onDone && onDone();
          } catch (err) { toast('退回失败：' + (err && err.message ? err.message : '请重试'), 'err'); }
        }
      }, '确认退回')
    ]
  });
}

/* =========================================================
   提交通讯录页面（门店 / 管理公司共用）
   ========================================================= */
function pageContacts() {
  const wrap = h('div', { class: 'ct-page' });
  let kw = '';
  let deptFilter = 'all';

  const chipsBox = h('div', { class: 'ct-chips' });

  /* 搜索框：前置图标 + 清空按钮，占位文案收短 */
  const clearBtn = h('button', {
    class: 'ct-search-x', type: 'button', title: '清空',
    html: iconSvg('x', 13),
    onclick: () => {
      searchInput.value = ''; kw = '';
      clearBtn.classList.remove('on');
      paint(); searchInput.focus();
    }
  });
  const searchInput = inputNode({
    placeholder: '搜索姓名或电话',
    oninput: e => {
      kw = e.target.value.trim();
      clearBtn.classList.toggle('on', !!kw);
      paint();
    }
  });
  const searchBox = h('div', { class: 'ct-search' }, [
    h('span', { class: 'ct-search-ic', html: iconSvg('search', 15) }),
    searchInput,
    clearBtn
  ]);
  const listBox = h('div');

  function deptList() {
    const extra = Array.from(new Set(state.contacts.map(x => x.dept))).filter(d => d && !state.departments.includes(d));
    return state.departments.concat(extra).filter(d => state.contacts.some(x => x.dept === d));
  }
  function match(x) {
    if (deptFilter !== 'all' && x.dept !== deptFilter) return false;
    if (!kw) return true;
    const s = (x.name + x.dept + x.title + x.duty + x.phone + x.wechat + x.email).toLowerCase();
    return s.indexOf(kw.toLowerCase()) >= 0;
  }
  /* 占位文案视同为空 */
  const real = s => {
    const t = String(s == null ? '' : s).trim();
    return (t === '' || t === '待补充' || t === '—' || t === '-') ? '' : t;
  };

  function paintChips() {
    clear(chipsBox);
    const sel = new Set(deptFilter === 'all' ? [] : [deptFilter]);
    chipsBox.appendChild(chipFilterWithMore({
      label: '部门', max: 6,
      options: deptList().map(d => ({ v: d, t: d, n: state.contacts.filter(x => x.dept === d).length })),
      selected: sel,
      onChange: () => { deptFilter = Array.from(sel)[0] || 'all'; paint(); }
    }).el);
  }

  function card(c) {
    const phone = real(c.phone);
    const duty = real(c.duty);
    const extra = [real(c.wechat), real(c.email)].filter(Boolean).join(' · ');
    const sub = [c.dept, extra].filter(Boolean).join(' · ');
    return h('div', { class: 'ct-card' }, [
      h('div', { class: 'ct-card-top' }, [
        h('div', { class: 'ct-av', text: (c.name || '?').slice(0, 1) }),
        h('div', { class: 'ct-idtx' }, [
          h('div', { class: 'ct-name' }, [
            h('span', { text: c.name }),
            real(c.title) ? h('span', { class: 'ct-title', text: c.title }) : null
          ]),
          h('div', { class: 'ct-sub' }, [
            h('span', { class: 'ct-sub-t', text: sub }),
            phone
              ? h('button', {
                class: 'ct-phone', type: 'button', title: '点击复制电话',
                onclick: () => copyText(phone)
              }, [h('span', { class: 'ct-dot', text: '·' }),
                  h('span', { class: 'ct-phone-ic', html: iconSvg('phone', 13) }),
                  h('span', { text: phone })])
              : null
          ])
        ]),
        canEditContacts()
          ? h('button', { class: 'btn btn-xs ct-edit', onclick: () => openContactEditor(c, paint) }, '编辑')
          : null
      ]),
      duty ? h('div', { class: 'ct-duty', text: duty }) : null
    ]);
  }

  function paint() {
    paintChips();
    clear(listBox);
    const deptOrder = deptList();
    const hit = state.contacts.filter(match).slice().sort((a, b) => {
      const ia = deptOrder.indexOf(a.dept), ib = deptOrder.indexOf(b.dept);
      const da = ia < 0 ? 999 : ia, db = ib < 0 ? 999 : ib;
      if (da !== db) return da - db;
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
    });
    if (!hit.length) { listBox.appendChild(emptyNode('没有匹配的联系人', null, 'book')); return; }
    const byDept = {};
    hit.forEach(x => { (byDept[x.dept] = byDept[x.dept] || []).push(x); });
    deptOrder.forEach(dep => {
      if (!byDept[dep]) return;
      const sec = h('section', { class: 'ct-sec' });
      sec.appendChild(h('div', { class: 'ct-sec-head' }, [
        h('h3', { class: 'ct-sec-t', text: dep }),
        h('span', { class: 'ct-sec-n', text: byDept[dep].length + ' 人' })
      ]));
      const grid = h('div', { class: 'ct-grid' });
      byDept[dep].forEach(x => grid.appendChild(card(x)));
      sec.appendChild(grid);
      listBox.appendChild(sec);
    });
  }

  if (canEditContacts()) {
    setPageActions([h('button', { class: 'btn btn-sm btn-primary', onclick: () => openContactEditor(null, paint) }, '+ 新增联系人')]);
  } else {
    setPageActions([]);
  }

  paint();
  wrap.appendChild(h('div', { class: 'ct-bar' }, [searchBox, chipsBox]));
  wrap.appendChild(listBox);
  window.__pageRefresh = paint;
  return wrap;
}

function openContactEditor(c, onDone) {
  const isNew = !c;
  c = c || { name: '', dept: '人事部', title: '', duty: '', phone: '', wechat: '', email: '' };
  const ref = {
    name: inputNode({ value: c.name }), title: inputNode({ value: c.title }),
    phone: inputNode({ value: c.phone }), wechat: inputNode({ value: c.wechat }),
    email: inputNode({ value: c.email })
  };
  /* 2026-11-24：部门加「门店」一项，选中后联动门店下拉，写 refId。
     原来只能选总部部门，门店联系人（refId=STxx）根本没法在这张表单里维护。 */
  const isStoreContact = c.dept === '门店' || !!c.refId;
  const deptSel = selectNode(
    [{ v: '门店', t: '门店' }].concat((state.departments || []).filter(d => d !== '门店').map(d => ({ v: d, t: d }))),
    isStoreContact ? '门店' : (c.dept || '人事部')
  );
  const storeSel = selectNode(
    (state.stores || []).map(s => ({ v: s.id, t: s.name + ' · ' + s.id })),
    c.refId || ''
  );
  const storeGroup = fgroup('门店', storeSel, '门店联系人按这一项对应到店，门店端登录后能看到本店事务对接人');
  storeGroup.style.display = isStoreContact ? '' : 'none';
  deptSel.addEventListener('change', () => {
    storeGroup.style.display = deptSel.value === '门店' ? '' : 'none';
  });
  const duty = textareaNode({ rows: '3', placeholder: '例如：门店招聘与排班、考勤与绩效核算、通讯录维护', value: c.duty || '' });
  const inst = openModal({
    title: isNew ? '新增联系人' : '编辑联系人', narrow: false,
    body: h('div', { class: 'fgrid c2' }, [
      fgroup('姓名', ref.name, null, true),
      fgroup('部门', deptSel, null, true),
      storeGroup,
      fgroup('职务', ref.title),
      fgroup('联系电话', ref.phone),
      fgroup('微信', ref.wechat),
      fgroup('邮箱', ref.email)
    ].concat([
      h('div', { class: 'fgroup', style: { gridColumn: '1 / -1' } }, [
        h('label', {}, ['负责工作 ', h('span', { class: 'req' }, '*')]), duty,
        h('div', { class: 'fhint', text: '写清楚「什么事找谁」，门店同事按这一栏判断该联系谁' })
      ])
    ])),
    footer: [
      !isNew ? h('button', {
        class: 'btn btn-danger', style: { marginRight: 'auto' }, onclick: () => {
          confirmDialog({
            title: '删除联系人', message: '确定删除「' + c.name + '」的联系方式？', danger: true, okText: '删除',
            onOk: async () => {
              try {
                await removeContact(c.id); inst.close(); toast('已删除'); onDone && onDone();
              } catch (e) { toast('删除失败：' + (e.message || '网络错误'), 'err'); }
            }
          });
        }
      }, '删除') : null,
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-primary', onclick: async () => {
          if (!ref.name.value.trim()) { toast('请填写姓名', 'err'); return; }
          if (!duty.value.trim()) { toast('请填写负责工作', 'err'); return; }
          const toStore = deptSel.value === '门店';
          if (toStore && !storeSel.value) { toast('请选择门店', 'err'); return; }
          try {
            await upsertContact({
              id: c.id, name: ref.name.value.trim(), dept: deptSel.value,
              refId: toStore ? storeSel.value : '', title: ref.title.value.trim(),
              duty: duty.value.trim(), phone: ref.phone.value.trim(), wechat: ref.wechat.value.trim(), email: ref.email.value.trim()
            });
            inst.close(); toast(isNew ? '已新增联系人' : '已保存'); onDone && onDone();
          } catch (e) { toast('保存失败：' + (e.message || '网络错误'), 'err'); }
        }
      }, '保存')
    ]
  });
}

/* =========================================================
   门店端页面
   ========================================================= */
/* 我的任务页的筛选条件放模块作用域（2026-11-15）：
   从左侧切「今日 / 本周 / 本月 / 全部」会整页重建，放下标里就会被清空 */
const _storeTaskFlt = { status: new Set(), dept: new Set() };

function pageStoreTasks() {
  const wrap = h('div');
  /* 人员身份里「能看不能交」的（服务端没给 store.tasks.submit）只保留阅读，不给按钮 */
  const canSubmit = !isStaffUser() || hasCap('store.tasks.submit');
  const filterSet = _storeTaskFlt.status;    // 状态多选（空 = 全部）
  const creatorSet = _storeTaskFlt.dept;     // 发布部门多选（空 = 全部）
  /* 周期由左侧导航决定（桌面）；手机端仍用顶部药丸，初值兜底今日 */
  let period = (window.__storePeriod || 'today');            // today | week | month | all
  let cycleFilter = (window.__storeCycle === 'once') ? 'once' : 'all';
  /* 深链接兜底：外部可切到指定周期，避免「卡片在别的周期桶里 → 点消息什么也没发生」
     （2026-11-09：月度任务默认在「本月」，从消息点进来落在「今日」就找不到卡片） */
  window.__storeSetPeriod = function (p) {
    if (['today', 'week', 'month', 'all'].indexOf(p) < 0) return;
    window.__storePeriod = p;
    window.__storeCycle = 'all';
    if (period !== p || cycleFilter === 'once') { period = p; cycleFilter = 'all'; try { paint(); } catch (e) {} }
    try { if (typeof refreshNav === 'function') refreshNav(); } catch (e) {}
  };
  /* 导航点了「专项」时，页面创建后立刻按专项渲染 */
  if (window.__storeCycle === 'once') cycleFilter = 'once';

  const periodBar = h('div', { class: 'tabs period-tabs' });
  const filterBar = h('div', { style: { marginBottom: '10px' } });
  const tabsBar = h('div', { class: 'tabs' });
  const listBox = h('div');
  /* 筛选行标签（与发布人筛选行同宽，保证选项左对齐） */
  const statusLabel = h('div', { class: 'frow' }, [h('span', { class: 'flabel', text: '任务状态（可多选）：' })]);

  /** 本店在用任务的发布部门（去重，2026-11-11 由「发布人」改为「发布部门」） */
  function creatorOptions() {
    const map = {};
    state.tasks.forEach(t => {
      if (t.status !== 'active' || !t.storeIds.includes(me.id)) return;
      const d = String(t.dept || '未分部门');
      if (!map[d]) map[d] = { v: d, t: d };
    });
    return Object.values(map).sort((a, b) => a.t.localeCompare(b.t, 'zh'));
  }

  /** 按周期取实例：分桶互斥，一个任务只属于一个周期。
      今日 = 今天到期（含逾期），本周 = 本周剩余几天到期，本月 = 本月剩余周到期，全部 = 所有。
      2026-10-29 用户要求：本周不再包含今日，本月不再包含本周。 */
  function periodItems(p) {
    const b = storeBuckets(me.id, new Date());
    if (p === 'today') return b.today.slice();
    if (p === 'week') return b.week.slice();
    if (p === 'month') return b.month.slice();
    return b.today.concat(b.week, b.month, b.future);
  }
  /** 应用发布人筛选后的基础列表（按状态与截止时间统一排序） */
  function baseItems() {
    let items = periodItems(period);
    if (creatorSet.size) items = items.filter(x => creatorSet.has(String(x.task.dept || '未分部门')));
    return items.sort((a, b) => (ST_ORDER[a.status] - ST_ORDER[b.status]) || (a.due - b.due));
  }
  /* 专项任务（cycle=once）的实例：与原来独立页同一套取数 */
  function onceItems() {
    const nowD = new Date();
    const out = [];
    state.tasks.forEach(t => {
      if (t.status !== 'active' || t.cycle !== 'once' || !t.storeIds.includes(me.id)) return;
      if (creatorSet.size && !creatorSet.has(String(t.dept || '未分部门'))) return;
      const due = new Date(t.deadline);
      const key = occKey(t, due);
      const rec = getRecord(t.id, me.id, key);
      out.push({ task: t, due: due, key: key, rec: rec, status: occStatus(due, t, rec, nowD) });
    });
    const w = x => (x.status === 'done' || x.status === 'late') ? 1 : 0;
    return out.sort((a, b) => (w(a) - w(b)) || (w(a) ? new Date(b.due) - new Date(a.due) : a.due - b.due));
  }

  function data() {
    let items = cycleFilter === 'once' ? onceItems() : baseItems();
    if (filterSet.size) {
      const stOk = x => x.status === 'done' || x.status === 'late';
      const stRedo = x => { const v = x.rec ? openVerdict(x.rec) : null; return !!v && v.needRedo; };
      items = items.filter(x =>
        (filterSet.has('unfinished') && !stOk(x) && !stRedo(x)) ||
        (filterSet.has('redo') && stRedo(x)) ||
        (filterSet.has('finished') && stOk(x)) ||
        filterSet.has(x.status));
    }
    return items;
  }

  let laterOpen = false;   /* 晚班任务折叠区是否展开 */
  function paint() {
    /* 周期筛选：今日 / 本周 / 本月 / 全部（专项任务不受周期影响，选中时隐藏） */
    /* ---- 控制面板：周期 / 发布人 / 状态，一张卡三行 ---- */
    clear(periodBar);
    periodBar.style.display = 'none';
    clear(filterBar);
    clear(statusLabel);
    statusLabel.style.display = 'none';
    clear(tabsBar);

    /* 与总部同一套：状态=底板页签，周期/发布人=矩形标签 */
    const base = baseItems();
    const doneN = base.filter(x => x.status === 'done' || x.status === 'late').length;
    const overdueN = base.filter(x => x.status === 'overdue').length;
    const dueN = base.filter(x => x.status === 'due').length;
    const redoN = base.filter(x => x.status === 'rejected' && openVerdict(x.rec) && openVerdict(x.rec).needRedo).length;

    const bar = h('div', { class: 'flt-bar' });

    /* 状态 */
    const segTabs = h('div', { class: 'tabs chip-tabs seg-track' });
    segTabs.appendChild(h('div', {
      class: 'tab' + (filterSet.size === 0 ? ' active' : ''),
      onclick: () => { filterSet.clear(); paint(); }
    }, [h('span', { text: '全部状态' }), h('span', { class: 'cnt' }, String(base.length))]));
    [['unfinished', '未完成', base.length - doneN - redoN],
     ['due', '即将到期', dueN],
     ['overdue', '已逾期', overdueN],
     ['finished', '已完成', doneN],
     ['redo', '待重做', redoN]].forEach(([k, label, n]) => {
      segTabs.appendChild(h('div', {
        class: 'tab' + (filterSet.has(k) ? ' active' : '') + (k === 'redo' ? ' tab-redo' : ''),
        onclick: () => { filterSet.has(k) ? filterSet.delete(k) : filterSet.add(k); paint(); }
      }, [h('span', { text: label }), h('span', { class: 'cnt' }, String(n))]));
    });
    bar.appendChild(h('div', { class: 'flt-group flt-seg' }, [
      h('span', { class: 'flt-gl', text: '状态' }), segTabs
    ]));


    /* 周期已移到左侧导航（桌面端），此处不再渲染 */


    /* 发布人：标签 + 更多折叠 */
    const opts = creatorOptions();
    /* 只显示人名（部门放 title），最多 3 个，其余进「更多」——保证三组能排成一排 */
    const cWrap = opts.length
      ? chipFilterWithMore({
        label: '发布部门', max: 4,
        options: opts.map(o => ({ v: o.v, t: o.t, n: undefined })),
        selected: creatorSet, onChange: () => paint()
      }).el
      : h('span', { class: 'flt-hint', text: '暂无任务' });
    bar.appendChild(h('span', { class: 'flt-sep' }));
    bar.appendChild(h('div', { class: 'flt-group' }, [
      h('span', { class: 'flt-gl', text: '发布部门' }), cWrap
    ]));

    /* 手机端：三颗药丸 + 底部弹层（与总部一致） */
    function buildMobileFilters() {
      const stText = filterSet.size === 0 ? '全部'
        : filterSet.size === 1 ? ({ unfinished: '未完成', redo: '待重做', due: '即将到期', overdue: '已逾期', finished: '已完成' }[Array.from(filterSet)[0]] || '已选')
          : '已选 ' + filterSet.size + ' 项';
      const cycText = cycleFilter === 'once' ? '专项' : ({ today: '今日', week: '本周', month: '本月', all: '全部' }[period] || '今日');
      const cText = creatorSet.size === 0 ? '全部'
        : creatorSet.size === 1 ? String(Array.from(creatorSet)[0] || '1 个部门')
          : '已选 ' + creatorSet.size + ' 个';
      return h('div', { class: 'mf-bar' }, [
        filterPill({
          label: '状态', value: stText, active: filterSet.size > 0, count: filterSet.size || '',
          onClick: () => openFilterSheet({
            title: '任务状态', multi: true,
            options: [['unfinished', '未完成', base.length - doneN - redoN], ['due', '即将到期', dueN],
                      ['overdue', '已逾期', overdueN], ['finished', '已完成', doneN], ['redo', '待重做', redoN]]
              .map(([k, t, n]) => ({ v: k, t: t, n: n })),
            selected: filterSet, onChange: () => paint()
          })
        }),
        filterPill({
          label: '周期', value: cycText, active: cycleFilter === 'once' || period !== 'today',
          onClick: () => {
            const cur = new Set([cycleFilter === 'once' ? 'once' : period]);
            openFilterSheet({
              title: '周期', multi: false,
              options: [['today', '今日'], ['week', '本周'], ['month', '本月'], ['once', '专项'], ['all', '全部']]
                .map(([k, t]) => ({ v: k, t: t })),
              selected: cur,
              onChange: () => {
                const one = Array.from(cur)[0];
                if (one === 'once') { cycleFilter = 'once'; }
                else { cycleFilter = 'all'; period = one || 'today'; }
                filterSet.clear(); paint();
              }
            });
          }
        }),
        filterPill({
          label: '发布部门', value: cText, active: creatorSet.size > 0, count: creatorSet.size || '',
          onClick: () => openFilterSheet({
            title: '发布部门', multi: true,
            options: creatorOptions().map(o => ({ v: o.v, t: o.t })),
            selected: creatorSet, onChange: () => paint()
          })
        })
      ]);
    }

    if (M2()) filterBar.appendChild(buildMobileFilters());
    else filterBar.appendChild(bar);

    /* 页面级操作进顶栏（清除筛选只在有筛选时出现） */
    const anyFilter2 = creatorSet.size || filterSet.size;
    setPageActions([
      anyFilter2 ? h('button', {
        class: 'btn btn-sm btn-ghost',
        onclick: () => { creatorSet.clear(); filterSet.clear(); paint(); }
      }, '清除筛选') : null
    ]);


    const items = data();
    clear(listBox);
    /* 「开始显示时间」未到的晚班任务：今日折叠成一行，可展开 */
    const laterList = period === 'today'
      ? storeBuckets(me.id, new Date()).future.filter(x => x.later && !x.rec)
      : [];
    if (laterList.length) {
      const times = Array.from(new Set(laterList.map(x => String(x.task.showFrom || '')))).filter(Boolean).sort().join('、');
      listBox.appendChild(h('div', {
        class: 'later-bar' + (laterOpen ? ' open' : ''),
        onclick: () => { laterOpen = !laterOpen; paint(); }
      }, [
        h('span', { class: 'lb-ico', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>' }),
        h('span', { class: 'lb-main' }, [
          h('b', { text: '还有 ' + laterList.length + ' 个任务稍后开始' }),
          h('span', { class: 'lb-sub', text: times + ' 显示，到点自动出现' })
        ]),
        h('span', { class: 'lb-act' }, [
          h('span', { class: 'lb-act-txt', text: laterOpen ? '收起' : '展开' }),
          h('span', { class: 'lb-caret', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>' })
        ])
      ]));
      if (laterOpen) {
        const lw = h('div', { class: 'task-list' });
        laterList.forEach(it => lw.appendChild(renderTaskCard(it, { mode: 'store', canSubmit: canSubmit, onDone: paint })));
        listBox.appendChild(lw);
      }
    }
    if (!items.length && !laterList.length) {
      listBox.appendChild(emptyNode(
        creatorSet.size ? '所选发布人在本期没有符合条件的任务'
          : (filterSet.size === 0 ? '本期没有任务，先休息一下吧' : '当前筛选下没有任务'), '✅'));
    } else {
      listBox.appendChild(taskList(items));
    }
  }
  function taskList(items) {
    const l = h('div', { class: 'task-list' });
    items.forEach(it => l.appendChild(renderTaskCard(it, { mode: 'store', canSubmit: canSubmit, onDone: paint })));
    return l;
  }

  paint();
  wrap.appendChild(periodBar); wrap.appendChild(filterBar); wrap.appendChild(statusLabel); wrap.appendChild(tabsBar); wrap.appendChild(listBox);
  window.__pageRefresh = paint;
  return wrap;
}

/* ---------------- 专项任务（与其他任务页同构的列表页） ---------------- */
function pageAllTasks() {
  const wrap = h('div');
  const canSubmit = !isStaffUser() || hasCap('store.tasks.submit');
  const filterSet = new Set();    // 状态多选（空 = 全部）
  const creatorSet = new Set();   // 发布人多选（空 = 全部）

  const filterBar = h('div', { style: { marginBottom: '10px' } });
  const tabsBar = h('div', { class: 'tabs' });
  const listBox = h('div');
  /* 筛选行标签（与发布人筛选行同宽，保证选项左对齐） */
  const statusLabel = h('div', { class: 'frow' }, [h('span', { class: 'flabel', text: '任务状态（可多选）：' })]);

  function creatorOptions() {
    const map = {};
    state.tasks.forEach(t => {
      if (t.status !== 'active' || t.cycle !== 'once' || !t.storeIds.includes(me.id)) return;
      if (!map[t.creatorId]) map[t.creatorId] = { v: t.creatorId, t: t.creatorName + '（' + t.dept + '）' };
    });
    return Object.values(map).sort((a, b) => a.t.localeCompare(b.t, 'zh'));
  }

  /** 本店全部专项任务实例：未完成在前（按截止时间升序），已完成在后（倒序） */
  function allItems() {
    const nowD = new Date();
    const out = [];
    state.tasks.forEach(t => {
      if (t.status !== 'active' || t.cycle !== 'once' || !t.storeIds.includes(me.id)) return;
      if (creatorSet.size && !creatorSet.has(String(t.dept || '未分部门'))) return;
      const due = new Date(t.deadline);
      const key = occKey(t, due);
      const rec = getRecord(t.id, me.id, key);
      out.push({ task: t, due: due, key: key, rec: rec, status: occStatus(due, t, rec, nowD) });
    });
    const w = x => (x.status === 'done' || x.status === 'late') ? 1 : 0;
    return out.sort((a, b) => (w(a) - w(b)) || (w(a) ? new Date(b.due) - new Date(a.due) : a.due - b.due));
  }

  function paint() {
    /* 发布人多选 chips */
    clear(filterBar);
    filterBar.appendChild(h('div', { class: 'frow' }, [
      h('span', { class: 'flabel', text: '任务发布人（可多选）：' }),
      creatorSet.size ? h('button', { class: 'btn btn-xs', onclick: () => { creatorSet.clear(); paint(); } }, '× 清除') : null,
      h('button', { class: 'btn btn-xs', style: { marginLeft: 'auto' }, onclick: () => { paint(); toast('已刷新'); } }, '↻ 刷新')
    ]));
    const opts = creatorOptions();
    filterBar.appendChild(opts.length ? chipMulti(opts, creatorSet, paint) : h('span', { class: 'fhint', text: '暂无专项任务' }));

    /* 状态多选页签 */
    const base = allItems();
    const doneN = base.filter(x => x.status === 'done' || x.status === 'late').length;
    const overdueN = base.filter(x => x.status === 'overdue').length;
    const dueN = base.filter(x => x.status === 'due').length;
    const redoN = base.filter(x => x.status === 'rejected' && openVerdict(x.rec) && openVerdict(x.rec).needRedo).length;
    clear(tabsBar);
    const defs = [
      ['unfinished', '未完成', base.length - doneN - redoN],
      ['due', '即将到期', dueN],
      ['overdue', '已逾期', overdueN],
      ['finished', '已完成', doneN],
      ['redo', '待重做', redoN]
    ];
    tabsBar.appendChild(h('div', {
      class: 'tab' + (filterSet.size === 0 ? ' active' : ''),
      onclick: () => { filterSet.clear(); paint(); }
    }, [h('span', { text: '全部状态' }), h('span', { class: 'cnt' }, String(base.length))]));
    defs.forEach(([k, label, n]) => tabsBar.appendChild(h('div', {
      class: 'tab' + (filterSet.has(k) ? ' active' : '') + (k === 'redo' ? ' tab-redo' : ''), onclick: () => { filterSet.has(k) ? filterSet.delete(k) : filterSet.add(k); paint(); }
    }, [label, h('span', { class: 'cnt' }, String(n))])));

    const stOk = x => x.status === 'done' || x.status === 'late';
    const stRedo2 = x => { const v = x.rec ? openVerdict(x.rec) : null; return !!v && v.needRedo; };
    let items = base;
    if (filterSet.size) {
      items = base.filter(x =>
        (filterSet.has('unfinished') && !stOk(x) && !stRedo2(x)) ||
        (filterSet.has('redo') && stRedo2(x)) ||
        (filterSet.has('finished') && stOk(x)) ||
        filterSet.has(x.status));
    }
    clear(listBox);
    if (!items.length) {
      listBox.appendChild(emptyNode(creatorSet.size || filterSet.size ? '当前筛选下没有专项任务' : '暂无专项任务；每日 / 每周 / 每月必做请看对应任务页', '🎯'));
    } else {
      const l = h('div', { class: 'task-list' });
      items.forEach(it => l.appendChild(renderTaskCard(it, { mode: 'store', canSubmit: canSubmit, onDone: paint })));
      listBox.appendChild(l);
      listBox.appendChild(h('p', { class: 'fhint', style: { margin: '10px 2px 0' } },
        '未完成的专项任务按截止时间置顶；每日 / 每周 / 每月必做请看对应任务页'));
    }
  }

  paint();
  wrap.appendChild(filterBar); wrap.appendChild(statusLabel); wrap.appendChild(tabsBar); wrap.appendChild(listBox);
  window.__pageRefresh = paint;
  return wrap;
}

/* ---------------- 我的提需 ---------------- */
function pageMyDemands() {
  const wrap = h('div');
  const groupSet = new Set();   // 状态多选（空 = 全部）
  const statBox = h('div');
  const tabsBar = h('div', { class: 'tabs chip-tabs seg-track' });
  const listBox = h('div');
  const GROUP = {
    pending: d => d.status === 'pending',
    doing: d => d.status === 'approved' || d.status === 'assigned',
    done: d => d.status === 'completed' || d.status === 'confirmed',
    rejected: d => d.status === 'rejected',
    archived: d => !!d.archivedAt
  };
  const GROUP_DEFS = [['pending', '待评估'], ['doing', '处理中'], ['done', '已完成'], ['rejected', '已驳回'], ['archived', '已归档']];
  /* 多个状态取并集 */
  const passFilter = d => groupSet.size === 0 || GROUP_DEFS.some(([k]) => groupSet.has(k) && GROUP[k](d));
  function paint() {
    /* 默认不含归档；选中「已归档」时只看归档的 */
    const allMine = state.demands.filter(d => !d.deletedAt && d.storeId === me.id);
    const mine = allMine.filter(d => groupSet.has('archived') ? !!d.archivedAt : !d.archivedAt);
    clear(statBox);
    const fig = (val, label) => h('div', { class: 'kpi' }, [
      h('div', { class: 'kpi-v', text: String(val) }),
      h('div', { class: 'kpi-l', text: label })
    ]);
    const LD = {
      all: M2() ? '累计提交' : '累计提交需求',
      pending: M2() ? '待评估' : '待管委会评估',
      doing: '处理中',
      done: M2() ? '已解决' : '已解决归档'
    };
    statBox.appendChild(h('div', { class: 'kpi-strip' }, [
      fig(mine.length, LD.all),
      fig(mine.filter(GROUP.pending).length, LD.pending),
      fig(mine.filter(GROUP.doing).length, LD.doing),
      fig(mine.filter(GROUP.done).length, LD.done)
    ]));
    clear(tabsBar);
    tabsBar.appendChild(h('div', {
      class: 'tab' + (groupSet.size === 0 ? ' active' : ''),
      onclick: () => { groupSet.clear(); paint(); }
    }, [h('span', { text: '全部状态' }), h('span', { class: 'cnt' }, String(mine.length))]));
    GROUP_DEFS.forEach(([k, l]) => {
      tabsBar.appendChild(h('div', {
        class: 'tab' + (groupSet.has(k) ? ' active' : ''),
        onclick: () => { groupSet.has(k) ? groupSet.delete(k) : groupSet.add(k); paint(); }
      }, [l, h('span', { class: 'cnt' }, String(allMine.filter(GROUP[k]).length))]));
    });
    const list = mine.filter(passFilter).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    clear(listBox);
    if (!list.length) listBox.appendChild(emptyNode(groupSet.size ? '所选状态下没有需求' : '这里还没有需求记录', '✉'));
    else {
      const l = h('div', { class: 'task-list' });
      list.forEach(d => l.appendChild(renderDemandCard(d, {
        onDeleted: paint,
        onClick: () => openDemandDetail(findDemand(d.id), { allowStoreConfirm: true, onAction: paint })
      })));
      listBox.appendChild(l);
    }
  }
  setPageActions([
    h('button', { class: 'btn btn-sm btn-primary', onclick: () => openNewDemandModal(paint) }, '+ 提交新需求')
  ]);
  paint();
  if (M2()) {
    wrap.appendChild(h('div', { class: 'mf-bar' }, [
      filterPill({
        label: '状态', value: groupSet.size === 0 ? '全部'
          : groupSet.size === 1 ? ((GROUP_DEFS.find(g => g[0] === Array.from(groupSet)[0]) || [0, '已选'])[1])
            : '已选 ' + groupSet.size + ' 项',
        active: groupSet.size > 0, count: groupSet.size || '',
        onClick: () => openFilterSheet({
          title: '需求状态', multi: true,
          options: GROUP_DEFS.map(([k, t]) => ({ v: k, t: t })),
          selected: groupSet, onChange: () => paint()
        })
      })
    ]));
  } else {
    wrap.appendChild(h('div', { class: 'flt-bar' }, [
      h('div', { class: 'flt-group flt-seg' }, [h('span', { class: 'flt-gl', text: '状态' }), tabsBar])
    ]));
  }
  wrap.appendChild(statBox); wrap.appendChild(listBox);
  window.__pageRefresh = paint;
  return wrap;
}

/* existing 有值 = 驳回后修改重提（预填原内容，保存后回到待评估） */
function openNewDemandModal(onDone, existing) {
  const isEdit = !!existing;
  const title = inputNode({ value: isEdit ? existing.title : '', placeholder: '一句话说清需求，例如：申请增加一台卡牌补货展示柜' });
  const desc = textareaNode({ rows: '5', value: isEdit ? existing.desc : '', placeholder: '背景 + 具体诉求 + 期望结果，写得越具体，管委会评估越快' });
  const deptSel = selectNode([{ v: '', t: '不限部门（由管委会决定）' }].concat(state.departments.map(d => ({ v: d, t: d }))), isEdit ? (existing.targetDept || '') : '');
  const images = isEdit && existing.images ? existing.images.slice() : [];
  const links = isEdit && existing.links ? existing.links.slice() : [];
  let saving = false;
  const inst = openModal({
    title: isEdit ? '修改需求' : '提交新需求',
    sub: isEdit ? '原需求被驳回，修改后将重新进入待评估，管委会会重新审核' : '提交后由管委会成员评估，通过即派发责任人',
    body: h('div', {}, [
      fgroup('需求标题', title, null, true),
      fgroup('需求描述', desc, '建议写明：现状 / 影响 / 期望解决方式 / 期望时间', true),
      fgroup('期望对接部门', deptSel, '不确定可留空，由管委会指定'),
      fgroup('图片（可选）', imgUploader(images, null, 30)),
      fgroup('相关链接（可选）', linkEditor(links, null))
    ]),
    footer: [
      h('button', { class: 'btn', onclick: () => inst.close() }, '取消'),
      h('button', {
        class: 'btn btn-primary', onclick: async () => {
          if (saving) return;
          if (!title.value.trim()) { toast('请填写需求标题', 'err'); return; }
          if (!desc.value.trim()) { toast('请填写需求描述', 'err'); return; }
          const payload = {
            title: title.value.trim(), desc: desc.value.trim(), targetDept: deptSel.value,
            images: images.slice(), links: links.filter(l => l.url)
          };
          saving = true;
          try {
            if (isEdit) {
              await resubmitDemand(existing.id, payload);
              inst.close();
              toast('已修改并重新提交，等待管委会重新评估', 'ok');
            } else {
              await createDemand(payload);
              inst.close();
              toast('需求已提交，等待管委会评估', 'ok');
            }
            onDone && onDone();
          } catch (err) {
            toast('提交失败：' + (err && err.message ? err.message : '请重试'), 'err');
          } finally {
            saving = false;
          }
        }
      }, isEdit ? '保存并重新提交' : '提交需求')
    ]
  });
}

/* ---------------- 门店数据 ---------------- */
function pageStoreStats() {
  const wrap = h('div');
  let days = 30;
  const body = h('div');
  async function paint() {
    clear(body);
    try { await ensureStatsRecords(days); } catch (e) {}
    const c = storeCompletion(me.id, days);
    const ov = companyOverview(days);
    const rank = ov.rows.slice().sort((a, b) => b.rate - a.rate);
    const myRank = rank.findIndex(r => r.storeId === me.id) + 1;
    /* 人员账号只拿到本店数据，排名没有意义（1/1）→ 不显示，避免误导 */
    const solo = (state.stores || []).length <= 1;
    const acfg = getAssessCfg();
    const asc = storeAssessScore(c, acfg);
    const noScore = asc.noData === true;

    if (M2()) {
      /* 手机端：结论先行（考核得分 + 排名），其余数字分两组、各一行 */
      body.appendChild(h('div', { class: 'm2-hero' }, [
        h('div', { class: 'mh-top' }, [
          h('span', { class: 'mh-k', text: '考核得分' }),
          h('span', { class: 'mh-v ' + (noScore ? '' : asc.pass ? 'ok' : 'bad'), text: noScore ? '不评分' : asc.pass ? '合格' : '不合格' })
        ]),
        h('div', { class: 'mh-num' }, [h('b', {}, noScore ? '—' : String(asc.total)), h('span', { text: ' 分' })]),
        h('div', { class: 'mh-sub', text: solo ? '本店视角 · 不含其它门店' : ('全区完成率排名 ' + myRank + ' / ' + ov.rows.length) })
      ]));
      body.appendChild(h('div', { class: 'm2-sec', text: '本周期任务' }));
      body.appendChild(h('div', { class: 'm2-inline' }, [
        h('span', { class: 'mi' }, [h('span', { class: 'mk', text: '应完成' }), h('span', { class: 'mv', text: String(c.expected) })]),
        h('span', { class: 'mi' }, [h('span', { class: 'mk', text: '已完成' }), h('span', { class: 'mv', text: String(c.done) })]),
        h('span', { class: 'mi' }, [h('span', { class: 'mk', text: '完成率' }), h('span', { class: 'mv', text: c.rate.toFixed(1) + '%' })]),
        h('span', { class: 'mi' }, [h('span', { class: 'mk', text: '按时率' }), h('span', { class: 'mv', text: c.ontimeRate.toFixed(1) + '%' })])
      ]));
    } else body.appendChild(statRow(solo ? 5 : 6, [
      statNode(String(c.expected), '应完成任务数（近' + days + '天）'),
      statNode(String(c.done), '已完成', 'ok'),
      statNode(c.rate.toFixed(1) + '%', '完成率', c.rate >= 90 ? 'ok' : c.rate >= 75 ? 'warn' : 'danger'),
      statNode(c.ontimeRate.toFixed(1) + '%', '按时完成率', c.ontimeRate >= 85 ? 'ok' : c.ontimeRate >= 70 ? 'warn' : 'danger'),
      solo ? null : statNode(myRank + ' / ' + ov.rows.length, '全区完成率排名', myRank <= 2 ? 'ok' : myRank > ov.rows.length - 2 ? 'danger' : 'info'),
      statNode(noScore ? '—' : asc.total + ' 分', noScore ? '考核得分（本期无任务）' : '考核得分（' + (asc.pass ? '≥' + acfg.passLine + ' 合格' : '不合格') + '）', noScore ? 'info' : asc.pass ? 'ok' : 'danger')
    ]));
    body.appendChild(h('div', { class: 'fhint', style: { margin: '-4px 0 4px' },
      text: noScore ? '本期没有应完成任务，不评分'
        : '得分 = 四周期加权分 ' + asc.weighted.toFixed(1) + ' - 警告扣分 ' + asc.warningDeduct.toFixed(1)
          + ' · 规则由管理公司在「考核设置」中配置'
          + (c.excused ? ' · 含延期获批 ' + c.excused + ' 次，已视同按时' : '') }));

    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' } });
    grid.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [h('h3', {}, '各周期完成率')])]),
      h('div', { class: 'card-body' }, barChart([
        { name: '每日必做', value: c.byCycle.daily.rate, text: c.byCycle.daily.rate.toFixed(1) + '%　(' + c.byCycle.daily.done + '/' + c.byCycle.daily.expected + ')' },
        { name: '每周必做', value: c.byCycle.weekly.rate, text: c.byCycle.weekly.rate.toFixed(1) + '%　(' + c.byCycle.weekly.done + '/' + c.byCycle.weekly.expected + ')', color: 'var(--brand)' },
        { name: '每月必做', value: c.byCycle.monthly.rate, text: c.byCycle.monthly.rate.toFixed(1) + '%　(' + c.byCycle.monthly.done + '/' + c.byCycle.monthly.expected + ')', color: 'var(--brand)' },
        { name: '专项任务', value: c.byCycle.once.rate, text: c.byCycle.once.rate.toFixed(1) + '%　(' + c.byCycle.once.done + '/' + c.byCycle.once.expected + ')', color: 'var(--brand)' }
      ], { max: 100 }))
    ]));
    grid.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('div', {}, [h('h3', {}, '任务结果构成')])]),
      h('div', { class: 'card-body' }, donutChart([
        { label: '按时完成' + (c.excused ? '（含延期获批）' : ''), value: c.ontime, color: 'var(--ok)' },
        { label: '逾期完成', value: c.late, color: 'var(--warn)' },
        { label: '未完成/逾期未交', value: c.missed, color: 'var(--danger)' }
      ], { centerLabel: '任务实例' }))
    ]));
    body.appendChild(h('div', { class: 'mt14' }, grid));

    const tr = c.trend.slice(-14);
    body.appendChild(h('div', { class: 'card mt14' }, [
      h('div', { class: 'card-head' }, [
        h('div', {}, [h('h3', {}, '近 14 天每日完成率')]),
        h('span', { class: 'cd', text: '柱高 = 当日应完成任务的完成比例' })
      ]),
      h('div', { class: 'card-body' }, [
        sparkNode(tr.map(t => ({ label: t.day, v: pct(t.done, t.expected) }))),
        h('div', { class: 'row', style: { justifyContent: 'space-between', marginTop: '7px' } },
          tr.map(t => h('span', { style: { flex: '1', textAlign: 'center', fontSize: '9.5px', color: 'var(--text-3)' }, text: t.day.slice(5) })))
      ])
    ]));

    const tbl = h('table', { class: 'tbl' }, [
      h('thead', {}, h('tr', {}, [h('th', {}, '门店'), h('th', {}, '城市'), h('th', { class: 'num' }, '应完成'), h('th', { class: 'num' }, '已完成'), h('th', { class: 'num' }, '完成率'), h('th', { class: 'num' }, '按时率'), h('th', { class: 'num' }, '逾期完成'), h('th', { class: 'num' }, '未完成')])),
      h('tbody', {}, rank.map(r => h('tr', { style: r.storeId === me.id ? { background: 'var(--brand-50)', fontWeight:'700' } : null }, [
        h('td', {}, r.store.name + (r.storeId === me.id ? '（本店）' : '')),
        h('td', {}, r.city),
        h('td', { class: 'num' }, String(r.expected)),
        h('td', { class: 'num' }, String(r.done)),
        h('td', { class: 'num' }, r.rate.toFixed(1) + '%'),
        h('td', { class: 'num' }, r.ontimeRate.toFixed(1) + '%'),
        h('td', { class: 'num' }, String(r.late)),
        h('td', { class: 'num' }, String(r.missed))
      ])))
    ]);
    body.appendChild(h('div', { class: 'sub-group' }, [h('h4', {}, '全区门店完成情况对比'), h('div', { class: 'tbl-wrap' }, tbl)]));
  }
  const toolBar = h('div', { class: 'row', style: { marginBottom: '12px', flexWrap: 'wrap', gap: '10px', alignItems: 'center' } }, [
    selectNode([{ v: 7, t: '近 7 天' }, { v: 30, t: '近 30 天' }, { v: 60, t: '近 60 天' }], days, {
      style: { width: '130px' }, onchange: e => { days = Number(e.target.value); paint(); }
    }),
    h('button', { class: 'btn btn-sm', style: { marginLeft: 'auto' }, onclick: exportStoreStats }, '导出 CSV')
  ]);
  paint();
  wrap.appendChild(toolBar); wrap.appendChild(body);
  window.__pageRefresh = paint;
  return wrap;
}
async function exportStoreStats() {
  const days = 30;
  try { await ensureStatsRecords(days); } catch (e) {}
  const rows = [['门店', '城市', '应完成', '已完成', '完成率%', '按时完成', '按时率%', '逾期完成', '未完成']];
  companyOverview(days).rows.forEach(r => rows.push([r.store.name, r.city, r.expected, r.done, r.rate.toFixed(1), r.ontime, r.ontimeRate.toFixed(1), r.late, r.missed]));
  downloadText('门店任务完成情况_' + ymd(new Date()) + '.csv', toCsv(rows));
  toast('已导出 CSV', 'ok');
}

/* ---------------- 门店端路由表 ---------------- */
const PAGE_STORE = {
  workbench: () => pageWorkbench(),
  tasks: () => pageStoreTasks(),
  more: () => pageMore(),
  once: () => pageAllTasks(),
  demands: () => pageMyDemands(),
  contacts: () => pageContacts(),
  mystats: () => pageStoreStats()
};

/* ---------------- 更多（手机端未放进底部导航的页面） ---------------- */
function pageMore() {
  const wrap = h('div');
  /* 工作台（2026-11-16）：电脑上在左侧导航最下面，手机上收进这里 */
  let items;
  if (isStaffUser()) {
    /* 人员身份：按 caps 列，别把人送进不存在的页（2026-12-14 整页回旧版式） */
    items = [];
    if (hasCap('store.stats')) items.push(['mystats', '我的数据', '任务完成率、按时率、考核得分']);
    if (hasCap('store.log')) items.push(['staff-log', '系统日志', '本店人员与账号的操作记录']);
    if (hasCap('workbench')) items.push(['workbench', '工作台', '常用工具集中在这里']);
  } else {
    items = isStore()
      ? [['mystats', '我的数据', '任务完成率、按时率、考核得分'],
         ['workbench', '工作台', '常用工具集中在这里']]
      : [['hq-excuses', '逾期审批', '审批我发布任务的延期理由'],
         ['hq-contacts', '通讯录', '各部门对接人与电话'],
         ['hq-stats', '数据统计与考核', '全区完成率、门店排名与考核规则'],
         ['admin', '管理员后台', '门店与分区 · 账号（手机端只读）'],
         ['workbench', '工作台', '常用工具集中在这里']];
  }
  const list = h('div', { class: 'more-list' });
  items.forEach(([id, name, desc]) => {
    list.appendChild(h('div', { class: 'more-row', onclick: () => go(id) }, [
      h('div', { class: 'mr-body' }, [
        h('div', { class: 'mr-n', text: name }),
        h('div', { class: 'mr-d', text: desc })
      ]),
      h('span', { class: 'mr-go', text: '\u203a' })
    ]));
  });
  wrap.appendChild(list);
  wrap.appendChild(h('p', { class: 'fhint', style: { margin: '12px 2px 0' } },
    (isStore() || isStaffUser()) ? '工作台、我的数据放在这里；任务与通讯录在底部导航'
                                 : '审批、通讯录、数据统计与考核、管理员后台、工作台放在这里；常用三页在底部导航'));
  return wrap;
}
