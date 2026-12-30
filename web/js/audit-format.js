/* 操作日志展示层：把数据库里的动作代码与原始 detail 转成可读摘要。
   只做展示转换，不改写接口返回、筛选条件或原始数据；结构化记录保留完整原文供展开核对。 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AuditFormat = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const NB = '\u00a0';
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  function parseObject(text) {
    try {
      const v = JSON.parse(text);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch (_) { return null; }
  }

  /* detail 里的 JSON 不一定独占整段：例如 people.update 是「编号 姓名 {...}」，staff.provision 末尾还有「/ 停用 N」。 */
  function splitEmbeddedJson(raw) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    const data = parseObject(raw.slice(start, end + 1));
    if (!data) return null;
    return { prefix: raw.slice(0, start).trim(), suffix: raw.slice(end + 1).trim(), data };
  }

  function pretty(data) { return JSON.stringify(data, null, 2); }

  function normalizeUploadTail(tail) {
    let t = tail.replace(/\s+/g, ' ').replace(/→/g, ' → ').replace(/\s*→\s*/g, ' → ').trim();
    t = t.replace(/(\d+(?:\.\d+)?)(KB|MB|GB)\b/gi, '$1 $2');
    t = t.replace(/(\d+)s\b/g, '$1 秒');
    t = t.replace(/(\d+\s*(?:KB|MB|GB))\s+(\d+\s*秒)/i, '$1 · $2');
    /* 数值和单位用不换行空格粘住，窄屏换行时不会把 KB / 秒 单独甩到下一行。 */
    t = t.replace(/(\d+(?:\.\d+)?) (KB|MB|GB)\b/gi, '$1\u00a0$2');
    t = t.replace(/(\d+) 秒/g, '$1\u00a0秒');
    return t;
  }

  function formatUpload(raw) {
    const m = raw.match(/^\/uploads\/\d{6}\/(\S+)\s+(.+)$/);
    if (!m) return null;
    return m[1] + ' · ' + normalizeUploadTail(m[2]);
  }

  function formatTaskRecord(raw) {
    const memoAt = raw.indexOf(' · ');
    const head = memoAt >= 0 ? raw.slice(0, memoAt) : raw;
    const memo = memoAt >= 0 ? raw.slice(memoAt + 3).trim() : '';
    const segs = head.split('/');
    if (segs.length < 2 || !/^T_/.test(segs[0])) return null;
    const parts = ['任务' + NB + segs[0]];
    for (const s of segs.slice(1)) {
      if (!s) continue;
      let m = s.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(.+))?$/);
      if (m) { parts.push('期次' + NB + m[1]); if (m[2]) parts.push(m[2]); continue; }
      m = s.match(/^(\d{4}-W\d+)(?:\s+(.+))?$/);
      if (m) { parts.push('周次' + NB + m[1]); if (m[2]) parts.push(m[2]); continue; }
      m = s.match(/^once(?:\s+(.+))?$/);
      if (m) { parts.push('一次性任务'); if (m[1]) parts.push(m[1]); continue; }
      if (/^ST\d+$/.test(s)) { parts.push('门店' + NB + s); continue; }
      parts.push(s);
    }
    if (memo) parts.push(memo);
    return parts.join(' · ');
  }

  function formatStaffProvision(raw) {
    const p = splitEmbeddedJson(raw);
    if (!p || p.prefix) return null;
    const d = p.data;
    const parts = [];
    if (isNum(d.seen)) parts.push('通讯录' + NB + d.seen + NB + '人');
    if (isNum(d.created)) parts.push('新建' + NB + d.created);
    if (isNum(d.updated)) parts.push('更新' + NB + d.updated);
    const off = p.suffix.match(/停用\s*(\d+)/);
    if (off) parts.push('停用' + NB + off[1]);
    if (!parts.length) return null;
    return { summary: parts.join(' · '), rawDisplay: pretty(d) + (p.suffix ? '\n' + p.suffix : '') };
  }

  function formatDingAutoSync(raw) {
    const d = parseObject(raw);
    if (!d) return null;
    const parts = [];
    if (isNum(d.count)) parts.push('通讯录' + NB + d.count + NB + '人');
    if (isNum(d.created)) parts.push('新建' + NB + d.created);
    if (isNum(d.updated)) parts.push('更新' + NB + d.updated);
    if (isNum(d.deactivated)) parts.push('停用' + NB + d.deactivated);
    if (!parts.length) return null;
    return { summary: parts.join(' · '), rawDisplay: pretty(d) };
  }

  function formatDingRefresh(raw) {
    const m = raw.match(/^(\d+)\s*人\s*\/\s*(\d+)\s*部门\s*\/\s*停用\s*(\d+)$/);
    if (!m) return null;
    return m[1] + NB + '人 · ' + m[2] + NB + '个部门 · 停用' + NB + m[3];
  }

  function formatNotifyFlush(raw) {
    const d = parseObject(raw);
    if (!d) return null;
    const parts = [];
    if (isNum(d.sent)) parts.push('发送' + NB + d.sent + NB + '条');
    if (isNum(d.failed)) parts.push('失败' + NB + d.failed + NB + '条');
    if (isNum(d.delayed) && d.delayed) parts.push('延迟' + NB + d.delayed + NB + '条');
    if (d.msg) parts.push(str(d.msg));
    if (!parts.length && d.ok === true) parts.push('发送完成');
    if (!parts.length) return null;
    return { summary: parts.join(' · '), rawDisplay: pretty(d) };
  }

  /* 可读摘要 + 需要折叠的完整原文。tone 只标系统失败与被拒，正常业务动作不着色。 */
  function present(row, labels) {
    const r = row || {};
    const action = str(r.action);
    const rawName = str(r.name) || str(r.userId);
    let who = rawName || '系统';
    if (who.toLowerCase() === 'system') who = '系统';
    const rawOriginal = str(r.detail);
    const rawDetail = rawOriginal && rawOriginal !== rawName ? rawOriginal : '';
    const label = (labels && labels[action]) || action || '未知操作';
    const out = { action, label, who, status: '', summary: '', rawDisplay: '' };
    if (/\.fail$/.test(action)) out.status = '失败';
    else if (/\.deny$/.test(action)) out.status = '被拒';
    if (!rawDetail) return out;

    let summary = '';
    let rawDisplay = '';

    if (action === 'img.upload' || action === 'video.upload') {
      const s = formatUpload(rawDetail);
      if (s) { out.summary = s; return out; }
    }

    if (/^record\./.test(action)) {
      const s = formatTaskRecord(rawDetail);
      if (s) { out.summary = s; return out; }
    }

    if (action === 'staff.provision') {
      const f = formatStaffProvision(rawDetail);
      if (f) { out.summary = f.summary; out.rawDisplay = f.rawDisplay; return out; }
    }
    if (action === 'ding.auto_sync') {
      const f = formatDingAutoSync(rawDetail);
      if (f) { out.summary = f.summary; out.rawDisplay = f.rawDisplay; return out; }
    }
    if (action === 'ding.refresh') {
      const s = formatDingRefresh(rawDetail);
      if (s) { out.summary = s; return out; }
    }
    if (action === 'notify.clearDry' && /^\d+$/.test(rawDetail)) {
      out.summary = '清理' + NB + rawDetail + NB + '条';
      return out;
    }
    if (action === 'notify.flush') {
      const f = formatNotifyFlush(rawDetail);
      if (f) { out.summary = f.summary; out.rawDisplay = f.rawDisplay; return out; }
    }

    /* 其余带 JSON 的记录：摘要只留可读前缀，完整字段折叠到详情里，原始数据不丢。 */
    const emb = splitEmbeddedJson(rawDetail);
    if (emb) {
      let lead = emb.prefix;
      if (action === 'people.update') {
        const pm = lead.match(/^(\S+)\s+(.+)$/);
        if (pm) lead = pm[2] + '（' + pm[1] + '）';
      }
      out.summary = lead;
      out.rawDisplay = pretty(emb.data) + (emb.suffix ? '\n' + emb.suffix : '');
      return out;
    }

    out.summary = rawDetail;
    return out;
  }

  return { present: present };
});
