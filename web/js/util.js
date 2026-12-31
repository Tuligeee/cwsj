/* =========================================================
   util.js — 通用工具函数（无依赖，纯浏览器环境）
   ========================================================= */

const DAY_MS = 86400000;

/* ---------- DOM ---------- */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

function h(tag, attrs, children) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset' && typeof v === 'object') Object.assign(e.dataset, v);
      else e.setAttribute(k, v);
    }
  }
  if (children !== null && children !== undefined) {
    (Array.isArray(children) ? children : [children]).forEach(c => {
      if (c === null || c === undefined || c === false) return;
      e.appendChild(typeof c === 'object' && c.nodeType ? c : document.createTextNode(String(c)));
    });
  }
  return e;
}

/** 只做文本转义，用于 html 模板字符串 */
function esc(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); return node; }

/* ---------- ID ---------- */
let _seq = 0;
function uid(prefix = 'id') {
  _seq++;
  return `${prefix}_${Date.now().toString(36)}${_seq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/* ---------- 日期 ---------- */
const pad2 = n => String(n).padStart(2, '0');

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function endOfDay(d) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function addMinutes(d, n) { return new Date(d.getTime() + n * 60000); }
/** 周一为一周起点 */
function startOfWeek(d) { const x = startOfDay(d); const wd = (x.getDay() + 6) % 7; return addDays(x, -wd); }
function endOfWeek(d) { const x = endOfDay(startOfWeek(d)); return addDays(x, 6); }
function startOfMonth(d) { const x = startOfDay(d); x.setDate(1); return x; }
function endOfMonth(d) { const x = new Date(d.getFullYear(), d.getMonth() + 1, 0); x.setHours(23, 59, 59, 999); return x; }

function ymd(d) { const x = new Date(d); return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}`; }
/** 2026-10-13 09:30 */
function ymdhm(d) { const x = new Date(d); return `${ymd(x)} ${pad2(x.getHours())}:${pad2(x.getMinutes())}`; }
/* 简短时间：10-22 11:26（流程节点上用，省空间） */
function mdhm(d) { const x = new Date(d); return `${pad2(x.getMonth() + 1)}-${pad2(x.getDate())} ${pad2(x.getHours())}:${pad2(x.getMinutes())}`; }
function hm(d) { const x = new Date(d); return `${pad2(x.getHours())}:${pad2(x.getMinutes())}`; }

