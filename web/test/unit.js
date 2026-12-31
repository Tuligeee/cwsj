/* 图片能力 · 纯函数单元测试
   被测对象全部来自产品代码（util.js / ui.js），不是复制品：
   imgSrc、_vwSrc、fitImageSize、isImageFile，以及异步的 readImage 实际压缩结果。 */
(function () {
  var cases = [];

  function eq(actual, expected) {
    var a = JSON.stringify(actual), b = JSON.stringify(expected);
    return { ok: a === b, detail: a === b ? a : ('期望 ' + b + '，实际 ' + a) };
  }

  function t(group, name, fn) {
    var r;
    try { r = fn(); }
    catch (e) { r = { ok: false, detail: '抛错: ' + e.message }; }
    cases.push({ group: group, name: name, ok: !!r.ok, detail: r.detail == null ? '' : String(r.detail) });
  }

  /* ---------------- imgSrc：图片地址归一化 ---------------- */
  t('imgSrc', '普通相对路径不变', function () { return eq(imgSrc('uploads/a.jpg'), 'uploads/a.jpg'); });
  t('imgSrc', '去掉前导斜杠', function () { return eq(imgSrc('/uploads/a.jpg'), 'uploads/a.jpg'); });
  t('imgSrc', '剥掉 /cwsj/ 前缀', function () { return eq(imgSrc('/cwsj/uploads/a.jpg'), 'uploads/a.jpg'); });
  t('imgSrc', '剥掉 /cwsj/cwsj/ 双层前缀', function () { return eq(imgSrc('/cwsj/cwsj/uploads/202610/x.jpg'), 'uploads/202610/x.jpg'); });
  t('imgSrc', '剥掉 /cwsj/cwsj-stg/ 混合前缀', function () { return eq(imgSrc('/cwsj/cwsj-stg/uploads/a.jpg'), 'uploads/a.jpg'); });
  t('imgSrc', '外链原样返回', function () { return eq(imgSrc('https://cdn.x.com/a.jpg'), 'https://cdn.x.com/a.jpg'); });
  t('imgSrc', '协议相对 // 原样返回', function () { return eq(imgSrc('//cdn.x.com/a.jpg'), '//cdn.x.com/a.jpg'); });
  t('imgSrc', 'data URL 原样返回', function () { return eq(imgSrc('data:image/png;base64,AAA'), 'data:image/png;base64,AAA'); });
  t('imgSrc', '空值返回空串', function () { return eq(imgSrc(null), ''); });
  t('imgSrc', '只有空白也返回空串', function () { return eq(imgSrc('   '), ''); });

  /* ---------------- _vwSrc：查看器里的地址判断 ---------------- */
  t('_vwSrc', 'blob URL 原样', function () { return eq(_vwSrc('blob:http://x/1'), 'blob:http://x/1'); });
  t('_vwSrc', '相对路径走 imgSrc 规则', function () { return eq(_vwSrc('/cwsj/uploads/a.jpg'), 'uploads/a.jpg'); });
  t('_vwSrc', '外链原样', function () { return eq(_vwSrc('http://x.com/a.png'), 'http://x.com/a.png'); });

  /* ---------------- fitImageSize：压缩尺寸 ---------------- */
  t('fitImageSize', '4000×3000 → 1920×1440', function () { return eq(fitImageSize(4000, 3000, 1920), { w: 1920, h: 1440 }); });
  t('fitImageSize', '小图不放大', function () { return eq(fitImageSize(800, 600, 1920), { w: 800, h: 600 }); });
  t('fitImageSize', '竖图按长边缩：1200×2400 → 960×1920', function () { return eq(fitImageSize(1200, 2400, 1920), { w: 960, h: 1920 }); });
  t('fitImageSize', '正方形 3000×3000 → 1920×1920', function () { return eq(fitImageSize(3000, 3000, 1920), { w: 1920, h: 1920 }); });
  t('fitImageSize', '刚好等于上限不动', function () { return eq(fitImageSize(1920, 1080, 1920), { w: 1920, h: 1080 }); });
  t('fitImageSize', '极端长图仍守上限', function () { return eq(fitImageSize(600, 12000, 1920), { w: 96, h: 1920 }); });
  t('fitImageSize', 'NaN / 缺参不崩', function () {
    var r = fitImageSize(NaN, undefined, 1920);
    return { ok: r.w === 0 && r.h === 0, detail: JSON.stringify(r) };
  });

  /* ---------------- isImageFile：可上传文件判定 ---------------- */
  t('isImageFile', 'image/png 为真', function () { return eq(isImageFile({ type: 'image/png' }), true); });
  t('isImageFile', 'image/jpeg 为真', function () { return eq(isImageFile({ type: 'image/jpeg' }), true); });
  t('isImageFile', 'application/pdf 为假', function () { return eq(isImageFile({ type: 'application/pdf' }), false); });
  t('isImageFile', '无 MIME 时看扩展名 .JPG', function () { return eq(isImageFile({ type: '', name: 'a.JPG' }), true); });
  t('isImageFile', '无 MIME 时看扩展名 .png', function () { return eq(isImageFile({ type: '', name: 'a.png' }), true); });
  t('isImageFile', '无 MIME 时看扩展名 .txt', function () { return eq(isImageFile({ type: '', name: 'a.txt' }), false); });
  t('isImageFile', '空对象为假', function () { return eq(isImageFile({}), false); });
  t('isImageFile', 'null 为假', function () { return eq(isImageFile(null), false); });

  /* ---------------- 判定状态：openVerdict / warnCountOf ---------------- */
  var V1 = { kind: 'fail', at: '2026-11-14T02:00:00Z', reason: '照片糊', needRedo: true, redoDue: '2026-11-15T02:00:00Z', resolvedAt: null };
  var V2 = { kind: 'warn', at: '2026-11-14T03:00:00Z', reason: '', needRedo: false, resolvedAt: '2026-11-14T04:00:00Z' };

  t('verdict', '没有判定返回 null', function () { return eq(openVerdict({}), null); });
  t('verdict', 'null 记录不崩', function () { return eq(openVerdict(null), null); });
  t('verdict', '未结案的判定原样返回', function () {
    var r = openVerdict({ verdicts: [V1] });
    return { ok: r === V1, detail: r && r.kind };
  });
  t('verdict', '已结案的判定不算未结案', function () { return eq(openVerdict({ verdicts: [V2] }), null); });
  t('verdict', '多条时取最新的未结案那条', function () {
    var b = { kind: 'fail', at: 'x', resolvedAt: null };
    return { ok: openVerdict({ verdicts: [V2, b] }) === b, detail: '' };
  });
  t('warning', '没有判定时次数为 0', function () { return eq(warnCountOf({}), 0); });
  t('warning', '只数警告、不数不合格', function () { return eq(warnCountOf({ verdicts: [V1, V2] }), 1); });
  t('warning', '两条警告计 2 次（含已结案）', function () {
    return eq(warnCountOf({ verdicts: [V2, { kind: 'warn', at: 'y', resolvedAt: null }] }), 2);
  });

  /* ---------------- 考核计分：assessScore ---------------- */
  var CFG = { mode: 'ratio', base: 100, completionWeight: 50, ontimeWeight: 30, lateSubmitDeduct: 2, overdueMissDeduct: 5, warnDeduct: 5, passLine: 60 };
  t('assessScore', '满分 → 100', function () {
    return eq(assessScore(CFG, { rate: 100, ontimeRate: 100 }).total, 100);
  });
  t('assessScore', '一条警告扣 5 分', function () {
    return eq(assessScore(CFG, { rate: 100, ontimeRate: 100, warnN: 1 }).total, 95);
  });
  t('assessScore', '警告分可配成 0（不扣）', function () {
    return eq(assessScore(Object.assign({}, CFG, { warnDeduct: 0 }), { rate: 100, ontimeRate: 100, warnN: 3 }).total, 100);
  });
  t('assessScore', '逾期未交 2 次 + 警告 1 次 = 100 − 10 − 5', function () {
    return eq(assessScore(CFG, { rate: 100, ontimeRate: 100, missed: 2, warnN: 1 }).total, 85);
  });
  t('assessScore', '缺字段不产生 NaN', function () {
    var r = assessScore(CFG, {});
    return { ok: !isNaN(r.total), detail: String(r.total) };
  });
  t('assessScore', '扣分超过基础分时封底 0', function () {
    return eq(assessScore(CFG, { rate: 0, ontimeRate: 0, missed: 100, warnN: 10 }).total, 0);
  });
  t('assessScore', '合格线判定跟着总分走', function () {
    var ok = assessScore(CFG, { rate: 100, ontimeRate: 100 }).pass;
    var no = assessScore(CFG, { rate: 0, ontimeRate: 0, missed: 20 }).pass;
    return { ok: ok === true && no === false, detail: ok + '/' + no };
  });

  /* ---------------- 新口径：四周期权重与分档未交扣分 ---------------- */
  var NCFG = {
    mode: 'ratio', base: 100, completionWeight: 60, ontimeWeight: 40,
    lateSubmitDeduct: 1, warnDeduct: 5, passLine: 60,
    cycleWeights: { daily: 20, weekly: 20, monthly: 30, once: 30 },
    cycleMissDeduct: { daily: 1, weekly: 2, monthly: 3, once: 5 }
  };
  function cyc(e, d, o, l, m, r) {
    return { expected: e, done: d, ontime: o, late: l, missed: m, rejected: r || 0 };
  }
  t('assessScore/cycle', '单周期满分 → 100', function () {
    var r = assessScore(NCFG, { byCycle: { daily: cyc(10, 10, 10, 0, 0) } });
    return eq(r.total, 100);
  });
  t('assessScore/cycle', '每日未交 1 次扣 1 分', function () {
    var r = assessScore(NCFG, { byCycle: { daily: cyc(10, 9, 9, 0, 1) } });
    return eq(r.total, 89);
  });
  t('assessScore/cycle', '每日未交 1 次与专项未交 1 次扣分不同', function () {
    var r = assessScore(NCFG, { byCycle: {
      daily: cyc(10, 9, 9, 0, 1),
      once: cyc(2, 1, 1, 0, 1)
    } });
    return eq(r.total, 62.6);
  });
  t('assessScore/cycle', '警告在总分扣 5 分', function () {
    var r = assessScore(NCFG, { byCycle: { daily: cyc(10, 10, 10, 0, 0) }, warnN: 1 });
    return eq(r.total, 95);
  });
  t('assessScore/cycle', '待重做不触发未交扣分', function () {
    var r = assessScore(NCFG, { byCycle: { daily: cyc(10, 8, 8, 0, 0, 2) } });
    return eq(r.total, 80);
  });
  t('assessScore/cycle', '没有任务时返回不评分', function () {
    var r = assessScore(NCFG, { byCycle: {} });
    return { ok: r.noData === true && r.total === 0, detail: JSON.stringify({ noData: r.noData, total: r.total }) };
  });
  t('assessScore/cycle', '阶梯得分已删除，mode=step 仍按比例算', function () {
    var r = assessScore(Object.assign({}, NCFG, { mode: 'step' }), { byCycle: { daily: cyc(100, 94, 94, 0, 6) } });
    return eq(r.total, 88);
  });

  /* ---------------- 逾期理由与发布人审批（2026-12-31） ---------------- */
  var DUE = '2026-12-31T02:00:00.000Z';
  var REC_LATE_AT = '2026-12-31T02:05:00.000Z';
  t('excuse', '没有申请：真正按时不逾期', function () {
    var r = { late: false, doneAt: '2026-12-31T01:59:00.000Z' };
    return { ok: !isEffectivelyLate(r, DUE) && timelinessState(r, DUE) === 'ontime', detail: timelinessLabel(r, DUE) };
  });
  t('excuse', '普通逾期：仍按逾期', function () {
    var r = { late: true, doneAt: REC_LATE_AT };
    return { ok: isEffectivelyLate(r, DUE) && timelinessState(r, DUE) === 'late', detail: timelinessLabel(r, DUE) };
  });
  t('excuse', '待审批：暂计逾期', function () {
    var r = { late: true, doneAt: REC_LATE_AT, excuses: [{ status: 'pending' }] };
    return { ok: isEffectivelyLate(r, DUE) && timelinessState(r, DUE) === 'pending', detail: timelinessLabel(r, DUE) };
  });
  t('excuse', '审批通过：视同按时，但真实晚交仍保留', function () {
    var r = { late: true, doneAt: REC_LATE_AT, excuses: [{ status: 'approved' }] };
    return { ok: isActuallyLate(r, DUE) && !isEffectivelyLate(r, DUE) && timelinessState(r, DUE) === 'excused', detail: timelinessLabel(r, DUE) };
  });
  t('excuse', '审批驳回：仍按逾期', function () {
    var r = { late: true, doneAt: REC_LATE_AT, excuses: [{ status: 'rejected' }] };
    return { ok: isEffectivelyLate(r, DUE) && timelinessState(r, DUE) === 'rejected', detail: timelinessLabel(r, DUE) };
  });
  t('excuse', '旧批准被 superseded：不沿用旧结论', function () {
    var r = { late: true, doneAt: REC_LATE_AT, excuses: [{ status: 'approved' }, { status: 'superseded' }] };
    return { ok: isEffectivelyLate(r, DUE) && !isExcuseApproved(r), detail: timelinessLabel(r, DUE) };
  });
  t('excuse', '归档后重新申请 pending：旧批准不生效、新申请待审', function () {
    var r = { late: true, doneAt: REC_LATE_AT, excuses: [{ status: 'approved' }, { status: 'pending' }] };
    return { ok: isEffectivelyLate(r, DUE) && isExcusePending(r), detail: timelinessLabel(r, DUE) };
  });
  t('excuse', '老记录无 excuses 字段：按原口径，不报错', function () {
    return { ok: isEffectivelyLate({ late: true }, DUE) && !isExcusePending({}) && excuseLatest({}) === null, detail: '' };
  });

  /* ---------------- resolveStartDate：新建才顺延，编辑不动 ----------------
     2026-11-25 社保处理事故回归：每月 20 日的任务在 25 号被编辑保存，
     生效日被推到次月 1 日 → 本月全部门店「不适用」、门店端掉进「待生效」。 */
  var ND = '2026-11-25T10:00:00+08:00';   /* 周三 */
  t('resolveStartDate', '新建月任务：本月该日已过 → 顺延到次月 1 号', function () {
    return eq(resolveStartDate({ cycle: 'monthly', monthDay: 20, startDate: '2026-11-25', now: ND }), '2026-12-01');
  });
  t('resolveStartDate', '新建月任务：本月该日未到 → 保留', function () {
    return eq(resolveStartDate({ cycle: 'monthly', monthDay: 26, startDate: '2026-11-25', now: ND }), '2026-11-25');
  });
  t('resolveStartDate', '编辑月任务：本月该日已过也不动（社保处理回归）', function () {
    return eq(resolveStartDate({ isEdit: true, cycle: 'monthly', monthDay: 20, startDate: '2026-10-31', now: ND }), '2026-10-31');
  });
  t('resolveStartDate', '编辑周任务：本周该天已过也不动', function () {
    return eq(resolveStartDate({ isEdit: true, cycle: 'weekly', weekday: 1, startDate: '2026-11-16', now: ND }), '2026-11-16');
  });
  t('resolveStartDate', '新建周任务：本周该天已过 → 顺延到下个同星期', function () {
    return eq(resolveStartDate({ cycle: 'weekly', weekday: 1, startDate: '2026-11-25', now: ND }), '2026-11-30');
  });
  t('resolveStartDate', 'monthDay 超过当月天数时按月末算，不误顺延', function () {
    return eq(resolveStartDate({ cycle: 'monthly', monthDay: 31, startDate: '2026-11-25', now: ND }), '2026-11-25');
  });
  t('resolveStartDate', '每日 / 专项任务不顺延', function () {
    return eq([resolveStartDate({ cycle: 'daily', startDate: '2026-10-01', now: ND }),
      resolveStartDate({ cycle: 'once', startDate: '2026-10-01', now: ND })], ['2026-10-01', '2026-10-01']);
  });
  t('resolveStartDate', '没填开始日期 → 默认今天（本期没过的日子）', function () {
    return eq(resolveStartDate({ cycle: 'monthly', monthDay: 26, now: ND }), ymd(new Date()));
  });

  /* ---------------- 渲染 ---------------- */
  function render() {
    var rows = document.getElementById('rows');
    var pass = 0, fail = 0, curGroup = '';
    cases.forEach(function (c) {
      if (c.group !== curGroup) {
        curGroup = c.group;
        var head = document.createElement('tr');
        head.innerHTML = '<td colspan="3" class="grp">' + c.group + '</td>';
        rows.appendChild(head);
      }
      if (c.ok) pass++; else fail++;
      var tr = document.createElement('tr');
      tr.innerHTML = '<td>' + c.name + '</td>'
        + '<td class="' + (c.ok ? 'ok' : 'no') + '">' + (c.ok ? 'PASS' : 'FAIL') + '</td>'
        + '<td class="d">' + (c.detail || '') + '</td>';
      rows.appendChild(tr);
    });
    document.getElementById('sum').innerHTML =
      '<div class="card"><b>' + pass + '</b><span>通过</span></div>' +
      '<div class="card"><b style="color:#DC3D42">' + fail + '</b><span>失败</span></div>' +
      '<div class="card"><b>' + cases.length + '</b><span>总计</span></div>';
    window.__unitResult = { total: cases.length, passed: pass, failed: fail, cases: cases };
  }

  /* ---------------- 异步：readImage 真的压缩了吗 ---------------- */
  function makeJpegBlob(w, h) {
    return new Promise(function (res) {
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      var cx = cv.getContext('2d');
      cx.fillStyle = '#3D57D6'; cx.fillRect(0, 0, w, h);
      cv.toBlob(res, 'image/jpeg', 0.9);
    });
  }

  function measure(dataUrl) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () { res({ w: im.width, h: im.height }); };
      im.onerror = function () { rej(new Error('解码失败')); };
      im.src = dataUrl;
    });
  }

  async function readImageCase(name, w, h, check) {
    try {
      var blob = await makeJpegBlob(w, h);
      var dataUrl = await readImage(new File([blob], 'big.jpg', { type: 'image/jpeg' }));
      var sz = await measure(dataUrl);
      var r = check(sz, dataUrl);
      cases.push({ group: 'readImage（异步）', name: name, ok: !!r.ok, detail: r.detail });
    } catch (e) {
      cases.push({ group: 'readImage（异步）', name: name, ok: false, detail: '抛错: ' + e.message });
    }
  }

  (async function () {
    await readImageCase('4000×3000 压到长边 1920', 4000, 3000, function (sz) {
      return { ok: Math.max(sz.w, sz.h) === 1920, detail: sz.w + '×' + sz.h };
    });
    await readImageCase('1200×2400 竖图压到高 1920', 1200, 2400, function (sz) {
      return { ok: sz.h === 1920 && sz.w < sz.h, detail: sz.w + '×' + sz.h };
    });
    await readImageCase('800×600 小图不放大', 800, 600, function (sz) {
      return { ok: sz.w === 800 && sz.h === 600, detail: sz.w + '×' + sz.h };
    });
    await readImageCase('输出是 JPEG data URL', 1600, 1200, function (sz, d) {
      return { ok: /^data:image\/jpeg;base64,/.test(d), detail: d.slice(0, 32) + '…' };
    });

    try {
      await readImage(new File([new Uint8Array([1, 2, 3])], 'x.txt', { type: 'text/plain' }));
      cases.push({ group: 'readImage（异步）', name: '非图片文件被拒绝', ok: false, detail: '居然没报错' });
    } catch (e) {
      cases.push({ group: 'readImage（异步）', name: '非图片文件被拒绝', ok: /不是图片/.test(e.message), detail: e.message });
    }

    render();
  })();
})();
