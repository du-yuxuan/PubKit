// ~/.pubkit 家目录隔离守护（测试侧共用模块）。
//
// 背景（2026-11-14 定位）：agent/native-host.mjs 的目录口径是
//   spool    = PUBKIT_SPOOL_DIR   || ~/.pubkit/spool
//   receipts = PUBKIT_RECEIPT_DIR || ~/.pubkit/receipts
//   identity = PUBKIT_EXTENSION_ID_FILE || ~/.pubkit/extension-id
//              （结构化：~/.pubkit/extension-ids/<browser>.json）
// 「没设环境变量就写家目录」是**产品行为**，不该为测试改掉。责任在测试侧：
// 谁拉起宿主 / 调 push CLI，谁就得把这些变量一起指到临时目录。
//
// 实测污染：tests/t_native_host.js 的 spawn env 只烤了 PUBKIT_SPOOL_DIR，
// 一次 run-unit 就在 ~/.pubkit/receipts 里留下 6 个回执
// （id-a / id-b / id-c / id-d / id-404 / last-receipt.json，全是 acked）。
//
// 本模块给 runner 提供「跑前快照 → 跑后对比」，让这类污染自动红。
//
// 判据为什么不是单纯的文件名集比对：
//   · 回执文件自带 at 字段（ISO 时间，宿主 writeReceipt 必写）。只把 at 落在
//     本次运行窗口内的算污染——同一台机器上并行跑另一轮测试时，它写在窗口外
//     的回执不会误伤我们（实测：并行 agent 跑同一套件时文件名集会被它改花）；
//   · spool 里是稿件（没有 at 字段），用 mtime >= 窗口起点判；
//   · 覆盖写也要查：宿主对同一 id 的 <id>.json 是覆盖写，只比文件名集会漏掉
//     「把上一轮留下的回执改写掉」。
//
// 抓得住的：任何一条把宿主/CLI 的落点指回家目录的路径——测试自己 spawn 的宿主，
// 或者 Chrome 连上残留注册表 manifest 拉起来的宿主（回执同样落家目录）。
// 抓不住的：① 只跑单个 suite 而不经过 runner（所以 t_native_host.js 内部
// 另有一条针对自己的断言）；② 窗口内并行进来的真实用户 push / 另一轮测试
// （at/mtime 落在窗口内 → 误报，见报告「遗留风险」）。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = path.join(os.homedir(), '.pubkit');
const IDENTITY_FILE = path.join(HOME, 'extension-id');
const IDENTITY_DIR = path.join(HOME, 'extension-ids');

function names(dir) {
  try { return fs.readdirSync(dir).sort(); } catch (e) { return []; }
}

function fileMtime(p) {
  try { return fs.statSync(p).mtimeMs; } catch (e) { return NaN; }
}

function receiptAt(dir, name) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    return j && typeof j.at === 'string' ? Date.parse(j.at) : NaN;
  } catch (e) { return NaN; }
}

function snapshot() {
  return {
    enabled: process.env.PUBKIT_HOME_GUARD !== 'off',
    t0: Date.now(),
    receipts: names(path.join(HOME, 'receipts')),
    spool: names(path.join(HOME, 'spool')),
    identity: {
      exists: fs.existsSync(IDENTITY_FILE),
      mtime: fileMtime(IDENTITY_FILE),
      files: names(IDENTITY_DIR)
    }
  };
}

