/* =========================================================
   view-excuses.js — 逾期理由审批（任务发布人）
   规则（2026-12-31）：
     · 门店逾期提交时填了原因 → 生成待审批申请，只提示这条任务的发布人
     · 待审批期间仍按逾期计；其他账号（含管委会/管理员）不能代批
     · 发布人通过 → 本次视同按时（按正常提交计，计入按时率、不扣逾期分）
     · 发布人驳回 → 本次仍按逾期提交计
     · 修改提交、撤销重交或进入下一期都会产生新的提交版本，旧审批不沿用
   ========================================================= */

function _excuseDateText(v) {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? '—' : ymdhm(d);
}

/** 发布人待审批队列：只列「我发布的且当前申请为 pending」的记录，跨期也保留。 */
function pendingExcuseEntries() {
  if (!me || !state || !isHq()) return [];
  const out = [];
  (state.records || []).forEach((rec) => {
    if (!rec || !rec.late) return;
    const ex = excuseLatest(rec);
    if (!ex || ex.status !== 'pending') return;
    const t = findTask(rec.taskId);
    if (!t || t.redacted || t.creatorId !== me.id) return;
    const st = getStore(rec.storeId);
    out.push({
      task: t, rec: rec, excuse: ex,
      storeName: st ? st.name : (rec.byStore || rec.storeId),
    });
  });
  out.sort((a, b) => {
    const ta = new Date(a.excuse.submittedAt || a.rec.doneAt || 0).getTime();
    const tb = new Date(b.excuse.submittedAt || b.rec.doneAt || 0).getTime();
    return ta - tb;
  });
  return out;
}

function pendingExcuseCount() {
  return pendingExcuseEntries().length;
}

function pendingExcusesForTask(taskId) {
  if (!me || !state || !isHq()) return 0;
  let n = 0;
  (state.records || []).forEach((rec) => {
    if (!rec || rec.taskId !== taskId || !rec.late) return;
    const ex = excuseLatest(rec);
    if (ex && ex.status === 'pending') n++;
  });
  return n;
}

/** 在提交记录里展示一笔延期申请的状态、理由与审批留痕。
    理由原文只对申请门店、任务发布人、管理员下发；其他人拿到的是无 reason 的版本。 */
function excuseSummaryNode(rec) {
  const e = excuseLatest(rec);
  if (!e) return null;
  const meta = e.status === 'approved'
    ? { cls: 'is-approved', label: '延期已批准 · 视同按时', tag: 'tag-green' }
    : e.status === 'rejected'
      ? { cls: 'is-rejected', label: '延期已驳回 · 仍计逾期', tag: 'tag-red' }
      : e.status === 'pending'
        ? { cls: 'is-pending', label: '待发布人审批 · 暂计逾期', tag: 'tag-yellow' }
        : null;
  if (!meta) return null;
  /* 其他总部人员收到的是脱敏状态（没有提交人/审批人/时间）；没留痕就只显示状态标签。 */
  const trace = e.status === 'pending'
    ? (e.submittedAt ? ((e.submittedByName || '门店') + ' 于 ' + _excuseDateText(e.submittedAt) + ' 提交') : '')
    : (e.decidedAt ? ((e.decidedByName || '发布人') + ' 于 ' + _excuseDateText(e.decidedAt)
      + (e.status === 'approved' ? ' 批准' : ' 驳回')) : '');
  const hasReason = typeof e.reason === 'string' && e.reason.length > 0;
  return h('div', { class: 'excuse-note ' + meta.cls, dataset: { excuseId: e.id || '' } }, [
    h('div', { class: 'excuse-note-head' }, [
      tagNode(meta.label, meta.tag),
      trace ? h('span', { class: 'excuse-note-meta', text: trace }) : null,
    ]),
    hasReason ? h('div', { class: 'excuse-note-reason' }, [
      h('span', { class: 'excuse-note-k', text: '延期原因：' }),
      h('span', { class: 'excuse-note-v', text: e.reason }),
    ]) : null,
  ]);
}

