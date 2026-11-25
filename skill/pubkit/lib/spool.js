// spool / 回执 / 宿主状态的**只读**观察层。
//
// `status` 与 `doctor` 都只看不改：
//   · status —— spool 里还有哪些稿子在等、回执到哪一步了；
//   · doctor —— 宿主注册了没、spool 目录能不能写。
//
// 「能不能写」用 `fs.accessSync(dir, W_OK)` 判定，**不落任何临时文件**：
// doctor 是诊断命令，不该在用户的 spool 目录里留下自己的痕迹。
//
// 目录口径与宿主（agent/native-host.mjs）**同序同值**：
//   spool    = PUBKIT_SPOOL_DIR 优先，默认 ~/.pubkit/spool（复用 push.js 的实现）
//   receipts = PUBKIT_RECEIPT_DIR 优先，默认 ~/.pubkit/receipts
// 两边不一致的话，Agent 写的稿件宿主看不见，稿件会永远躺在 spool 里。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const P = require('../../mp-wechat-layout/lib/push.js');
const B = require('../../mp-wechat-layout/lib/browsers.js');

// spool 目录（复用 push.js 的实现，保证与宿主同序同值）。
function spoolDir(override) {
  if (override && String(override).trim()) return path.resolve(String(override).trim());
  return P.defaultSpoolDir();
}

// 回执目录（与 native-host.mjs 的 RECEIPTS 同序同值）。
function receiptsDir(override) {
  if (override && String(override).trim()) return String(override).trim();
  const env = process.env.PUBKIT_RECEIPT_DIR;
  if (env && String(env).trim()) return String(env).trim();
  return path.join(os.homedir(), '.pubkit', 'receipts');
}

function exists(p) {
  try { fs.accessSync(p); return true; } catch (e) { return false; }
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

// spool 目录能不能写（只判权限，不写文件）。
//
// 目录不存在不算错——publish 会自动建；这里报成「不存在（publish 时自动创建）」。
function checkSpoolDir(dir) {
  const out = { path: dir, exists: false, writable: false, note: '' };
  if (!exists(dir)) {
    out.note = '目录不存在（publish 时会自动创建）';
    return out;
  }
  out.exists = true;
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    out.writable = true;
  } catch (e) {
    out.writable = false;
    out.note = '目录不可写：' + (e && e.message ? e.message : String(e));
  }
  return out;
}

// 待投递稿件：spool 里还没被宿主 ack 掉的 *.json。
//
// 宿主 ack 时会删掉对应的 spool 文件，所以「还在 spool 里」= 还没被受理。
function listPending(dir) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  names.sort();
  for (const name of names) {
    if (!/\.json$/i.test(name)) continue;
    const file = path.join(dir, name);
    const doc = readJson(file);
    let bytes = 0;
    try { bytes = fs.statSync(file).size; } catch (e) { /* 读不到就当 0 */ }
    if (!doc || typeof doc !== 'object') {
      out.push({ file: file, name: name, id: null, platform: null, title: null, createdAt: null, bytes: bytes, broken: true });
      continue;
    }
    out.push({
      file: file,
      name: name,
      id: doc.id || null,
      platform: doc.platform || null,
      title: doc.title || '',
      createdAt: doc.createdAt || null,
      images: Array.isArray(doc.images) ? doc.images.length : 0,
      tags: Array.isArray(doc.tags) ? doc.tags.length : 0,
      bytes: bytes,
      broken: false
    });
  }
  return out;
}

// 回执：~/.pubkit/receipts/<id>.json（宿主写的）。
// state: acked（已受理）/ injected（正文已注入）/ inject_failed。
//
// 注意语义：**acked ≠ 正文已注入**——ack 在插件开页时就发了。
function listReceipts(dir, limit) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  names.sort();
  for (const name of names) {
    if (!/\.json$/i.test(name)) continue;
    if (name === 'last-receipt.json') continue;
    const doc = readJson(path.join(dir, name));
    if (!doc || typeof doc !== 'object') continue;
    out.push({
      file: path.join(dir, name),
      id: doc.id || name.replace(/\.json$/i, ''),
      state: doc.state || null,
      ok: doc.ok === true,
      detail: doc.detail || '',
      at: doc.at || null
    });
  }
  out.sort(function (a, b) { return String(b.at || '').localeCompare(String(a.at || '')); });
  const max = limit && limit > 0 ? limit : out.length;
  return out.slice(0, max);
}

// 宿主注册情况：复用 mp-wechat-layout/lib/browsers.js 的探测
// （浏览器清单、宿主 manifest、扩展位置全在那边，不复制一份）。
function checkHost() {
  const browsers = B.detectBrowsers();
  const registered = browsers.filter(function (b) { return b.hostRegistered; });
  return {
    browsers: browsers,
    registered: registered.map(function (b) { return b.id; }),
    ok: registered.length > 0
  };
}

module.exports = {
  spoolDir: spoolDir,
  receiptsDir: receiptsDir,
  checkSpoolDir: checkSpoolDir,
  listPending: listPending,
  listReceipts: listReceipts,
  checkHost: checkHost
};