// 对比 before / after，挑出「本次运行窗口内被写过」的文件。
//
// 注意是**所有**文件都查 at/mtime，不是只查新文件名：宿主写回执是覆盖写
// （同一 id 的 <id>.json 会被反复重写），只比对文件名集会漏掉「把上一轮留下
// 的回执改写掉」这种污染。
function diff(before, after) {
  const rDir = path.join(HOME, 'receipts');
  const sDir = path.join(HOME, 'spool');
  const t0 = before.t0;
  const t1 = Date.now();
  const hitReceipts = [];
  const hitSpool = [];
  const hitIdentity = [];
  for (const n of names(rDir)) {
    const at = receiptAt(rDir, n);
    if (!isNaN(at) && at >= t0 && at <= t1) hitReceipts.push(n);
    // at 读不到（不是回执 / 写了一半）且是本次新出现的 → 宁可误报
    else if (isNaN(at) && before.receipts.indexOf(n) < 0) hitReceipts.push(n + '（新文件且无 at 字段）');
  }
  for (const n of names(sDir)) {
    let mtime = NaN;
    try { mtime = fs.statSync(path.join(sDir, n)).mtimeMs; } catch (e) {}
    if (!isNaN(mtime) && mtime >= t0) hitSpool.push(n);
    else if (isNaN(mtime) && before.spool.indexOf(n) < 0) hitSpool.push(n + '（新文件且读不到 mtime）');
  }
  // 扩展 ID 发现文件（2026-11-15）：宿主在扩展连上时覆盖写。
  // 明文文件用 mtime 判；结构化目录逐个文件判。
  {
    const idMtime = fileMtime(IDENTITY_FILE);
    if (!isNaN(idMtime) && idMtime >= t0) hitIdentity.push('extension-id');
    else if (isNaN(idMtime) && fs.existsSync(IDENTITY_FILE)
      && !(before.identity && before.identity.exists)) {
      hitIdentity.push('extension-id（新文件且读不到 mtime）');
    }
    for (const n of names(IDENTITY_DIR)) {
      const mt = fileMtime(path.join(IDENTITY_DIR, n));
      if (!isNaN(mt) && mt >= t0) hitIdentity.push('extension-ids/' + n);
      else if (isNaN(mt) && !(before.identity && before.identity.files.indexOf(n) >= 0)) {
        hitIdentity.push('extension-ids/' + n + '（新文件且读不到 mtime）');
      }
    }
  }
  const parts = [];
  if (hitReceipts.length) parts.push('receipts 被写入 ' + hitReceipts.join(','));
  if (hitSpool.length) parts.push('spool 被写入 ' + hitSpool.join(','));
  if (hitIdentity.length) parts.push('extension-id 被写入 ' + hitIdentity.join(','));
  return {
    skipped: before.enabled === false,
    clean: before.enabled === false || parts.length === 0,
    hitReceipts: hitReceipts,
    hitSpool: hitSpool,
    hitIdentity: hitIdentity,
    home: HOME,
    summary: parts.join('；')
  };
}

function report(leak) {
  const lines = ['  ── ~/.pubkit 隔离守护 ──'];
  if (leak.skipped) {
    lines.push('  SKIP  PUBKIT_HOME_GUARD=off：本次不判（并行跑另一轮测试时才该用，'
      + '它同时会关掉真污染的检测）');
  } else if (leak.clean) {
    lines.push('  PASS  ' + leak.home + ' 未被写入（receipts / spool / extension-id 均无本次运行窗口内的写入）');
  } else {
    lines.push('  FAIL  测试往用户家目录写了东西：' + leak.summary);
    lines.push('        家目录：' + leak.home);
    lines.push('        修法：让拉起宿主 / 调 push CLI 的那一侧把 PUBKIT_SPOOL_DIR、');
    lines.push('        PUBKIT_RECEIPT_DIR 与 PUBKIT_EXTENSION_ID_FILE 一起指到临时目录');
    lines.push('        （样板：tests/t_browser_target.js 的 spawnHost、tests/e2e/verify20.js');
    lines.push('        的 wrapper、tests/t_native_host.js）。');
    lines.push('        别改 agent/native-host.mjs 的默认值——默认写 ~/.pubkit 是产品行为。');
    lines.push('        若已确认是**并行**的另一轮测试 / 真实用户 push 写进去的（窗口内撞车），');
    lines.push('        可设 PUBKIT_HOME_GUARD=off 跳过本闸门——那会同时关掉真污染的检测。');
  }
  return lines.join('\n');
}

module.exports = { HOME: HOME, snapshot: snapshot, diff: diff, report: report };
