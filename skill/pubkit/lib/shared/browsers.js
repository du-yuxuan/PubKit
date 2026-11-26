// 共享层：浏览器定义 / 探测 / targetBrowser 归一。
//
// 来源：外部排版层/lib/browsers.js（merge-base c08ff2e；PubKit 侧
// 新增 ego lite，mpdesign 侧未改）。只依赖 Node 内置模块（fs/path/os）。
//
// fork 后需手动同步：外部排版层/lib/browsers.js 与 mpdesign 工作树
// 的同名文件各自独立。

// 本机浏览器探测：给 `cli.js browsers` 与 `push --browser <id>` 用。
//
// 为什么单独一个模块：`push` 的 targetBrowser 字段要能被校验（写错 slug 必须在
// 投放前就报错，而不是等宿主把稿件跳过），而 `browsers` 子命令要把同一套 slug
// 列表和「本机装了哪些」列出来。两者共用一份定义，才不会出现「CLI 说支持、
// 宿主说不支持」这种漂移。slug 集合与 agent/native-host.mjs、agent/register.sh
// 一致（chrome / arc / edge / brave / chromium / zigzag / ego，完整清单见下方
// BROWSER_DEFS——加浏览器时改那里，别再手抄一份列表）。
//
// 只用 Node 内置模块（fs / path / os），不引入任何依赖。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// 浏览器 slug 定义。
//
// userData 候选目录是**相对 HOME 的相对路径**，按平台分组：
//   mac   —— Library/Application Support/<x>
//   linux —— .config/<x>（少数发行版是 .<x>）
//   win   —— AppData/Local/<x>
//
// 三组路径都指向**用户数据目录**（不是程序安装目录）：扩展与宿主 manifest 都
// 住在用户数据目录里（Default/Preferences、NativeMessagingHosts/），
// 找错目录就什么都探测不到。
//
// 为什么用 HOME 而不是 os.homedir() / LOCALAPPDATA：
//   宿主（native-host.mjs）与本模块必须看到**同一个**家目录。Windows 上
//   os.homedir() 走 USERPROFILE、而 Git Bash 又会自己设 HOME，两者常常不一致，
//   探测结果会随启动方式漂。用 HOME 作基准、且 HOME 缺失时退回 os.homedir()，
//   行为可预期（Windows 上 HOME/AppData/Local 即 LOCALAPPDATA）。
const BROWSER_DEFS = [
  { id: 'chrome', label: 'Chrome', mac: 'Google/Chrome', linux: 'google-chrome', win: 'Google/Chrome/User Data' },
  { id: 'arc', label: 'Arc', mac: 'Arc/User Data', linux: 'arc', win: 'Arc/User Data' },
  { id: 'edge', label: 'Edge', mac: 'Microsoft Edge', linux: 'microsoft-edge', win: 'Microsoft/Edge/User Data' },
  { id: 'brave', label: 'Brave', mac: 'BraveSoftware/Brave-Browser', linux: 'brave-browser', win: 'BraveSoftware/Brave-Browser/User Data' },
  { id: 'chromium', label: 'Chromium', mac: 'Chromium', linux: 'chromium', win: 'Chromium/User Data' },
  { id: 'zigzag', label: 'Zigzag', mac: 'Zigzag', linux: 'zigzag', win: 'Zigzag' },
  // ego lite：只确认了 Windows 的用户数据目录布局（%LOCALAPPDATA%\Citro Labs\
  // ego lite\User Data，即 HOME/AppData/Local/Citro Labs/ego lite/User Data），
  // mac / linux 长什么样没核实过，所以**不填**——candidateDirs() 对缺失字段有
  // if (def.mac) / if (def.linux) 保护，留空等于该平台不参与探测，
  // 比编一个看着像其实不对的路径诚实。以后确认了再补。
  { id: 'ego', label: 'ego lite', win: 'Citro Labs/ego lite/User Data' },
];

const BROWSER_IDS = BROWSER_DEFS.map(function (b) { return b.id; });

// 宿主 manifest 的名字（Chrome native messaging 的约定名）。
const HOST_MANIFEST = 'com.pubkit.agent.json';

// 家目录：HOME 优先，缺失时退回 os.homedir()。
function homeDir() {
  const h = process.env.HOME;
  if (h && String(h).trim()) return String(h).trim();
  return os.homedir();
}

