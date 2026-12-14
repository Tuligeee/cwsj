#!/usr/bin/env node
/* 门店进系统耗时统计：读 data/timing.log，按天/角色给出 p50 / p90 / p95
   用法：node scripts/timing_report.js [天数，默认 7] */
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'cwsj.db');
const LOG = path.join(path.dirname(DB_PATH), 'timing.log');
const days = Number(process.argv[2] || 7);

if (!fs.existsSync(LOG)) {
  console.log('还没有数据：' + LOG);
  process.exit(0);
}

const since = Date.now() - days * 86400000;
const rows = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => {
  try { return JSON.parse(l); } catch (e) { return null; }
}).filter((r) => r && new Date(r.t.replace(' ', 'T')).getTime() >= since);

function pct(arr, p) {
  if (!arr.length) return 0;
  const a = arr.slice().sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * p))];
}

if (!rows.length) {
  console.log('最近 %d 天没有上报', days);
  process.exit(0);
}

const byDay = {};
const byRole = {};
rows.forEach((r) => {
  const d = r.t.slice(0, 10);
  (byDay[d] = byDay[d] || []).push(r.ms);
  (byRole[r.role] = byRole[r.role] || []).push(r.ms);
});

console.log('最近 %d 天共 %d 次进入\n', days, rows.length);
console.log('按天：');
Object.keys(byDay).sort().forEach((d) => {
  const a = byDay[d];
  console.log('  ' + d + '  ' + a.length + ' 次  中位 ' + pct(a, 0.5) +
    ' ms  p90 ' + pct(a, 0.9) + ' ms  最慢 ' + Math.max(...a) + ' ms');
});

console.log('\n按角色：');
Object.keys(byRole).forEach((k) => {
  const a = byRole[k];
  console.log('  ' + k.padEnd(6) + ' ' + a.length + ' 次  中位 ' + pct(a, 0.5) +
    ' ms  p90 ' + pct(a, 0.9) + ' ms  p95 ' + pct(a, 0.95) + ' ms');
});

const slow = rows.filter((r) => r.ms > 5000);
if (slow.length) {
  console.log('\n超过 5 秒的 %d 次：', slow.length);
  slow.slice(-10).forEach((r) => console.log('  ' + r.t + ' ' + r.uid + ' ' +
    (r.net || '-') + ' ' + r.ms + ' ms  ' + (r.ua || '').slice(0, 60)));
}
