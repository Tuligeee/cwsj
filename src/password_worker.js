'use strict';
/* 批次1 F1：bcrypt 校验放在 worker 线程里，避免 bcryptjs 在登录高峰期占用主事件循环。 */
const { parentPort } = require('worker_threads');
const bcrypt = require('bcryptjs');

parentPort.on('message', (job) => {
  try {
    const match = bcrypt.compareSync(String(job.plain), String(job.hash));
    parentPort.postMessage({ id: job.id, ok: true, match });
  } catch (e) {
    parentPort.postMessage({ id: job.id, ok: false, error: e.message });
  }
});
