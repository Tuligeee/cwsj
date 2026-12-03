#!/usr/bin/env node
'use strict';
/* =========================================================
   媒体滚动清理（2026-12-03）
   删 uploads/ 与 thumbs/ 下、mtime 超过 N 天（默认 45）的文件；
   顺带清 data/tmp 里超过 24 小时的转码临时片。

   设计：
   · 只删文件，不动数据库。页面靠 404 显示「文件已过期」，
     任务、提交记录、判定、考核全都不受影响。
   · --dry 只打印，不删；正式跑写一条 audit_log。
   · 按 mtime（= 上传时间）算，不按期次。补交的老图会晚一点被删，
     这正是我们要的：判断依据是「文件多老」，不是「属于哪一期」。
   · 幂等：重复跑不会报错；删空的月份目录顺手清掉。

   用法：
     node scripts/purge_media.js --dry          看看会删什么
     node scripts/purge_media.js                正式删（45 天）
     node scripts/purge_media.js --days=30      改保留期
   ========================================================= */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(ROOT, 'data', 'uploads');
const THUMB_DIR = process.env.THUMB_DIR || path.join(ROOT, 'data', 'thumbs');
const TMP_DIR = process.env.TMP_DIR || path.join(ROOT, 'data', 'tmp');
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data', 'cwsj.db');

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const daysArg = args.find((a) => /^--days=\d+$/.test(a));
const DAYS = daysArg ? Number(daysArg.split('=')[1]) : 45;
const CUT = Date.now() - DAYS * 86400000;
const TMP_CUT = Date.now() - 24 * 3600000;

function walk(dir, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function human(n) {
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + 'G';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + 'M';
  return Math.round(n / 1024) + 'K';
}

/* 返回 { files, bytes, byMonth, oldest, newest } */
function scan(dir, cut) {
  const st = { dir, files: 0, bytes: 0, byMonth: {}, oldest: 0, newest: 0, list: [] };
  for (const p of walk(dir, [])) {
    let s;
    try { s = fs.statSync(p); } catch (_) { continue; }
    if (s.mtimeMs >= cut) continue;
    st.files++;
    st.bytes += s.size;
    const rel = path.relative(dir, p).replace(/\\/g, '/');
    const bucket = /^\d{6}\//.test(rel) ? rel.slice(0, 6) : path.dirname(rel) || '.';
    st.byMonth[bucket] = st.byMonth[bucket] || { files: 0, bytes: 0 };
    st.byMonth[bucket].files++;
    st.byMonth[bucket].bytes += s.size;
    st.oldest = st.oldest ? Math.min(st.oldest, s.mtimeMs) : s.mtimeMs;
    st.newest = Math.max(st.newest, s.mtimeMs);
    st.list.push({ p, rel, size: s.size, mtime: s.mtimeMs });
  }
  st.list.sort((a, b) => a.mtime - b.mtime);
  return st;
}

function pruneEmptyDirs(dir, stopAt) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return 0; }
  let removed = 0;
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (p === stopAt) continue;
    removed += pruneEmptyDirs(p, stopAt);
    try {
      if (!fs.readdirSync(p).length) { fs.rmdirSync(p); removed++; }
    } catch (_) {}
  }
  return removed;
}

function d(ms) {
  const t = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
}

const up = scan(UPLOAD_DIR, CUT);
const th = scan(THUMB_DIR, CUT);
const tmp = scan(TMP_DIR, TMP_CUT);

const totalFiles = up.files + th.files + tmp.files;
const totalBytes = up.bytes + th.bytes + tmp.bytes;

console.log('== 媒体清理 ' + (DRY ? '[试运行，不删]' : '[正式]') + ' — 保留 ' + DAYS + ' 天');
console.log('   截止时间：' + d(CUT) + ' 之前上传的会被删');
for (const [label, st] of [['uploads', up], ['thumbs', th], ['tmp(24h)', tmp]]) {
  console.log('\n-- ' + label + '：' + st.files + ' 个 / ' + human(st.bytes));
  if (!st.files) { console.log('   （没有到期的）'); continue; }
  console.log('   最早 ' + d(st.oldest) + ' ／ 最晚 ' + d(st.newest));
  Object.keys(st.byMonth).sort().forEach((k) => {
    console.log('   ' + k + '  ' + String(st.byMonth[k].files).padStart(5) + ' 个  ' + human(st.byMonth[k].bytes));
  });
  if (DRY) {
    const head = st.list.slice(0, 5);
    if (head.length) {
      console.log('   --dry 样本：');
      head.forEach((x) => console.log('     ' + d(x.mtime) + '  ' + x.rel));
    }
  }
}

if (!totalFiles) {
  console.log('\n没有到期文件，结束。');
  process.exit(0);
}

if (DRY) {
  console.log('\n[dry] 合计可释放 ' + human(totalBytes) + '（' + totalFiles + ' 个文件）；加 --days=N 可改保留期。');
  process.exit(0);
}

let ok = 0, fail = 0;
for (const st of [up, th, tmp]) {
  for (const x of st.list) {
    try { fs.unlinkSync(x.p); ok++; } catch (_) { fail++; }
  }
}
const dirs = pruneEmptyDirs(UPLOAD_DIR, UPLOAD_DIR) + pruneEmptyDirs(THUMB_DIR, THUMB_DIR) + pruneEmptyDirs(TMP_DIR, TMP_DIR);

/* 留痕：谁在什么时候清掉多少，出了问题能反查 */
try {
  if (fs.existsSync(DB_PATH)) {
    const Database = require('better-sqlite3');
    const db = new Database(DB_PATH);
    db.prepare('INSERT INTO audit_log (userId,action,detail) VALUES (?,?,?)')
      .run('system', 'media.purge',
        `保留 ${DAYS} 天：删 ${ok} 个文件（uploads ${up.files} / thumbs ${th.files} / tmp ${tmp.files}），释放 ${human(totalBytes)}`
        + (fail ? `，失败 ${fail}` : '') + `，清空目录 ${dirs}`);
    db.close();
  }
} catch (e) {
  console.error('audit_log 写入失败（不影响清理）：' + e.message);
}

console.log('\n完成：删除 ' + ok + ' 个文件，释放 ' + human(totalBytes) + '，清空目录 ' + dirs + (fail ? '，失败 ' + fail : ''));
