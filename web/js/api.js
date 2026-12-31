/* =========================================================
   api.js — 前端与后端的唯一通道
   职责：
     1. token 存取
     2. 统一 fetch 封装（错误转中文提示）
     3. 登录 / bootstrap / 保存
   设计要点：
     · saveState 做 400ms 防抖 + 串行队列，避免一次操作触发多次写
     · 版本冲突（409）不静默吞掉，明确提示用户并载入最新数据，绝不用旧快照覆盖
   ========================================================= */
(function (global) {
  'use strict';

  const TOKEN_KEY = 'cwsj_token_v1';
  /* 与前端同源。自动识别挂载前缀：
     直接跑在根路径 → ''；挂 nginx 的 /cwsj/ 下 → '/cwsj'。
     不写死的原因：上线后 nginx 反代到子路径时，写死 '' 会让所有接口打到站点根，整站 404。 */
  const BASE = (function () {
    try {
      const s = document.currentScript;
      if (!s || !s.src) return '';
      const p = new URL(s.src).pathname;          // '/js/api.js' 或 '/cwsj/js/api.js'
      const i = p.lastIndexOf('/js/api.js');      // 下标必须基于 pathname，不能用整串 URL 的下标
      if (i < 0) return '';
      return p.slice(0, i).replace(/\/$/, '');    // '' 或 '/cwsj'
    } catch (e) { return ''; }
  })();

  let token = localStorage.getItem(TOKEN_KEY) || '';
  let version = 0;
  let conflictLock = false;

  function setToken(t) {
    token = t || '';
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  }
  function getToken() { return token; }

  async function request(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const curStore = localStorage.getItem('cwsj_store_v1');
    if (curStore) headers['X-CWSJ-Store'] = curStore;
    /* 域名反代不转发 Accept-Encoding，GET 显式要求服务端压缩大 JSON（2026-12-21） */
    const urlPath = method === 'GET'
      ? path + (path.indexOf('?') >= 0 ? '&' : '?') + '_gzip=1'
      : path;
    let res;
    try {
      res = await fetch(BASE + urlPath, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new Error('连不上服务器，请检查网络');
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* 非 JSON 响应 */ }

    if (res.ok) return data;

    if (res.status === 401) {
      setToken('');
      const msg = (data && data.msg) || '登录已过期，请重新登录';
      const err = new Error(msg);
      err.code = 'UNAUTHORIZED';
      throw err;
    }
    if (res.status === 409 && data && data.code === 'VERSION_CONFLICT') {
      version = data.version;
      const err = new Error(data.msg || '数据已被他人更新');
      err.code = 'VERSION_CONFLICT';
      err.state = data.state;
      throw err;
    }
    const err = new Error((data && data.msg) || ('请求失败（' + res.status + '）'));
    err.code = (data && data.code) || 'HTTP_' + res.status;
    throw err;
  }

  const Api = {
    setToken, getToken,
    /* 当前门店（一人多店切换用）：存本地，随每个请求带 X-CWSJ-Store */
    getStore() { return localStorage.getItem('cwsj_store_v1') || ''; },
    setStore(id) {
      if (id) localStorage.setItem('cwsj_store_v1', String(id));
      else localStorage.removeItem('cwsj_store_v1');
    },
    /* 一钉多身份（张文华三身份）：列出来 + 切换 */
    async identities() { return request('GET', '/api/me/identities'); },
    async switchIdentity(id) {
      const r = await request('POST', '/api/auth/switch', { id });
      if (r && r.token) { setToken(r.token); version = 0; }
      return r;
    },
    get version() { return version; },
    setVersion(v) { if (typeof v === 'number' && isFinite(v)) version = v; },

    async login(account, pwd, role) {
      const r = await request('POST', '/api/login', { account, pwd, role });
      setToken(r.token);
      version = 0;
      return r;
    },

    /* ---- 钉钉登录（2026-11-24）----
       回调页只带回一次性 ticket，token 在浏览器里换，绝不放进 URL */
    dingStart() { location.href = BASE + '/api/auth/ding/start'; },
    async dingToken(ticket) {
      const r = await request('POST', '/api/auth/ding/token', { ticket });
      if (r && r.token) { setToken(r.token); version = 0; }
      return r;
    },
    async dingPick(ticket, userId) {
      const r = await request('POST', '/api/auth/ding/pick', { ticket, userId });
      if (r && r.token) { setToken(r.token); version = 0; }
      return r;
    },

    async bootstrap() {
      const r = await request('GET', '/api/bootstrap');
      version = r.version;
      return r;                      // { version, state, me }
    },

    async changePassword(oldPwd, newPwd) {
      const r = await request('POST', '/api/change-password', { oldPwd, newPwd });
      /* F4：改密后服务端返回当前会话的新 token；旧 token 已失效。
         数据版本没变，不要把 version 清零，否则下一次整份保存会误报冲突。 */
      if (r && r.token) setToken(r.token);
      return r;
    },

    /* ---- 完成记录：原子写 ----
       不走整份 state 覆盖，服务端只改这一条，两家门店同时提交也不会互相冲掉 */
    async submitRecord(payload) {
      const r = await request('POST', '/api/record/submit', payload);
      if (typeof r.version === 'number') version = r.version;
      return r;
    },
    async revokeRecord(taskId, periodKey) {
      const r = await request('POST', '/api/record/revoke', { taskId, periodKey });
      if (typeof r.version === 'number') version = r.version;
      return r;
    },
    /* 判定：kind = 'fail'（不合格，需 reason）/ 'warn'（警告，不需 reason）；needRedo 仅周/月/专项可用 */
    async verdictRecord(payload) {
      const r = await request('POST', '/api/record/verdict', payload);
      if (typeof r.version === 'number') version = r.version;
      return r;
    },
    /* 逾期理由审批：只有任务发布人可操作；decision = 'approve' | 'reject' */
    async decideExcuse(payload) {
      const r = await request('POST', '/api/record/excuse', payload);
      if (typeof r.version === 'number') version = r.version;
      return r;
    },

    /* ---- 管理员后台：门店与人员账号 ----
       服务端是权威：接口返回最新 state，前端就地替换，避免「本地改了、库没改」 */
    async adminSave(kind, mode, id, patch) {
      const r = await request('POST', '/api/admin/' + kind, { mode, id, patch });
      Api.applyServerState(r);
      return r;
    },
    async adminResetPwd(target, newPwd) {
      return request('POST', '/api/admin/password', Object.assign({}, target, { newPwd }));
    },
    /* 把服务端返回的 state 合并进 __BOOT_STATE（state 变量与它同一个对象引用） */
    applyServerState(r) {
      if (!r) return;
      if (typeof r.version === 'number') version = r.version;
      if (r.state && window.__BOOT_STATE) {
        const cur = window.__BOOT_STATE;
        Object.keys(cur).forEach((k) => { if (!(k in r.state)) delete cur[k]; });
        Object.assign(cur, r.state);
      }
      if (typeof window.__refreshAfterServerWrite === 'function') window.__refreshAfterServerWrite();
    },

    /* 视频上传（2026-12-03）：裸流 + XHR。
       用 XHR 不用 fetch，是因为只有它能拿到上传进度；200MB 原片 base64 会变 267MB。
       服务端转码完成后才返回，成功时给 { url, poster, duration, size }。 */
    uploadVideo(file, onProgress) {
      return new Promise(function (resolve, reject) {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', BASE + '/api/upload/video');
        xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
        if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        xhr.upload.addEventListener('progress', function (e) {
          if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
        });
        xhr.addEventListener('load', function () {
          let data = null;
          try { data = JSON.parse(xhr.responseText); } catch (_) {}
          if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) {
            data.url = String(data.url || '').replace(/^\/+/, '');
            data.poster = String(data.poster || '').replace(/^\/+/, '');
            return resolve(data);
          }
          if (xhr.status === 401) setToken('');
          reject(new Error((data && data.msg) || ('上传失败（' + xhr.status + '）')));
        });
        xhr.addEventListener('error', function () { reject(new Error('连不上服务器，请检查网络')); });
        xhr.addEventListener('abort', function () { reject(new Error('上传已取消')); });
        xhr.send(file);
      });
    },

    /* 旋转已上传的视频（2026-12-03）：服务端重转一份新文件，不重新上传 */
    async rotateVideo(url, deg) {
      const r = await request('POST', '/api/upload/video/rotate', { url, deg });
      if (!r || !r.url) throw new Error('旋转返回异常');
      r.url = String(r.url).replace(/^\/+/, '');
      r.poster = String(r.poster || '').replace(/^\/+/, '');
      return r;
    },

    async uploadImage(dataUrl) {
      const r = await request('POST', '/api/upload', { dataUrl });
      if (!r || !r.url) throw new Error('上传返回异常');
      /* 2026-11-11 换域名：只存相对路径 uploads/xxx，避免把挂载前缀写进数据
         （域名下 BASE 是 /cwsj/cwsj，存绝对路径会变成 /cwsj/cwsj/uploads/... 显示时再拼就重复了） */
      return String(r.url).replace(/^\/+/, '');
    },

    /* ---- 保存：防抖 + 串行 ---- */
    _timer: null,
    _pending: null,                     // 还没发出去的最新快照（页面卸载时要抢救它）
    _queue: Promise.resolve(),
    queueSave(stateObj, immediate) {
      if (!token) return;                 // 未登录不保存，避免登录页触发 401 循环
      Api._pending = stateObj;
      clearTimeout(Api._timer);
      /* immediate = 关键操作（提交/修改需求等）不防抖，立刻发：
         否则「提交完马上刷新或切账号」会把还没发出的保存打断 → 数据悄悄丢了。
         2026-10-22 实测复现：提交需求后 400ms 内 reload，服务端没有这条需求。 */
      Api._timer = setTimeout(() => {
        Api._timer = null;
        const snapshot = JSON.parse(JSON.stringify(Api._pending));
        Api._pending = null;
        Api._queue = Api._queue.then(() => Api._flush(snapshot, 0)).catch(() => {});
      }, immediate ? 0 : 400);
    },
    /** 页面即将卸载时调用：把防抖里还没发的保存用 keepalive 请求送出去（尽力而为） */
    flushNow() {
      if (!Api._timer || !Api._pending || !token) return;
      clearTimeout(Api._timer);
      Api._timer = null;
      const snapshot = Api._pending;
      Api._pending = null;
      try {
        fetch(BASE + '/api/state', {
          method: 'PUT',
          keepalive: true,                 // 让请求在页面卸载后继续完成
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ version, data: snapshot }),
        });
      } catch (_) { /* 尽力而为，失败不影响卸载 */ }
    },
    async _flush(snapshot, retry) {
      if (conflictLock || !token) return;
      try {
        const r = await request('PUT', '/api/state', { version, data: snapshot });
        version = r.version;
      } catch (e) {
        if (!token) return;               // token 已被清掉，静默退出
        if (e.code === 'UNAUTHORIZED') {
          setToken('');
          toast('登录已过期，请重新登录', 'err');
          setTimeout(() => { if (!document.querySelector('#login-view:not(.hidden)')) location.reload(); }, 300);
          return;
        }
        if (e.code === 'VERSION_CONFLICT') {
          /* 2026-12-22 审计：冲突不再拿旧快照 LWW 覆盖；以服务端最新 state 为准并提示用户重做。
             否则两人同时编辑时，后保存者会静默覆盖先保存者的改动。 */
          if (e.state) {
            Api.applyServerState({ version: e.version, state: e.state });
            if (typeof go === 'function' && typeof currentRoute !== 'undefined') {
              try { go(currentRoute, true); } catch (_) {}
            }
          }
          toast('数据已被他人更新，已载入最新版本，请重新操作刚才的修改', 'err');
          return;
        }
        if (retry < 2) {
          await new Promise((r) => setTimeout(r, 800));
          return Api._flush(snapshot, retry + 1);
        }
        toast('保存失败：' + e.message + '（数据仍在本页，请勿关闭）', 'err');
      }
    },

    /* ---- 人员账号（2026-11-30）----
       手机号即账号；角色只有 店长 / 管理组 / 员工。管理员后台「人员」页用。 */
    async staffList(q) {
      const qs = new URLSearchParams(q || {}).toString();
      return request('GET', '/api/staff/list' + (qs ? '?' + qs : ''));
    },
    async staffRole(id, role, enabled) {
      return request('POST', '/api/staff/role', { id, role, enabled });
    },
    async dingRefresh(body) {
      return request('POST', '/api/ding/refresh', body || {});
    },
    async staffProvision() {
      return request('POST', '/api/staff/provision', {});
    },

    /* ---- 管理员维护人员 / 部门 / 职位（2026-12-11）---- */
    async adminPeople(q) {
      const qs = new URLSearchParams(q || {}).toString();
      return request('GET', '/api/admin/people' + (qs ? '?' + qs : ''));
    },
    async adminPeopleOptions() {
      return request('GET', '/api/admin/people/options');
    },
    async adminPeoplePatch(id, body) {
      return request('PATCH', '/api/admin/people/' + encodeURIComponent(id), body);
    },
    async adminPeopleCreate(body) {
      return request('POST', '/api/admin/people', body);
    },
    async adminPeopleDelete(id) {
      return request('DELETE', '/api/admin/people/' + encodeURIComponent(id));
    },
    /* 记录按需拉（2026-12-12，从正式合并）：任务详情 / 统计页各拉自己那部分 */
    async taskRecords(taskId, storeId) {
      const q = '/api/records?taskId=' + encodeURIComponent(taskId)
        + (storeId ? '&storeId=' + encodeURIComponent(storeId) : '');
      return request('GET', q);
    },
    async statsRecords(days) {
      return request('GET', '/api/stats/records?days=' + (days || 30));
    },
    /* 本店日志（店长用）：服务端按门店过滤，只回自己店的记录 */
    async storeAudit(q) {
      const qs = new URLSearchParams(q || {}).toString();
      return request('GET', '/api/store/audit' + (qs ? '?' + qs : ''));
    },
    /* 从钉钉同步新门店：先 dry-run 拿候选，再 apply 建店 + 建号 */
    async syncDingStores(body) {
      return request('POST', '/api/admin/sync/stores', body || {});
    },
  };

  Api.base = BASE;          /* 供其它模块拼接口地址（自动识别 /cwsj 前缀） */
  global.Api = Api;
})(window);