// 归一化 targetBrowser：
//   undefined / null / 空串 → null（= 不定向，任意浏览器都收）
//   '  ZigZag  '            → 'zigzag'
//   'firefox'              → 抛错（只支持 BROWSER_DEFS 里列的 slug）
//   42                     → 抛错（不是字符串）
//
// 非法值必须在写入 spool **之前**就拒绝：稿件一旦落盘，宿主会把它当成
// 「发给某个浏览器」的稿件，字段拼错就等于把稿件投给了 nobody。
function normalizeTargetBrowser(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('targetBrowser 必须是字符串（浏览器 id），收到 ' + typeof value);
  }
  const v = value.trim().toLowerCase();
  if (!v) return null;
  if (BROWSER_IDS.indexOf(v) === -1) {
    throw new Error('只支持这些浏览器 id：' + BROWSER_IDS.join(' / ') + '（收到 "' + value + '"）');
  }
  return v;
}

function exists(p) {
  try { return fs.existsSync(p); } catch (e) { return false; }
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return null;
  }
}

// 某个浏览器的候选 userData 目录（按 mac / linux / win 三种布局各给一个）。
function candidateDirs(def) {
  const home = homeDir();
  const out = [];
  if (def.mac) out.push(path.join(home, 'Library', 'Application Support', def.mac));
  if (def.linux) {
    out.push(path.join(home, '.config', def.linux));
    out.push(path.join(home, '.' + def.linux));
  }
  if (def.win) out.push(path.join(home, 'AppData', 'Local', def.win));
  return out;
}

// 宿主 manifest 是否注册：<userData>/NativeMessagingHosts/com.pubkit.agent.json。
//
// Zigzag 没有自己的 NativeMessagingHosts 目录（它读 Chrome 系的共享目录），
// 所以对它来说 hostRegistered 恒为 false —— 那是事实，不是漏检。
function hostManifestPath(userDataDir) {
  return path.join(userDataDir, 'NativeMessagingHosts', HOST_MANIFEST);
}

// Chromium 系扩展：读 <userData>/Default/Preferences 的 extensions.settings，
// 找出 manifest.name 里带 PubKit 的那一个。
function chromiumExtension(userDataDir) {
  const prefs = readJson(path.join(userDataDir, 'Default', 'Preferences'));
  const settings = prefs && prefs.extensions && prefs.extensions.settings;
  if (!settings || typeof settings !== 'object') return null;
  const ids = Object.keys(settings);
  for (const id of ids) {
    const entry = settings[id];
    if (!entry || typeof entry !== 'object') continue;
    const name = entry.manifest && entry.manifest.name;
    if (!name || String(name).indexOf('PubKit') === -1) continue;
    return {
      extensionPath: entry.path || null,
      extensionVersion: (entry.manifest && entry.manifest.version) || null,
      extensionId: id,
    };
  }
  return null;
}

// Zigzag 扩展：<userData>/Extensions/<extid>/state.json 的 unpackedPath。
function zigzagExtension(userDataDir) {
  const extDir = path.join(userDataDir, 'Extensions');
  let names = [];
  try { names = fs.readdirSync(extDir); } catch (e) { return null; }
  for (const name of names) {
    const state = readJson(path.join(extDir, name, 'state.json'));
    if (!state || typeof state !== 'object') continue;
    const unpacked = state.unpackedPath;
    if (!unpacked) continue;
    const manifest = readJson(path.join(unpacked, 'manifest.json'));
    const name2 = manifest && manifest.name;
    if (name2 && String(name2).indexOf('PubKit') === -1) continue;
    return {
      extensionPath: unpacked,
      extensionVersion: state.version || (manifest && manifest.version) || null,
      extensionId: name,
    };
  }
  return null;
}

// 探测本机浏览器。
// 返回 [{id, label, installed, userDataDir, hostRegistered, extensionPath, extensionVersion}]，
// 只列**检测到**的浏览器（装了就列，没装不列——避免用户以为要装六个）。
function detectBrowsers() {
  const rows = [];
  for (const def of BROWSER_DEFS) {
    const dirs = candidateDirs(def);
    let userDataDir = null;
    for (const d of dirs) {
      if (exists(d)) { userDataDir = d; break; }
    }
    if (!userDataDir) continue;

    const ext = def.id === 'zigzag'
      ? zigzagExtension(userDataDir)
      : chromiumExtension(userDataDir);

    rows.push({
      id: def.id,
      label: def.label,
      installed: true,
      userDataDir: userDataDir,
      hostRegistered: exists(hostManifestPath(userDataDir)),
      extensionPath: ext ? ext.extensionPath : null,
      extensionVersion: ext ? ext.extensionVersion : null,
    });
  }
  return rows;
}

module.exports = {
  BROWSER_IDS,
  BROWSER_DEFS,
  HOST_MANIFEST,
  normalizeTargetBrowser,
  detectBrowsers,
  homeDir,
};