/** ISO 周键：2026-W42 */
function weekKey(d) {
  const x = startOfDay(d);
  const t = new Date(x.getFullYear(), x.getMonth(), x.getDate());
  t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
  const w1 = new Date(t.getFullYear(), 0, 4);
  const no = 1 + Math.round(((t - w1) / DAY_MS - 3 + ((w1.getDay() + 6) % 7)) / 7);
  return `${t.getFullYear()}-W${pad2(no)}`;
}
function monthKey(d) { const x = new Date(d); return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}`; }

const WD_CN = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
/** 1=周一 ... 7=周日 */
function isoWeekday(d) { return ((new Date(d).getDay() + 6) % 7) + 1; }

/** 'yyyy-MM-dd' + 'HH:mm' → Date */
function atTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = (timeStr || '00:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);
}

/* ---------- 生效开始日期（纯函数，单元测试直接覆盖） ----------
   新建周期任务时，若本期该日子已经过去，就把生效日顺延到下一个周期起点，
   免得「刚发布就逾期」；**编辑已下发任务时绝不顺延** ——
   2026-11-25 踩过：每月 20 日的月任务在 25 号被改了一次门店，
   生效日被悄悄推到次月 1 日，本月整期作废：总部看到全部门店「不适用」、进度 0/0，
   门店那边任务掉进「待生效」，连提醒都不发。 */
function resolveStartDate(opt) {
  const o = opt || {};
  const sd = o.startDate || ymd(new Date());
  if (o.isEdit) return sd;                       /* 编辑：以表单里的生效日为准，不动 */
  const now = o.now ? new Date(o.now) : new Date();
  if (o.cycle === 'monthly') {
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const day = Math.min(Number(o.monthDay) || 1, last);
    if (day < now.getDate()) return ymd(new Date(now.getFullYear(), now.getMonth() + 1, 1));
  }
  if (o.cycle === 'weekly') {
    const wd = Number(o.weekday) || 7;            /* 1=周一 … 7=周日 */
    const curWd = now.getDay() === 0 ? 7 : now.getDay();
    if (wd < curWd) return ymd(addDays(startOfDay(now), 7 - curWd + wd));
  }
  return sd;
}

/** 相对时间：3分钟前 / 2小时前 / 昨天 14:20 / 2026-10-01 */
function ago(d, now) {
  const t = new Date(d).getTime();
  const n = (now ? new Date(now) : new Date()).getTime();
  const diff = n - t;
  if (diff < 0) return future(d, now);
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}小时前`;
  if (diff < 172800000) return `昨天 ${hm(d)}`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}天前`;
  return ymdhm(d);
}

/** 倒计时描述：距截止 3小时12分 / 已逾期 1天3小时 */
function countdown(due, now) {
  const d = new Date(due).getTime();
  const n = (now ? new Date(now) : new Date()).getTime();
  const diff = d - n;
  const abs = Math.abs(diff);
  const day = Math.floor(abs / 86400000);
  const hr = Math.floor((abs % 86400000) / 3600000);
  const mi = Math.floor((abs % 3600000) / 60000);
  let s = '';
  if (day > 0) s = `${day}天${hr > 0 ? hr + '小时' : ''}`;
  else if (hr > 0) s = `${hr}小时${mi > 0 ? mi + '分' : ''}`;
  else s = `${Math.max(mi, 0)}分钟`;
  return diff >= 0 ? `距截止 ${s}` : `已逾期 ${s}`;
}

/** 时长（毫秒 → 人性化） */
function dur(ms) {
  if (ms < 0) ms = 0;
  const hr = ms / 3600000;
  if (hr < 1) return `${Math.max(1, Math.round(ms / 60000))}分钟`;
  if (hr < 48) return `${hr.toFixed(1)}小时`;
  return `${(hr / 24).toFixed(1)}天`;
}

/* ---------- 数值 ---------- */
const pct = (a, b) => (!b ? 0 : Math.round((a / b) * 1000) / 10);
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

/* ---------- 存储 ---------- */
function lsGet(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { toast('本地存储空间不足，图片请改用链接方式', 'err'); return false; } }

/* ---------- 导出 ---------- */
function downloadText(filename, text, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob(['\ufeff' + text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
}
function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(rows) { return rows.map(r => r.map(csvCell).join(',')).join('\r\n'); }

/* ---------- 剪贴板 ---------- */
function copyText(t) {
  const done = () => toast('已复制：' + t, 'ok');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(done).catch(() => fallbackCopy(t, done));
  } else fallbackCopy(t, done);
}
function fallbackCopy(t, cb) {
  const ta = document.createElement('textarea');
  ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); cb(); } catch (e) { toast('复制失败，请手动选择', 'err'); }
  document.body.removeChild(ta);
}

/* ---------- 图片压缩 ---------- */
function readImage(file, maxW = 1920, quality = 0.8) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('不是图片文件'));
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('读取失败'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片解析失败'));
      img.onload = () => {
        const _sz = fitImageSize(img.width, img.height, maxW);
        let w = _sz.w, hgt = _sz.h;
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = hgt;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hgt);
        ctx.drawImage(img, 0, 0, w, hgt);
        resolve(cv.toDataURL('image/jpeg', quality));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

/* ---------- 稳定伪随机（示例数据用） ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ---------- 接口地址 ----------
   站点可能部署在 /cwsj/（正式）或 /cwsj-stg/（测试），
   写死路径会让测试环境打到正式接口，所以从当前地址推出来。 */
function apiBase() {
  /* 2026-11-11 换域名：站点可能挂在 /cwsj/、/cwsj/cwsj/、/cwsj-stg/ 等任意深度，
     只取第一段会拼错（域名下 /cwsj/cwsj/ 会拼成 /cwsj/api/... → 404）。
     与 api.js 的 BASE 保持同一口径：优先用 Api.base（由 api.js 的 script src 推出），
     否则退回"当前页面所在目录"。 */
  if (window.Api && typeof window.Api.base === 'string') return window.Api.base;
  return location.pathname.replace(/[^/]*$/, '').replace(/\/+$/, '');
}
function apiUrl(path) {
  return apiBase() + (path.charAt(0) === '/' ? path : '/' + path);
}

/* ---------- 主题 ---------- */
const THEME_KEY = 'cwsj_theme';
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem(THEME_KEY, t);
}
/* 夜间模式已下线（2026-11-06）：统一亮色，清掉历史深色偏好，后续完善再启用 */
function initTheme() {
  document.documentElement.setAttribute('data-theme', 'light');
  try { localStorage.removeItem(THEME_KEY); } catch (e) { }
}

/* ---------- 图片相关纯函数（单元测试直接覆盖这两个） ---------- */
/** 压缩尺寸：长边等比缩到 max 以内；不放大、不返回 0 尺寸 */
function fitImageSize(w, h, max) {
  w = Math.max(0, Math.round(w || 0));
  h = Math.max(0, Math.round(h || 0));
  const m = Math.max(w, h);
  if (!m || m <= max) return { w: w, h: h };
  const r = max / m;
  return { w: Math.round(w * r), h: Math.round(h * r) };
}

/** 是否可上传的图片文件：优先看 MIME，没有 MIME 再看扩展名 */
function isImageFile(f) {
  if (!f) return false;
  if (typeof f.type === 'string' && f.type) return /^image\//.test(f.type);
  return /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name || '');
}

/* ---------- 任务判定 / 考核计分（纯函数，单元测试直接覆盖） ----------
   判定挂在完成记录的 rec.verdicts 数组里，一条一判、可多条：
     kind='fail' 不合格（必须 reason）/ kind='warn' 警告（认定「没做却点了提交」）
     resolvedAt 有值 = 已结案（门店重交）；未结案 → 该期不算完成。 */
/** 未结案的判定（取最新一条），没有返回 null */
function openVerdict(rec) {
  const arr = (rec && rec.verdicts) || [];
  for (let i = arr.length - 1; i >= 0; i--) if (!arr[i].resolvedAt) return arr[i];
  return null;
}
/** 该记录历史上「警告」的次数（含已结案的，考核用） */
function warnCountOf(rec) {
  return ((rec && rec.verdicts) || []).filter(function (v) { return v.kind === 'warn'; }).length;
}

/* ---------- 逾期说明 / 发布人审批（2026-12-31） ----------
   rec.late = 实际是否晚交，永不被审批改写。
   rec.excuses = 按时间追加的申请；只看最后一条是不是 approved：
     approved   → 考核视同按时（算完成、计入按时率、不扣逾期分）
     pending    → 待发布人审批，仍按逾期
     rejected   → 发布人驳回，仍按逾期
     superseded → 被新的提交版本取代，不再生效
   老记录没有 excuses 字段，等价于普通提交，不影响任何旧口径。 */
function excuseLatest(rec) {
  var arr = (rec && Array.isArray(rec.excuses)) ? rec.excuses : [];
  return arr.length ? arr[arr.length - 1] : null;
}
function isExcuseApproved(rec) {
  var e = excuseLatest(rec);
  return !!(e && e.status === 'approved');
}
function isExcusePending(rec) {
  var e = excuseLatest(rec);
  return !!(e && e.status === 'pending');
}
function isActuallyLate(rec, due) {
  if (!rec) return false;
  if (rec.late) return true;
  if (!due || !rec.doneAt) return false;
  return new Date(rec.doneAt).getTime() > new Date(due).getTime() + 60000;
}
/** 考核口径：只有当前申请已批准才不算逾期；待审批和驳回都仍按逾期。 */
function isEffectivelyLate(rec, due) {
  return isActuallyLate(rec, due) && !isExcuseApproved(rec);
}
/** 一笔提交的时效展示态：ontime / excused（延期获批，视同按时）/ pending（待审批，仍逾期）/ rejected（驳回，仍逾期）/ late（普通逾期）。 */
function timelinessState(rec, due) {
  if (!rec) return '';
  if (isExcuseApproved(rec)) return 'excused';
  if (!isActuallyLate(rec, due)) return 'ontime';
  if (isExcusePending(rec)) return 'pending';
  var e = excuseLatest(rec);
  if (e && e.status === 'rejected') return 'rejected';
  return 'late';
}
function timelinessLabel(rec, due) {
  var s = timelinessState(rec, due);
  if (s === 'excused') return '延期已批准 · 视同按时';
  if (s === 'pending') return '逾期待审批';
  if (s === 'rejected') return '逾期提交 · 延期被驳回';
  if (s === 'late') return '逾期提交';
  if (s === 'ontime') return '按时提交';
  return '';
}
function timelinessShort(rec, due) {
  var s = timelinessState(rec, due);
  if (s === 'excused') return '延期已批准';
  if (s === 'pending') return '逾期待审批';
  if (s === 'rejected') return '逾期提交（已驳回）';
  if (s === 'late') return '逾期提交';
  if (s === 'ontime') return '按时提交';
  return '';
}

/** 门店考核得分（纯函数）
    新配置：c.byCycle 存在时按周期加权；旧测试仍走原单层公式。 */
function assessScore(cfg, c) {
  cfg = cfg || {};
  c = c || {};
  if (c.byCycle && cfg.cycleWeights) return assessCycleScore(cfg, c);
  const base = Number(cfg.base) || 0;
  const cw = Number(cfg.completionWeight) || 0;
  const ow = Number(cfg.ontimeWeight) || 0;
  const basePart = Math.max(0, base - cw - ow);
  const rate = Number(c.rate) || 0, ontimeRate = Number(c.ontimeRate) || 0;
  const cScore = cw * rate / 100;
  const oScore = ow * ontimeRate / 100;
  const lateN = Number(c.late) || 0;
  const missN = Number(c.missed) || 0;
  const warnN = Number(c.warnN) || 0;
  const deduct = lateN * (Number(cfg.lateSubmitDeduct) || 0)
    + missN * (Number(cfg.overdueMissDeduct) || 0)
    + warnN * (Number(cfg.warnDeduct) || 0);
  const total = basePart + cScore + oScore - deduct;
  return {
    basePart: basePart, cScore: cScore, oScore: oScore, deduct: deduct,
    lateN: lateN, missN: missN, warnN: warnN,
    total: Math.round(Math.max(0, total) * 10) / 10,
    pass: total >= (Number(cfg.passLine) || 0)
  };
}

/** 新口径：四个周期各自算分，再按周期权重合成，最后扣警告分。 */
function assessCycleScore(cfg, c) {
  const keys = ['daily', 'weekly', 'monthly', 'once'];
  const cw = Number(cfg.completionWeight) || 0;
  const ow = Number(cfg.ontimeWeight) || 0;
  const split = cw + ow;
  const cycles = {};
  let num = 0, den = 0;
  keys.forEach(function (k) {
    const b = (c.byCycle && c.byCycle[k]) || {};
    const expected = Number(b.expected) || 0;
    if (!expected) return;
    const done = Number(b.done) || 0;
    const ontime = Number(b.ontime) || 0;
    const late = Number(b.late) || 0;
    const missed = Number(b.missed) || 0;
    const rejected = Number(b.rejected) || 0;
    const rate = done / expected * 100;
    const ontimeRate = ontime / expected * 100;
    const raw = split > 0 ? (cw * (rate / 100) + ow * (ontimeRate / 100)) / split * 100 : 0;
    const missDeduct = Number(cfg.cycleMissDeduct && cfg.cycleMissDeduct[k] != null
      ? cfg.cycleMissDeduct[k] : cfg.overdueMissDeduct) || 0;
    const lateDeduct = Number(cfg.lateSubmitDeduct) || 0;
    const score = Math.max(0, raw - late * lateDeduct - missed * missDeduct);
    const weight = Number(cfg.cycleWeights && cfg.cycleWeights[k]) || 0;
    cycles[k] = {
      expected: expected, done: done, ontime: ontime, late: late, missed: missed, rejected: rejected,
      rate: rate, ontimeRate: ontimeRate, raw: raw, score: score, weight: weight,
      missDeduct: missDeduct, lateDeduct: lateDeduct
    };
    if (weight > 0) { num += weight * score; den += weight; }
  });
  const warnN = Number(c.warnN) || 0;
  const warnDeduct = Number(cfg.warnDeduct) || 0;
  const warningDeduct = warnN * warnDeduct;
  const weighted = den ? num / den : 0;
  const total = Math.max(0, weighted - warningDeduct);
  return {
    total: Math.round(total * 10) / 10,
    pass: total >= (Number(cfg.passLine) || 0),
    noData: den === 0,
    mode: 'ratio',
    cycles: cycles, weighted: weighted, denom: den,
    warnN: warnN, warnDeduct: warnDeduct, warningDeduct: warningDeduct,
    lateN: keys.reduce(function (a, k) { return a + ((cycles[k] && cycles[k].late) || 0); }, 0),
    missN: keys.reduce(function (a, k) { return a + ((cycles[k] && cycles[k].missed) || 0); }, 0),
    basePart: 0, cScore: 0, oScore: 0, deduct: warningDeduct
  };
}
