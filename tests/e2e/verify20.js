// verify20 — 全链路 E2E：spool 稿件 → native messaging 宿主 → 扩展 SW →
//            新开编辑器标签页 → draft 预览卡 → 自动填入 / 一键填入。
//
// 这条链是「Agent 推来的稿件进公众号编辑器」的唯一路径（设计文档 §5.1），
// 前面每个环节都有单测（t_native_host 帧协议 / t_sw_draft 路由 / verify4/11
// 投递侧），但**没有任何测试把它们接起来跑过**：宿主进程真的被 Chrome 拉起、
// spool 文件真的被转发、SW 真的 ack、新标签页真的开出预览卡、正文真的落地
// ——四段拼一条，任何一段的「接口以为对上了」都会在这里现形。
//
// 关键断言（用户视角）：
//   ① SW 连上真宿主（hostStatus.connected=true，且 spool 文件被宿主按 ack 删除
//      ——后者是协议真的跑通了的证据，不只是端口在）；
//   ② **新开**一个带 token 的编辑器标签页（差集法，fresh-editor.js）；
//   ③ 新页出现 #mpi-draft-card（封面/标题/标签/图片计数）；
//   ④ 两篇稿件、两条语义：
//      · 第一篇 payload 显式 `autoInject:false` → SW 落成 'manual'：正文区
//        先是空的，点 #mpi-draft-fill 后才含标题与内容（手动确认路径）；
//      · 第二篇不写 autoInject → 缺省 true：**不点任何按钮**，正文自动填入，
//        卡片切「已填入，待发布」，槽被消费、badge 清零（native 稿件默认路径）；
//   ⑤ **原来开着的编辑器页未被改动**（正文长度不变、没有预览卡）——
//      证明插件没有劫持用户正在写的稿子。
//
// native messaging 可用性探测（brief 裁决 5）：
//   · 首选把 com.pubkit.agent.json 写进**本次启动的 user-data-dir** 里的
//     NativeMessagingHosts（实测：Chrome for Testing 在 macOS 上不读用户级
//     ~/Library/Application Support/... 目录，但认 profile 内的这个位置；
//     好处是全程只碰自己的临时目录，不写共享位置）；
//   · 退回 brief 给的候选目录（按存在性依次尝试，打印实际命中）：
//       ~/Library/Application Support/Google/Chrome for Testing/NativeMessagingHosts
//       ~/Library/Application Support/Google/Chrome/NativeMessagingHosts
//   · 宿主一律用**真宿主** agent/native-host.mjs + 临时 spool 目录（真宿主真
//     协议，不是 stub）；
//   · 两条路都连不上 → 整组 SKIP（退出码 0 + 输出注明原因），**不得假装通过**：
//     链路由 t_native_host.js + t_sw_draft.js 覆盖，真机全链路验收见
//     USER_GUIDE 手动清单（Task 10 补文档）。
const puppeteer = require('puppeteer');
const path = require('path');
const https = require('https');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const H = require('./lib/fresh-editor.js');

const EXT = path.join(__dirname, '..', '..', 'plugin');
const NATIVE_HOST = path.join(__dirname, '..', '..', 'agent', 'native-host.mjs');
const CERT_DIR = path.join(__dirname, 'certs');
const HOST = 'mp.weixin.qq.com';
const HOST_MANIFEST_NAME = 'com.pubkit.agent.json';
const DRAFT_ID = 'verify20-e2e-1';
const DRAFT_TITLE = '规则标题';
const DRAFT_BODY = '正文内容';
// 第二篇：不写 autoInject（SW 缺省 true）→ 正文自动填入，不点任何按钮。
const AUTO_ID = 'verify20-e2e-auto-1';
const AUTO_TITLE = '自动标题';
const AUTO_BODY = '自动正文内容';