/** 总部「逾期审批」页：发布人查看理由并一键通过 / 驳回。 */
function pageHqExcuses() {
  const wrap = h('div', { class: 'excuse-page' });

  function paint() {
    clear(wrap);
    if (!isHq()) {
      const denied = emptyNode('只有任务发布人可以审批延期理由', null, 'shield');
      denied.classList.add('excuse-empty'); denied.setAttribute('role', 'status');
      wrap.appendChild(denied);
      return;
    }
    const list = pendingExcuseEntries();
    if (!list.length) {
      const empty = emptyNode('没有待审批的逾期理由', null, 'checklist');
      empty.classList.add('excuse-empty'); empty.setAttribute('role', 'status'); empty.setAttribute('tabindex', '-1');
      wrap.appendChild(empty);
      return;
    }
    wrap.appendChild(h('div', { class: 'excuse-lead' }, [
      h('h2', { class: 'excuse-lead-t' }, ['待你审批 ', h('span', { class: 'excuse-lead-count', text: String(list.length) }), ' 条']),
      h('div', { class: 'excuse-lead-s', text: '只显示你发布的任务。通过前仍按逾期计，通过后才视同按时。' }),
    ]));

    const box = h('div', { class: 'excuse-list' });
    list.forEach((en) => {
      const t = en.task, rec = en.rec, e = en.excuse;
      const dueD = rec.due ? new Date(rec.due) : null;
      const submitD = e.submittedAt ? new Date(e.submittedAt) : new Date(rec.doneAt);
      let approveBtn = null, rejectBtn = null;

      async function decide(decision) {
        if (approveBtn) approveBtn.disabled = true;
        if (rejectBtn) rejectBtn.disabled = true;
        const cardEl = approveBtn && approveBtn.closest('.excuse-card');
        if (cardEl) cardEl.setAttribute('aria-busy', 'true');
        try {
          await Api.decideExcuse({
            taskId: rec.taskId, storeId: rec.storeId, periodKey: rec.periodKey,
            excuseId: e.id, decision: decision,
          });
          await reloadAfterVerdict();
          toast(decision === 'approve' ? '已通过，本次按正常提交计' : '已驳回，本次按逾期提交计', 'ok');
          /* 键盘连续审批：焦点交给下一条的主操作；全部处理完则落在空状态播报区。 */
          const next = document.querySelector('.excuse-card .excuse-actions .btn-primary')
            || document.querySelector('.excuse-empty[tabindex]');
          if (next) next.focus();
        } catch (err) {
          if (cardEl) cardEl.removeAttribute('aria-busy');
          if (document.body.contains(approveBtn)) {
            if (approveBtn) approveBtn.disabled = false;
            if (rejectBtn) rejectBtn.disabled = false;
          }
          toast(err.message || '审批失败', 'err');
          if (err.code === 'STALE_EXCUSE' || err.code === 'ALREADY_DECIDED' || err.code === 'VERSION_CONFLICT') {
            setTimeout(() => { reloadAfterVerdict(); }, 700);
          }
        }
      }

      approveBtn = h('button', {
        class: 'btn btn-sm btn-primary', type: 'button',
        onclick: () => confirmDialog({
          title: '确认审批通过？',
          message: en.storeName + ' 这次逾期提交的理由经你批准后，本次按正常提交计：计入按时率，不再按逾期扣分。此结论不可撤回。',
          okText: '确认通过',
          onOk: () => decide('approve'),
        }),
      }, '审批通过');
      rejectBtn = h('button', {
        class: 'btn btn-sm btn-danger', type: 'button',
        onclick: () => confirmDialog({
          title: '确认驳回？',
          message: en.storeName + ' 这次提交仍按逾期提交计：算完成，但计入逾期并照常扣分。此结论不可撤回。',
          danger: true, okText: '确认驳回',
          onOk: () => decide('reject'),
        }),
      }, '驳回');

      const viewBtn = h('button', {
        class: 'btn btn-sm btn-ghost', type: 'button',
        onclick: () => openStoreTaskDetail(t, {
          due: dueD, key: rec.periodKey, rec: rec, status: occStatus(dueD, t, rec, new Date()),
        }, { storeId: rec.storeId }),
      }, '查看提交内容');

      const info = (k, v) => h('div', { class: 'excuse-fact' }, [
        h('dt', { class: 'excuse-fact-k', text: k }),
        h('dd', { class: 'excuse-fact-v', text: v }),
      ]);
      const titleId = 'excuse-task-' + String(e.id || rec.id || '').replace(/[^a-zA-Z0-9_-]/g, '');

      box.appendChild(h('article', {
        class: 'excuse-card', dataset: { excuseId: e.id || '', taskId: t.id || '', storeId: rec.storeId || '' },
        'aria-labelledby': titleId,
      }, [
        h('div', { class: 'excuse-card-head' }, [
          h('div', { style: { minWidth: '0' } }, [
            h('h3', { class: 'excuse-task', id: titleId, text: t.title }),
            h('div', { class: 'excuse-meta', text: t.dept + ' · ' + (t.creatorName || '') + ' 发布 · ' + (CYCLE_LABEL[t.cycle] || '') }),
          ]),
          tagNode('待审批 · 暂计逾期', 'tag-yellow'),
        ]),
        h('dl', { class: 'excuse-facts' }, [
          info('门店', en.storeName),
          info('本期截止', _excuseDateText(dueD)),
          info('提交时间', _excuseDateText(submitD)),
          info('提交人', e.submittedByName || rec.byName || rec.by || '—'),
        ]),
        h('div', { class: 'excuse-reason' }, [
          h('div', { class: 'excuse-reason-k', text: '延期原因' }),
          h('div', { class: 'excuse-reason-v', text: e.reason || '（原文缺失，请刷新后重试）' }),
        ]),
        h('div', { class: 'excuse-actions', role: 'group', 'aria-label': '审批操作' }, [
          approveBtn, rejectBtn, viewBtn,
        ]),
      ]));
    });
    wrap.appendChild(box);
  }

  paint();
  window.__pageRefresh = paint;
  return wrap;
}