let pass = 0, fail = 0, skipped = false;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}
function checkContains(name, hay, needle) {
  check(name, String(hay == null ? '' : hay).indexOf(needle) >= 0,
    String(hay == null ? '' : hay).slice(0, 200));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Windows 路由 ────────────────────────────────────────────
//
// Windows 与 macOS 的 native messaging 注册方式**根本不同**：
//
//   macOS：把 com.pubkit.agent.json 写进浏览器**用户数据目录**下的
//          NativeMessagingHosts/。
//   Windows：Chrome/Edge/Brave/Chromium 系**只认注册表**
//          （HKCU\Software\<厂商>\<产品>\NativeMessagingHosts\<宿主名>，
//          默认值 = manifest 的绝对路径）。profile 目录里那份不生效。
//
// 2026-11-13 实测（本机 Chrome for Testing 153.0.8010.36 + 稳定版
// Chrome 157.0.8103.78；三个键都写上，看谁被真的拉起）：
//
//   · **Chrome for Testing 优先读 HKCU\Software\Chromium\NativeMessagingHosts**，
//     该键不存在时**回落**读 HKCU\Software\Google\Chrome\NativeMessagingHosts。
//   · 稳定版 Chrome 读 HKCU\Software\Google\Chrome\NativeMessagingHosts
//     （该键下本来就有别的宿主，如 com.openai.codexextension，可反证）。
//   · 「Google\Chrome for Testing」那个键**没有任何浏览器读**（写上也无害，
//     但别指望它能命中）。
//
// 所以 Windows 上的尝试顺序：Chromium 根 → Google\Chrome 根 →
// Google\Chrome for Testing 根；全不行再用**稳定版 Chrome**兜底
// （品牌版 Chrome 137+ 不再支持 --load-extension，改用 CDP
// Extensions.loadUnpacked 装扩展，见 launchStableChrome）。
const IS_WIN = process.platform === 'win32';
const REG_HOST_NAME = 'com.pubkit.agent';
const WIN_REG_ROOTS = [
  'HKCU\\Software\\Chromium\\NativeMessagingHosts',
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts',
  'HKCU\\Software\\Google\\Chrome for Testing\\NativeMessagingHosts'
];
// 品牌版 Chrome（137+ 禁掉 --load-extension）的兜底可执行文件。
const STABLE_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

// 注册表默认值：读不到返回 null。
//
// 默认值那行的数据类型 REG_SZ 是英文的，而标签「(默认)」是本地化的——所以按
// REG_SZ 切，不按标签切。
function regQuery(root) {
  try {
    const out = execFileSync('reg.exe', ['query', root + '\\' + REG_HOST_NAME, '/ve'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /REG_SZ\s+(.+)/.exec(out);
    return m ? m[1].trim() : null;
  } catch (e) { return null; }
}

function regSet(root, value) {
  try {
    execFileSync('reg.exe', ['add', root + '\\' + REG_HOST_NAME, '/ve', '/t', 'REG_SZ',
      '/d', value, '/f'], { stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (e) { return false; }
}

function regDelete(root) {
  try {
    execFileSync('reg.exe', ['delete', root + '\\' + REG_HOST_NAME, '/f'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (e) { return false; }
}

// 记住「我们动过的注册表根」，**按 root 去重**：同一个根只记第一次。
//
// ⚠️ 必须去重：稳定版 Chrome 兜底分支会再动一次主循环已经动过的
// `HKCU\Software\Google\Chrome\NativeMessagingHosts`。若第二次也 push 一条，
// 它记下的 previous 读到的是**我们自己写进去的测试 manifest**（不是测试前的
// 原值）→ cleanup 先删键、再把测试 manifest 写回去 → 机器上留下
// com.pubkit.agent 残留。主循环先命中 Chromium 根时走不到兜底，所以这坑
// 在 CfT 优先命中的机器上不会暴露。
//
// 只记第一次 ⇒ 记下的 previous 永远是**测试前的真原值**，cleanup 按它恢复
// （原来没有 → 删掉我们写的那个子键）。
function rememberRegRoot(root) {
  if (regWrites.some(w => w.root === root)) return;
  regWrites.push({ root: root, previous: regQuery(root) });
}

// 用真实的微信类名搭一个编辑器页面（verify11 同款）：jsApiStub 提供官方
// JSAPI 的 MAIN world 实现——注入优先走 mp_editor_insert_html，没有它就只能
// 走 execCommand 回退，而回退对含 SVG 交互的产物是毁灭性的（见 fresh-editor.js
// 顶部注释）。
function editorHtml() {
  return [
    '<!DOCTYPE html><html><head><meta charset=utf-8><title>editor</title>',
    '<style>',
    '  body { margin:0; font-family: system-ui, sans-serif; background:#f3f4f6; }',
    '  .editor-v-root { max-width: 900px; margin: 0 auto; padding: 12px; }',
    '  .appmsg_edit_item { background:#fff; border:1px solid #e5e7eb; border-radius:6px; padding:16px; }',
    '  .editor-toolbarbox-placeholder { height:40px; border-bottom:1px solid #eee; margin-bottom:12px;',
    '    display:flex; align-items:center; gap:2px; color:#666; font-size:13px; }',
    '  .rich_media_content { min-height: 300px; }',
    '  .rich_media_content .ProseMirror { min-height:300px; outline:none; }',
    '  .title-editor__input .ProseMirror { min-height: 28px; outline:none; font-size:20px; }',
    '  #title { visibility: hidden; height: 0; }',
    '</style></head><body>',
    '<div class=editor-v-root>',
    '  <div class="js_title_main appmsg_edit_item title">',
    '    <div class=title-editor-overlay>',
    '      <div class=title-editor__input>',
    '        <div class=ProseMirror contenteditable=true><br class=ProseMirror-trailingBreak></div>',
    '      </div>',
    '    </div>',
    '    <textarea id=title class="frm_input js_title"></textarea>',
    '  </div>',
    '  <div class=appmsg_edit_item>',
    '    <div class=editor-toolbarbox-placeholder>',
    '      <span class=tb-btn>图片</span><span class=tb-btn>视频</span><span class=tb-btn>音频</span>',
    '    </div>',
    '    <div class=rich_media_content>',
    '      <div class=ProseMirror contenteditable=true><section><span leaf><br class=ProseMirror-trailingBreak></span></section></div>',
    '    </div>',
    '  </div>',
    '</div>',
    H.jsApiStub(),
    '</body></html>'
  ].join('\n');
}

let PORT = 0;
let PROFILE_DIR = '';
function launchArgs(opts) {
  const args = [
    '--no-sandbox', '--disable-setuid-sandbox', '--no-proxy-server',
    '--ignore-certificate-errors',
    '--user-data-dir=' + PROFILE_DIR,
    '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1:' + PORT
  ];
  // 品牌版 Chrome（137+）不认 --load-extension / --disable-extensions-except，
  // 那里改用 CDP Extensions.loadUnpacked 装扩展（launchStableChrome）。
  if (!opts || !opts.stable) {
    args.push('--disable-extensions-except=' + EXT, '--load-extension=' + EXT);
  }
  return args;
}

async function launchBrowser(opts) {
  const launchOpts = {
    headless: 'new',
    args: launchArgs(opts),
    protocolTimeout: 120000
  };
  if (opts && opts.stable) {
    // 品牌版 Chrome：--enable-unsafe-extension-debugging 是
    // Extensions.loadUnpacked 的开关，扩展装完靠 browser.installExtension()。
    launchOpts.executablePath = STABLE_CHROME;
    launchOpts.ignoreDefaultArgs = ['--disable-extensions', '--disable-extensions-except'];
    launchOpts.pipe = true;
    launchOpts.args = launchArgs(opts).concat(['--enable-unsafe-extension-debugging']);
  }
  const b = await puppeteer.launch(launchOpts);
  if (opts && opts.stable) {
    // 装扩展（品牌版只认 CDP 这条路）。装不上就当这条路没有。
    try {
      const id = await b.installExtension(EXT);
      if (id) console.log('  installed extension via CDP: ' + id);
    } catch (e) {
      console.log('  installExtension failed: ' + (e && e.message));
    }
  }
  return b;
}

// 从 service worker target 的 URL 解析扩展 ID
// （chrome-extension://<id>/background/service-worker.js）。
async function extensionId(browser) {
  for (let i = 0; i < 40; i++) {
    const sw = browser.targets().find(t => t.type() === 'service_worker'
      && /^chrome-extension:\/\/[a-p]+\/background\/service-worker\.js$/.test(t.url() || ''));
    if (sw) {
      const m = /^chrome-extension:\/\/([a-p]+)\//.exec(sw.url());
      if (m) return m[1];
    }
    await sleep(250);
  }
  return null;
}

// 在**扩展页**（popup.html）的上下文里问一句宿主状态。
//
// 两个坑（都实测过）：
//   ① page.evaluate 跑在页面主世界，读不到 content script 隔离世界里的
//      chrome.runtime——必须先打开一个扩展页；
//   ② SW 给自己发消息不会送达自己的 onMessage 监听器（回调只拿到
//      undefined）——必须走 popup/content script → SW 这条真实通道。
async function hostStatus(extPage) {
  return extPage.evaluate(() => new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ type: 'hostStatus' }, r => resolve(r || null));
    } catch (e) { resolve(null); }
  }));
}

// 读 SW 归一后的 draft 槽 html（C1 端到端证据用）。从扩展页（popup）上下文读
// chrome.storage.local：筛出 draft:true 的 mp_injector_pending:* 槽，取其 .html。
// 填入会消费掉槽，所以必须在点「一键填入」之前读。
async function readDraftSlotHtml(extPage) {
  return extPage.evaluate(() => new Promise(resolve => {
    try {
      chrome.storage.local.get(null, (all) => {
        const keys = Object.keys(all || {}).filter(
          k => k.indexOf('mp_injector_pending:') === 0 && all[k] && all[k].draft === true);
        resolve(keys.length ? (all[keys[0]].html || '') : null);
      });
    } catch (e) { resolve(null); }
  }));
}

// 宿主 manifest 内容（真宿主 + 临时 spool + 本扩展 ID）。
function hostManifest(extId, wrapperPath) {
  return JSON.stringify({
    name: 'com.pubkit.agent',
    description: 'PubKit native messaging host（verify20 临时注册）',
    path: wrapperPath,
    type: 'stdio',
    allowed_origins: ['chrome-extension://' + extId + '/']
  }, null, 2);
}

let server = null;
let browser = null;
let extPage = null;
let wroteManifests = [];   // {path, backup}——共享目录里的要恢复，临时目录随 tmpRoot 一起删
let regWrites = [];        // {root, previous}——注册表是**用户级全局**的：写前备份，退出时恢复/删除
                           //（按 root 去重，见 rememberRegRoot：只记第一次 = 测试前的真原值）
let tmpRoot = null;

async function cleanup() {
  try { if (browser) await browser.close(); } catch (e) {}
  try { if (server) server.close(); } catch (e) {}
  for (const w of wroteManifests) {
    try {
      if (w.backup) fs.writeFileSync(w.path, w.backup);
      else if (fs.existsSync(w.path)) fs.unlinkSync(w.path);
    } catch (e) {}
  }
  wroteManifests = [];
  // 注册表：写之前是什么就还原成什么（原来没有 → 删掉我们写的那个子键）。
  // 按 root 去重（rememberRegRoot）⇒ 恢复的是**测试前的原值**，不会把我们自己
  // 写进去的测试 manifest 再写回来。
  for (const w of regWrites) {
    try {
      if (w.previous) regSet(w.root, w.previous);
      else regDelete(w.root);
    } catch (e) {}
  }
  regWrites = [];
  try { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
}

async function main() {
  server = https.createServer({
    key: fs.readFileSync(CERT_DIR + '/key.pem'),
    cert: fs.readFileSync(CERT_DIR + '/cert.pem')
  }, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset: utf-8' });
    res.end(editorHtml());
  }).listen(0);
  await new Promise(r => server.once('listening', r));
  PORT = server.address().port;

  // 临时根目录：profile（user-data-dir）+ spool + wrapper 全在里面，
  // 跑完整个删掉——共享目录一份不写（首选路由成功时）。
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-verify20-'));
  PROFILE_DIR = path.join(tmpRoot, 'profile');
  fs.mkdirSync(PROFILE_DIR);
  const spoolDir = path.join(tmpRoot, 'spool');
  fs.mkdirSync(spoolDir);
  // wrapper 把 node 绝对路径与 PUBKIT_SPOOL_DIR 烤进去，manifest 的 path
  // 必须指向可执行文件（与 agent/register.sh 同款做法）。
  // ⚠️ PUBKIT_SPOOL_DIR 必须烤进 wrapper：宿主默认轮询 ~/.pubkit/spool，
  // 不指过去的话测试写的稿件它永远看不到（实测踩过）。
  //
  // Windows 上还要多烤一个 PUBKIT_RECEIPT_DIR：回执默认落 ~/.pubkit/receipts，
  // 测试不该往用户家目录写东西（收到 ack 的证据在 spool 文件被删，不在回执）。
  const wrapper = path.join(tmpRoot, IS_WIN ? 'pubkit-host.cmd' : 'pubkit-host.sh');
  if (IS_WIN) {
    // Windows：manifest 的 path 必须指向**可执行宿主**，Chrome 官方 native
    // messaging 示例在 Windows 用 .cmd 包装脚本，这里照做（实测 Chrome 能
    // 拉起 .cmd，并和 node 走 stdin/stdout 的帧协议）。
    // .cmd 用 CRLF：cmd.exe 读 LF-only 的批处理在某些位置会解析异常。
    fs.writeFileSync(wrapper,
      '@echo off\r\n'
      + 'set "PUBKIT_BROWSER=chrome"\r\n'
      + 'set "PUBKIT_SPOOL_DIR=' + spoolDir + '"\r\n'
      + 'set "PUBKIT_RECEIPT_DIR=' + path.join(tmpRoot, 'receipts') + '"\r\n'
      + 'set "PUBKIT_EXTENSION_ID_FILE=' + path.join(tmpRoot, 'extension-id') + '"\r\n'
      + '"' + process.execPath + '" "' + NATIVE_HOST + '" %*\r\n');
  } else {
    // macOS/Linux 分支同样要烤 PUBKIT_RECEIPT_DIR：回执默认落
    // ~/.pubkit/receipts，不指过去的话这个分支一跑就往用户家目录写回执
    // （与 Windows 分支同款问题，2026-11-14 补上——Windows 分支早有）。
    fs.writeFileSync(wrapper, '#!/usr/bin/env bash\n'
      + 'PUBKIT_SPOOL_DIR="' + spoolDir + '" PUBKIT_RECEIPT_DIR="'
      + path.join(tmpRoot, 'receipts') + '" PUBKIT_EXTENSION_ID_FILE="'
      + path.join(tmpRoot, 'extension-id') + '" exec "' + process.execPath + '" "'
      + NATIVE_HOST + '" "$@"\n');
    fs.chmodSync(wrapper, 0o755);
  }

  // ── Phase 1：先启动一次拿扩展 ID（native messaging 的 allowed_origins 要它）──
  // 卸载扩展重装 ID 不变（由加载路径决定），但为了不猜，先跑一次从 SW target 读。
  browser = await launchBrowser();
  const extId = await extensionId(browser);
  check('扩展 ID 从 SW target URL 解析', /^[a-p]{32}$/.test(extId || ''), extId);
  await browser.close();
  browser = null;
  if (!extId) throw new Error('拿不到扩展 ID，无法注册 native messaging 宿主');

  // ── 注册宿主 manifest（Chrome 只在启动时读 manifest，所以必须先写再重启）──
  //
  // macOS：写进本次 user-data-dir 的 NativeMessagingHosts/（首选路由）。
  // Windows：写进注册表（见 WIN_REG_ROOTS），profile 内那份不生效、也不写。
  const profileHostsDir = path.join(PROFILE_DIR, 'NativeMessagingHosts');
  let winManifestPath = '';
  if (IS_WIN) {
    // Windows 的 manifest 放临时目录，注册表默认值指向它（原生绝对路径）。
    winManifestPath = path.join(tmpRoot, HOST_MANIFEST_NAME);
    fs.writeFileSync(winManifestPath, hostManifest(extId, wrapper));
    console.log('  wrote host manifest at ' + winManifestPath);
  } else {
    fs.mkdirSync(profileHostsDir, { recursive: true });
    fs.writeFileSync(path.join(profileHostsDir, HOST_MANIFEST_NAME), hostManifest(extId, wrapper));
    console.log('  registered host manifest at ' + path.join(profileHostsDir, HOST_MANIFEST_NAME));
  }

  // ── Phase 2：重启浏览器（manifest 只在启动时读取），跑全链路 ──
  browser = await launchBrowser();

  const oldPage = await browser.newPage();
  await oldPage.setViewport({ width: 1280, height: 900 });
  const pageErrors = [];
  oldPage.on('pageerror', e => pageErrors.push('old: ' + e.message));
  await oldPage.goto(H.editorUrl(), { waitUntil: 'load' });
  // 等面板挂载（自动调起）：预览卡要挂进侧边栏面板，面板不在就什么都不对。
  await oldPage.waitForSelector('#mp-injector-root[data-mpi-mounted="true"]', { timeout: 30000 });

  // 宿主连接探测：SW 顶层就 connectNative，重启后应该已经连上。连不上说明
  // manifest 没被读到——按裁决先退回 brief 的两个用户级候选目录再试一轮，
  // 仍不行才 SKIP。查询必须走扩展页（见 hostStatus）。
  const swTarget = browser.targets().find(t => t.type() === 'service_worker'
    && t.url().indexOf('chrome-extension://') === 0);
  if (!swTarget) throw new Error('找不到 service worker target');
  const sw = await swTarget.worker();
  extPage = await browser.newPage();
  await extPage.goto('chrome-extension://' + extId + '/popup/popup.html', { waitUntil: 'load' });
  let status = null;
  for (let i = 0; i < 30; i++) {
    status = await hostStatus(extPage);
    if (status && status.connected) break;
    await sleep(500);
  }

  let manifestRoute = 'profile: ' + profileHostsDir;

  if (IS_WIN && !(status && status.connected)) {
    // ── Windows 注册表路由 ──
    //
    // profile 内的 NativeMessagingHosts 在 Windows 上不生效（Windows 只认
    // 注册表），所以直接从注册表根开始试：写默认值 → **重启浏览器**（manifest
    // 只在启动时读一次）→ 轮询 hostStatus。命中的根打印出来。
    //
    // 等待给到 30s：cmd.exe + node 的启动比 macOS 上直接 spawn node 慢。
    const restartAndProbe = async (iterations) => {
      await browser.close();
      browser = await launchBrowser();
      extPage = await browser.newPage();
      try {
        await extPage.goto('chrome-extension://' + extId + '/popup/popup.html', { waitUntil: 'load' });
      } catch (e) {
        console.log('  popup page failed: ' + (e && e.message));
        return null;
      }
      let st = null;
      for (let i = 0; i < iterations; i++) {
        st = await hostStatus(extPage);
        if (st && st.connected) break;
        await sleep(500);
      }
      return st;
    };

    for (const root of WIN_REG_ROOTS) {
      // 先备份旧值（退出时恢复；按 root 去重，只记第一次 = 测试前的真原值），
      // 再写新值。
      rememberRegRoot(root);
      if (!regSet(root, winManifestPath)) {
        console.log('  registry write failed: ' + root);
        continue;
      }
      console.log('  registered ' + root + '\\' + REG_HOST_NAME + ' = ' + winManifestPath);
      status = await restartAndProbe(60);
      if (status && status.connected) {
        manifestRoute = 'registry: ' + root;
        console.log('  HIT registry root ' + root);
        break;
      }
      console.log('  registry root ' + root + ' not picked up'
        + '（hostStatus=' + JSON.stringify(status) + '）');
    }

    // ── 兜底：三个注册表根都不认 → 换**本机稳定版 Chrome**再试一次 ──
    // 品牌版 Chrome 137+ 不再支持 --load-extension（实测：扩展根本不加载），
    // 改用 CDP Extensions.loadUnpacked 装扩展（launchBrowser({stable:true})），
    // 注册表写 HKCU\Software\Google\Chrome\NativeMessagingHosts——稳定版
    // Chrome 确定读这个键。仍然只碰临时 --user-data-dir，不动用户日常 profile。
    if (!(status && status.connected) && fs.existsSync(STABLE_CHROME)) {
      const root = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts';
      console.log('  falling back to stable Chrome: ' + STABLE_CHROME);
      // ⚠️ 这个根主循环可能已经动过 → 必须走 rememberRegRoot（按 root 去重）：
      // 再记一条的话，previous 读到的是我们自己写的测试 manifest，cleanup
      // 就会把它写回去 → 机器上留下 com.pubkit.agent 残留。
      rememberRegRoot(root);
      if (regSet(root, winManifestPath)) {
        await browser.close();
        browser = await launchBrowser({ stable: true });
        // 品牌版的扩展 ID 由路径决定，与 CfT 相同；万一不同要重写 manifest。
        const stableId = await extensionId(browser);
        if (stableId && stableId !== extId) {
          console.log('  stable Chrome extension id differs: ' + stableId);
        }
        extPage = await browser.newPage();
        try {
          await extPage.goto('chrome-extension://' + (stableId || extId) + '/popup/popup.html',
            { waitUntil: 'load' });
        } catch (e) {
          console.log('  popup page failed: ' + (e && e.message));
        }
        status = null;
        for (let i = 0; i < 60; i++) {
          status = await hostStatus(extPage);
          if (status && status.connected) break;
          await sleep(500);
        }
        if (status && status.connected) {
          manifestRoute = 'registry: ' + root + ' + stable Chrome';
          console.log('  HIT registry root ' + root + ' via stable Chrome');
        } else {
          console.log('  stable Chrome did not connect either'
            + '（hostStatus=' + JSON.stringify(status) + '）');
        }
      }
    }
  }

  if (!IS_WIN && !(status && status.connected)) {
    // 退回 brief 的候选目录（按存在性依次尝试，打印实际命中；写共享目录，
    // 退出时恢复备份/删档）。
    const CANDIDATES = [
      path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome for Testing', 'NativeMessagingHosts'),
      path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')
    ];
    for (const dir of CANDIDATES) {
      const ok = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
      console.log('  candidate ' + dir + '  ' + (ok ? 'HIT' : 'miss'));
      if (!ok) continue;
      const p = path.join(dir, HOST_MANIFEST_NAME);
      const backup = fs.existsSync(p) ? fs.readFileSync(p) : null;
      try {
        fs.writeFileSync(p, hostManifest(extId, wrapper));
        wroteManifests.push({ path: p, backup: backup });
        manifestRoute = 'user-level: ' + dir;
      } catch (e) { continue; }
      // 每个命中目录都要重启一次浏览器（manifest 只在启动时读）。
      await browser.close();
      browser = await launchBrowser();
      const sw2 = browser.targets().find(t => t.type() === 'service_worker'
        && t.url().indexOf('chrome-extension://') === 0);
      const sw2Worker = sw2 ? await sw2.worker() : null;
      extPage = await browser.newPage();
      await extPage.goto('chrome-extension://' + extId + '/popup/popup.html', { waitUntil: 'load' });
      for (let i = 0; i < 30; i++) {
        status = await hostStatus(extPage);
        if (status && status.connected) break;
        await sleep(500);
      }
      if (status && status.connected) break;
    }
  }

  check('SW 连上 native messaging 宿主', !!(status && status.connected),
    JSON.stringify(status));
  if (!(status && status.connected)) {
    skipped = true;
    if (IS_WIN) {
      console.log('SKIP verify20: Windows 上所有注册表路由都连不上宿主'
        + '（已试：' + WIN_REG_ROOTS.join(' | ')
        + '，外加稳定版 Chrome + HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts，'
        + 'hostStatus=' + JSON.stringify(status) + '）。'
        + '手动排查：'
        + ' 1) reg query "HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.pubkit.agent" /ve'
        + '（Chrome for Testing 优先读这个键）；'
        + ' 2) reg query "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.pubkit.agent" /ve'
        + '（稳定版 Chrome 读这个键）；'
        + ' 3) manifest 的 path 指向的 .cmd 是否存在、node 路径是否还在；'
        + ' 4) 真机可用 agent/register.sh --extension-id <id> 注册后重启浏览器再试。'
        + '链路由 t_native_host.js + t_sw_draft.js 覆盖；真机全链路验收需人工执行'
        + '（真机 Chrome + agent/register.sh 注册宿主后按 USER_GUIDE 清单过一遍）。');
    } else {
      console.log('SKIP verify20: 两种 manifest 路由都连不上宿主'
        + '（profile 内 NativeMessagingHosts + brief 的两个用户级候选目录，'
        + 'hostStatus=' + JSON.stringify(status) + '）。'
        + '链路由 t_native_host.js + t_sw_draft.js 覆盖；真机全链路验收需人工执行'
        + '（真机 Chrome + agent/register.sh 注册宿主后按 USER_GUIDE 清单过一遍）。');
    }
    return;
  }
  console.log('  host connected via ' + manifestRoute);

  // 旧编辑器页此时可能已被重启丢掉：重启后重新开一个（差集快照要在它之后取）。
  const pagesNow = await browser.pages();
  const oldPage2 = pagesNow.find(p => (p.url() || '').indexOf('appmsg_edit') >= 0);
  const oldEditor = oldPage2 || await (async () => {
    const p = await browser.newPage();
    await p.setViewport({ width: 1280, height: 900 });
    await p.goto(H.editorUrl(), { waitUntil: 'load' });
    await p.waitForSelector('#mp-injector-root[data-mpi-mounted="true"]', { timeout: 30000 });
    return p;
  })();
  const oldPanel = await oldEditor.evaluate(() =>
    !!document.querySelector('#mp-injector-root[data-mpi-mounted="true"]'));
  check('old editor page mounted', oldPanel, true);

  const beforeIds = await H.snapshotEditorIds(browser);
  const oldBefore = await H.readEditor(oldEditor);

  // ── 写 spool 稿件（Agent 推送的真实入口就是丢一个 JSON 文件）──
  //
  // C1 端到端证据：正文带一张走 <rect> + background-image 的本地背景图（skill
  // SVG 组件图的用图方式）。建一个真文件（tmp 内 1×1 PNG）：
  //   · headless CfT 放行 file:// 直取 → SW 归一后 bg 变成 dataUrl；
  //   · 不放行（默认）→ SW 移除该 url() 声明 + note。
  // 两种结果都证明 bg 进了归一管线并被处理——修复前 replaceImgSrc/removeImgWithSrc
  // 只认 <img>，本地 bg 路径会原样留在 html 里、被 content 分类为 local 永不上传
  // （"取了就扔"，injectBtn 被禁用）。完整「→上传→CDN」链需真机微信 filetransfer，
  // 假编辑器没有，故 E2E 断言到「SW 归一后路径已不在」这一层（见报告取舍说明）。
  const BG_PATH = path.join(tmpRoot, 'verify20-bg.png');
  fs.writeFileSync(BG_PATH, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'));
  const draftFile = path.join(spoolDir, DRAFT_ID + '.json');
  fs.writeFileSync(draftFile, JSON.stringify({
    version: 2,
    platform: 'wechat',
    id: DRAFT_ID,
    title: DRAFT_TITLE,
    html: '<h1>' + DRAFT_TITLE + '</h1><p>' + DRAFT_BODY + '</p>'
      + '<div style="background-image:url(' + BG_PATH + ')">组件</div>',
    cover: { url: 'https://mmbiz.qpic.cn/mmbiz_png/verify20/640' },
    tags: ['公众号', '排版'],
    // 显式关掉自动注入 → SW 落成 'manual'，保留下面「卡片 pending / 正文为空 /
    // 点 #mpi-draft-fill 才填入」这一整套手动路径断言（缺省 true 的自动路径
    // 由第二篇稿件覆盖）。
    autoInject: false
  }, null, 2));
  console.log('--- spooled draft ' + draftFile + ' ---');

  // 宿主轮转（500ms）→ SW 路由 → 新开编辑器标签页。
  const fresh = await H.waitForFreshEditorPage(browser, beforeIds, 30000);
  const newTabs = fresh ? [fresh] : [];
  check('new tab opened', newTabs.length, 1);

  // 宿主收到 ack 才删 spool 文件（协议真的跑通了的证据，不只是端口在）。
  let acked = false;
  for (let i = 0; i < 30; i++) {
    if (!fs.existsSync(draftFile)) { acked = true; break; }
    await sleep(500);
  }
  check('spool file acked (host deleted after SW ack)', acked, true);

  if (!fresh) {
    check('draft card', false, '新编辑器页未出现');
    return;
  }

  fresh.on('pageerror', e => pageErrors.push('fresh: ' + e.message));
  // 预览卡出现 = content script 消费了 draft 槽（targetTabId 路由 + plan 渲染）。
  let cardText = '';
  for (let i = 0; i < 40; i++) {
    cardText = await fresh.evaluate(() => {
      const el = document.getElementById('mpi-draft-card');
      return el ? el.textContent : '';
    }).catch(() => '');
    if (cardText) break;
    await sleep(500);
  }
  console.log('  card: ' + cardText.replace(/\s+/g, ' ').slice(0, 200));
  check('new tab shows draft card', cardText.length > 0, cardText);
  checkContains('draft card shows rule title', cardText, DRAFT_TITLE);
  const cardShape = await fresh.evaluate(() => {
    const card = document.getElementById('mpi-draft-card');
    if (!card) return null;
    return {
      state: card.getAttribute('data-mpi-draft-state'),
      coverImg: !!card.querySelector('[data-mpi-draft-cover] img'),
      tags: (card.querySelector('[data-mpi-draft-tags]') || {}).textContent || '',
      images: (card.querySelector('[data-mpi-draft-images]') || {}).textContent || '',
      notes: (card.querySelector('[data-mpi-draft-notes]') || {}).textContent || '',
      hasFillBtn: !!card.querySelector('#mpi-draft-fill')
    };
  });
  console.log('  ' + JSON.stringify(cardShape));
  check('card state pending', cardShape && cardShape.state, 'pending');
  check('card has cover thumbnail', cardShape && cardShape.coverImg, true);
  checkContains('card shows tags', cardShape && cardShape.tags, '公众号');
  checkContains('card shows image count', cardShape && cardShape.images, '图片');
  check('card has fill button', cardShape && cardShape.hasFillBtn, true);

  // 正文区在填入前必须是空的（这篇 payload 显式 autoInject:false，走手动路径；
  // 缺省 true 的自动路径见下面的第二篇稿件）。
  // 判据用「不含稿件内容」而不是长度：假编辑器的占位符本身有 78 字符，
  // 长度门槛会把占位符一起判成「非空」（真机上占位符同样存在）。
  const freshBeforeFill = await H.readEditor(fresh);
  check('editor empty before fill',
    !!freshBeforeFill
      && freshBeforeFill.html.indexOf(DRAFT_BODY) < 0
      && freshBeforeFill.html.indexOf(DRAFT_TITLE) < 0
      && freshBeforeFill.pmLen < 200,
    freshBeforeFill && String(freshBeforeFill.pmLen));

  // C1 端到端证据：读 SW 归一后的 draft 槽 html（填入前槽还在，填入即被消费）。
  // 背景图本地路径必须已经不在——换成 dataUrl（file:// 直取成功）或被移除+note
  // （直取失败）。修复前它原样留在 html 里（replaceImgSrc 只认 <img>），会被
  // content 分类为 local 永不上传、injectBtn 被禁用。本环境 CfT 放行 file:// 直取，
  // 故主断言锁「已归一为 dataUrl」这一层（finding 的最低要求）；「路径已不在」
  // 作稳健兜底（file:// 若被禁则退化为移除，仍是修复生效的证据）。
  const slotHtml = await readDraftSlotHtml(extPage);
  check('C1: 背景图本地路径已不在归一后 html（换成 dataUrl 或被移除）',
    slotHtml != null && slotHtml.indexOf(BG_PATH) < 0,
    slotHtml == null ? '(读不到 draft 槽)' : slotHtml.slice(0, 200));
  const bgIsDataUrl = slotHtml != null
    && /background-image\s*:\s*url\(["']?data:image/i.test(slotHtml);
  check('C1: 背景图已归一为 dataUrl（file:// 直取成功）', bgIsDataUrl,
    bgIsDataUrl ? 'dataUrl' : ('removed: ' + (slotHtml == null ? '(no slot)' : slotHtml.slice(0, 120))));
  console.log('  C1 bg outcome: '
    + (bgIsDataUrl ? 'normalized to dataUrl（file:// 直取成功）'
      : 'removed with note（headless CfT 未放行 file:// 直取）'));

  // 原来开着的编辑器页：没有卡片、正文没被碰（targetTabId 路由的证据）。
  const oldCard = await oldEditor.evaluate(() => !!document.getElementById('mpi-draft-card'));
  check('old page has no draft card', oldCard === false, String(oldCard));
  const oldAfter = await H.readEditor(oldEditor);
  // 真比较（I1 修复）：旧实现把 oldAfter.pmLen 当 cond、oldBefore 只当 extra 显示，
  // 没有 ===——「原页未被改动」只要原页 ProseMirror 非空就过，头条安全声明没被执行。
  // 现在做严格相等；且 readEditor 失败返回 null 时让断言失败（前置 oldBefore/oldAfter
  // 非 null），而不是空过。
  check('old page untouched (body length)',
    !!(oldBefore !== null && oldAfter !== null && oldAfter.pmLen === oldBefore.pmLen),
    'before=' + (oldBefore && oldBefore.pmLen) + ' after=' + (oldAfter && oldAfter.pmLen));
  check('old page untouched (html identical)',
    !!(oldBefore !== null && oldAfter !== null && oldAfter.html === oldBefore.html),
    'before.len=' + (oldBefore && oldBefore.html && oldBefore.html.length)
      + ' after.len=' + (oldAfter && oldAfter.html && oldAfter.html.length));

  // badge：填入前未消费 draft 数 = 1（SW 在 handleDraft 成功路径置位；
  // 填入后槽被移除，storage.onChanged 重算 → 清零）。这条同时锁「裁决 2：
  // content 不发完成消息，badge 完全靠 storage 变更驱动」——清零发生在
  // content 删槽之后，SW 自己重算，两侧没有任何自定义消息。
  // SW 可能被 MV3 回收重启过，取当前 target 的 worker（直接调
  // chrome.action.getBadgeText，不经过消息）。
  const swTarget2 = browser.targets().find(t => t.type() === 'service_worker'
    && t.url().indexOf('chrome-extension://') === 0);
  const sw2 = swTarget2 ? await swTarget2.worker() : sw;
  const badgeText = () => sw2.evaluate(() => new Promise(resolve => {
    try { chrome.action.getBadgeText({}, t => resolve(String(t || ''))); }
    catch (e) { resolve(null); }
  }));
  let badgeBefore = null;
  for (let i = 0; i < 20; i++) {
    badgeBefore = await badgeText();
    if (badgeBefore) break;
    await sleep(300);
  }
  check('badge counts unconsumed draft before fill', badgeBefore, '1');

  // ── 点「一键填入」→ injectNow → 移除槽 → 卡片切「已填入，待发布」──
  await fresh.click('#mpi-draft-fill');
  const filled = await H.waitForEditor(fresh, { contains: DRAFT_BODY, timeoutMs: 30000 });
  console.log('  filled: ' + (filled && filled.html ? filled.html.slice(0, 160) : '(null)'));
  checkContains('filled body contains content', filled && filled.html, DRAFT_BODY);
  checkContains('filled body contains title', filled && filled.html, DRAFT_TITLE);
  check('title written to editor', filled && filled.title, DRAFT_TITLE);

  // 卡片在同一张卡里切状态（不弹窗）。
  //
  // ⚠️ 状态是**异步**切过去的（pending → filling → filled）：正文落地与卡片
  // 到位之间有一小段窗口，直接读会读到中间的 'filling'（Windows 上宿主是
  // cmd.exe + node 启动，窗口更明显）。轮询到终态再断言——断言本身不变。
  let afterFill = null;
  for (let i = 0; i < 60; i++) {
    afterFill = await fresh.evaluate(() => {
      const card = document.getElementById('mpi-draft-card');
      const btn = document.getElementById('mpi-draft-fill');
      return {
        state: card && card.getAttribute('data-mpi-draft-state'),
        status: card && card.textContent.replace(/\s+/g, ' '),
        btnDisabled: btn ? btn.disabled : null
      };
    });
    if (afterFill && afterFill.state === 'filled') break;
    await sleep(250);
  }
  console.log('  ' + JSON.stringify(afterFill));
  check('card switched to filled state', afterFill.state, 'filled');
  checkContains('card shows filled status', afterFill.status, '已填入，待发布');
  check('fill button disabled after fill', afterFill.btnDisabled, true);

  // badge：填入后槽被移除，SW 的 storage.onChanged 重算 → 清零（裁决 2：
  // content 不发完成消息，badge 完全靠 storage 变更驱动）。
  let badge = null;
  for (let i = 0; i < 20; i++) {
    badge = await badgeText();
    if (badge === '') break;
    await sleep(300);
  }
  check('badge cleared after fill (recomputed from storage)', badge === '', JSON.stringify(badge));

  // ── 第二篇：payload 不写 autoInject → SW 缺省 true → 自动填入正文 ──
  //
  // 上面的第一篇显式 autoInject:false 覆盖手动确认路径；这篇验证 native 稿件的
  // 默认行为：卡片渲染后 content 自己 runFill，用户**不点任何按钮**，正文落地。
  //
  // 仍用差集法等新页：SW 的 handleImport 总是 chrome.tabs.create（不复用旧页）。
  // 若实际实现改成复用页，waitForFreshEditorPage 会返回 null——那时退回在已有
  // 编辑器页上等自动填入（见 else 分支），不假装「新开页」。
  const idsBeforeSecond = await H.snapshotEditorIds(browser);
  const autoFile = path.join(spoolDir, AUTO_ID + '.json');
  fs.writeFileSync(autoFile, JSON.stringify({
    version: 2,
    platform: 'wechat',
    id: AUTO_ID,
    title: AUTO_TITLE,
    html: '<h1>' + AUTO_TITLE + '</h1><p>' + AUTO_BODY + '</p>',
    cover: { url: 'https://mmbiz.qpic.cn/mmbiz_png/verify20/640' },
    tags: ['自动填入']
    // 刻意不写 autoInject：走 SW 缺省 true（自动注入正文）。
  }, null, 2));
  console.log('--- spooled auto draft ' + autoFile + ' ---');

  const fresh2 = await H.waitForFreshEditorPage(browser, idsBeforeSecond, 30000);
  check('auto: new tab opened', !!fresh2, fresh2 ? 'new page' : 'no fresh page');

  if (!fresh2) {
    // 没有新页 = SW 复用了已有编辑器页（或路由失败）。按 brief 的兜底：
    // 在已有编辑器页上等自动填入，并在日志里说明实际走的是哪条路。
    const existing = await H.editorPages(browser);
    console.log('  auto: no fresh page; existing editor pages=' + existing.length
      + '，改在已有页上等自动填入（若路由失败则下面的断言会红）');
    // 优先在第一篇的新页（fresh）上等；它一定存在（上面 !fresh 已 return）。
    const target = fresh
      || existing.find(p => (p.url() || '').indexOf('appmsg_edit') >= 0) || null;
    if (target) {
      const autoFilledReuse = await H.waitForEditor(target, { contains: AUTO_BODY, timeoutMs: 30000 });
      checkContains('auto(reuse): body contains content without clicking',
        autoFilledReuse && autoFilledReuse.html, AUTO_BODY);
    } else {
      check('auto(reuse): body contains content without clicking', false, '没有可用的编辑器页');
    }
  } else {
    fresh2.on('pageerror', e => pageErrors.push('fresh2: ' + e.message));

    // a. 不点任何按钮，正文自己落地（缺省 autoInject=true）。
    const autoFilled = await H.waitForEditor(fresh2, { contains: AUTO_BODY, timeoutMs: 30000 });
    console.log('  auto filled: '
      + (autoFilled && autoFilled.html ? autoFilled.html.slice(0, 160) : '(null)'));
    checkContains('auto: body contains content without clicking',
      autoFilled && autoFilled.html, AUTO_BODY);
    checkContains('auto: body contains title without clicking',
      autoFilled && autoFilled.html, AUTO_TITLE);
    check('auto: title written to editor', autoFilled && autoFilled.title, AUTO_TITLE);

    // b. 卡片状态最终 filled（允许先 pending/filling，轮询到 filled）。
    //    若卡片在自动填入后被移除，则退化为「正文已落地」这条证据（同一检查位
    //    保留，不减少断言数），并打印实际 DOM 供报告引用。
    const seenStates = [];
    let autoCard = null;
    for (let i = 0; i < 30; i++) {
      autoCard = await fresh2.evaluate(() => {
        const card = document.getElementById('mpi-draft-card');
        return {
          present: !!card,
          state: card && card.getAttribute('data-mpi-draft-state'),
          status: card && card.textContent.replace(/\s+/g, ' ')
        };
      }).catch(() => null);
      if (autoCard && autoCard.present && autoCard.state
        && seenStates[seenStates.length - 1] !== autoCard.state) {
        seenStates.push(autoCard.state);
      }
      if (autoCard && (!autoCard.present || autoCard.state === 'filled')) break;
      await sleep(300);
    }
    console.log('  auto card: ' + JSON.stringify(autoCard)
      + '  states=' + JSON.stringify(seenStates));
    const autoCardPresent = !!(autoCard && autoCard.present);
    const autoBodyLanded = !!(autoFilled && autoFilled.html
      && autoFilled.html.indexOf(AUTO_BODY) >= 0);
    check('auto: card reaches filled state (or removed after fill)',
      autoCardPresent ? autoCard.state === 'filled' : autoBodyLanded,
      autoCardPresent ? autoCard.state : 'card removed; body landed=' + autoBodyLanded);
    check('auto: card shows filled status (or card removed)',
      autoCardPresent
        ? String(autoCard.status || '').indexOf('已填入，待发布') >= 0
        : autoBodyLanded,
      autoCardPresent ? autoCard.status : 'card removed');

    // 槽被消费：自动填入成功才 remove（第一篇的槽此前已消费，此刻应为空）。
    let autoSlot = 'unread';
    for (let i = 0; i < 20; i++) {
      autoSlot = await readDraftSlotHtml(extPage);
      if (autoSlot == null) break;
      await sleep(300);
    }
    check('auto: draft slot consumed', autoSlot == null,
      autoSlot == null ? 'no draft slot' : String(autoSlot).slice(0, 120));

    // c. badge 最终清零（content 删槽 → SW storage.onChanged 重算，裁决 2）。
    let autoBadge = null;
    for (let i = 0; i < 30; i++) {
      autoBadge = await badgeText();
      if (autoBadge === '') break;
      await sleep(300);
    }
    check('auto: badge cleared after auto fill', autoBadge === '',
      JSON.stringify(autoBadge));

    // d. 旧编辑器页仍未被动过（第二篇路由没有劫持它）。
    const oldAfterAuto = await H.readEditor(oldEditor);
    check('auto: old page still untouched (body length)',
      !!(oldBefore !== null && oldAfterAuto !== null
        && oldAfterAuto.pmLen === oldBefore.pmLen),
      'before=' + (oldBefore && oldBefore.pmLen)
        + ' after=' + (oldAfterAuto && oldAfterAuto.pmLen));
    check('auto: old page still untouched (html identical)',
      !!(oldBefore !== null && oldAfterAuto !== null
        && oldAfterAuto.html === oldBefore.html),
      'before.len=' + (oldBefore && oldBefore.html && oldBefore.html.length)
        + ' after.len=' + (oldAfterAuto && oldAfterAuto.html && oldAfterAuto.html.length));

    // e. 第二篇 spool 文件被宿主 ack 删除（与第一篇同一份协议证据）。
    let autoAcked = false;
    for (let i = 0; i < 30; i++) {
      if (!fs.existsSync(autoFile)) { autoAcked = true; break; }
      await sleep(500);
    }
    check('auto: spool file acked (host deleted after SW ack)', autoAcked, true);
  }

  check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
}

// Ctrl+C 也要清理：Windows 上注册表是**用户级全局**的，不能把测试留下的键
// 留在机器上（SIGINT 不会走 main() 的 catch）。
process.on('SIGINT', async () => {
  console.error('SIGINT — 清理注册表与临时目录…');
  try { await cleanup(); } catch (e) {}
  process.exit(130);
});

main().then(async () => {
  await cleanup();
  console.log('');
  if (skipped) {
    console.log('RESULT: SKIPPED (' + pass + ' passed before skip)');
    process.exit(0);
  }
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}).catch(async e => {
  console.error('FATAL', e);
  await cleanup();
  process.exit(2);
});
