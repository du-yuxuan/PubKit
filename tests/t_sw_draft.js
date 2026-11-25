// Service worker 原生端口管理与 draft 路由的回归。
//
// 为什么有这些测试：native messaging 是 Agent 稿件进插件的唯一通道，SW 侧这条
// 链有三处「不崩比功能更重要」的契约，崩了用户毫无感知（扩展整体失灵）：
//   ① 宿主没注册 / connectNative 不可用时 SW 不能崩、不能有未捕获异常
//      （Review Focus 1）——浏览器重启、宿主卸载都会走到这条；
//   ② ack 语义：**只有路由成功才 ack**。失败（no_token 等）不回 ack，spool
//      文件留在盘上，宿主进程重启后补发（至少一次语义）；
//   ③ 两篇稿件并发不能互相覆盖（storage 分槽 + targetTabId）。
// 另外图片归一有两条「不静默」红线：file:// 取失败要带提示地移除，相对路径
// 要警告且保留（Review Focus 3/5）。
//
// 两个求值上下文（沿用 t_sw_import.js 的理由：SW 顶层就注册
// chrome.runtime.onMessage，node 里整体加载会因 chrome 未定义而崩）：
//   · mkDraft：括号配对抽取目标函数，连同 fill-rules.js 源一起 eval 进 jsdom
//     （SW 用 importScripts 加载规则引擎，这里读文件 + eval 等效），fetchImage
//     以 IIFE 参数注入可编程桩——不真发网络请求，失败分支也能稳定复现；
//   · mkWhole：整份 SW eval（含顶层启动代码），importScripts 用垫片把
//     fill-rules eval 进同一窗口（与真机 importScripts 同作用域等效），
//     用来测启动不崩、消息分支（hostStatus/importDraftFile）、alarms 保活。
const fs = require('fs');
const { JSDOM } = require('jsdom');
const H = require('./harness.js');

const SRC = fs.readFileSync(__dirname + '/../plugin/background/service-worker.js', 'utf8');
const RULES_SRC = fs.readFileSync(__dirname + '/../plugin/background/fill-rules.js', 'utf8');
// 平台适配层（platform-adapters.js）：handleDraft 的平台分支查它，SW 用 importScripts
// 加载，这里与 fill-rules 同一方式 eval 进同一作用域。
const ADAPTERS_SRC = fs.readFileSync(__dirname + '/../plugin/background/platform-adapters.js', 'utf8');
const MANIFEST = JSON.parse(fs.readFileSync(__dirname + '/../plugin/manifest.json', 'utf8'));

// 抽出函数源码，供 eval。截取用括号配对（不能用「找下一个注释」的标记法——
// 那会切在收尾 '}' 之前得到半截函数）。handleDraft 等是 async 的，必须把
// `async ` 前缀一起抽走，否则 await 落到非异步函数里直接 SyntaxError。
function extractFn(name) {
  let s = SRC.indexOf('async function ' + name + '(');
  if (s < 0) s = SRC.indexOf('function ' + name + '(');
  if (s < 0) throw new Error('not found: ' + name);
  const open = SRC.indexOf('{', s);
  if (open < 0) throw new Error('no brace: ' + name);
  let depth = 0, quote = '', i = open;
  for (; i < SRC.length; i++) {
    const ch = SRC[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === SQ) { quote = ch; continue; }
    if (ch === '/' && SRC[i + 1] === '/') { while (i < SRC.length && SRC[i] !== '\n') i++; continue; }
    if (ch === '/' && SRC[i + 1] === '*') { const e2 = SRC.indexOf('*/', i + 2); i = e2 === -1 ? SRC.length : e2 + 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) break; }
  }
  if (depth !== 0) throw new Error('unbalanced: ' + name);
  return SRC.slice(s, i + 1);
}
const SQ = String.fromCharCode(39);

// 模块级常量：新函数引用它们，漏一个会在调用时抛 ReferenceError（输出一堆栈
// 而不是可读的失败清单），所以这里显式抽出、缺失即抛。
function pullConst(re, what) {
  const m = re.exec(SRC);
  if (!m) throw new Error(what + ' not found in service-worker.js');
  return m[1];
}
const SW_BUILD = pullConst(/const SW_BUILD = '([^']*)';/, 'SW_BUILD');
const HOST_NAME = pullConst(/const HOST_NAME = '([^']*)';/, 'HOST_NAME');
const PENDING_SLOT_PREFIX = pullConst(/const PENDING_SLOT_PREFIX = '([^']*)';/, 'PENDING_SLOT_PREFIX');
const FAILED_KEY = pullConst(/const FAILED_KEY = '([^']*)';/, 'FAILED_KEY');
const HOST_KEEPALIVE_ALARM = pullConst(/const HOST_KEEPALIVE_ALARM = '([^']*)';/, 'HOST_KEEPALIVE_ALARM');
const EDITOR_URL_BASE_SRC = pullConst(/(const EDITOR_URL_BASE = '[^']*';)/, 'EDITOR_URL_BASE');
const SEEN_KEY = pullConst(/const SEEN_KEY = '([^']*)';/, 'SEEN_KEY');
const TOKEN_CACHE_KEY = pullConst(/const TOKEN_CACHE_KEY = '([^']*)';/, 'TOKEN_CACHE_KEY');

// 数值常量不是字符串字面量，pullConst 取不到值——整句抽走。
function pullConstLine(re, what) {
  const m = re.exec(SRC);
  if (!m) throw new Error(what + ' not found in service-worker.js');
  return m[0];
}
const SEEN_MAX_SRC = pullConstLine(/const SEEN_MAX = [^;]*;/, 'SEEN_MAX');
const SEEN_TTL_MS_SRC = pullConstLine(/const SEEN_TTL_MS = [^;]*;/, 'SEEN_TTL_MS');
const ROUTED_TTL_MS_SRC = pullConstLine(/const ROUTED_TTL_MS = [^;]*;/, 'ROUTED_TTL_MS');
const SLOT_TTL_MS_SRC = pullConstLine(/const SLOT_TTL_MS = [^;]*;/, 'SLOT_TTL_MS');

// 端口管理的模块级状态（let）：ensureHostPort 等读写它们，漏了会在调用时抛
// ReferenceError。逐行整句抽走（这些行没有分号内的分号）。
function pullLet(name) {
  const m = new RegExp('let ' + name + ' = [^;]*;').exec(SRC);
  if (!m) throw new Error('let ' + name + ' not found in service-worker.js');
  return m[0];
}
const HOST_STATE_SRC = ['hostPort', 'hostConnected', 'hostBackoffMs', 'hostReconnectTimer']
  .map(pullLet).join('\n');

const SW_FN_NAMES = [
  'ensureHostPort', 'onHostDisconnect', 'scheduleHostReconnect', 'sendHostMessage',
  // 连上宿主后自报扩展 ID（ensureHostPort 调它）。漏抽会在连接成功时抛
  // ReferenceError，被 ensureHostPort 的 catch 吞成「连不上 + 无限退避」。
  'announceHostIdentity',
  'onHostMessage', 'handleDraft', 'normalizeDraftImages', 'srcValueOfTag',
  'replaceImgSrc', 'removeImgWithSrc', 'collectBgSrcs', 'bgUrlValue',
  'updateBadge', 'setBadgeText',
  'extractToken', 'buildEditorUrl', 'pendingKeyFor', 'handleImport',
  // 稿件台账（去重）：handleDraft 靠 seenOf 判「这篇是不是已经送过了」。
  // 漏抽任何一个 → handleDraft 一进来就 ReferenceError（seenOf is not defined），
  // 整份文件崩在一堆栈上，看不出是「缺哪个」。
  'seenAll', 'noteSeen', 'seenOf',
  // 产物槽的存活期清理：handleImport 写槽前要清过期/已死的槽。
  'isPendingSlotKey', 'tabAlive', 'pruneStaleSlots', 'closeTabQuietly',
  // token 缓存：buildEditorUrl 取到 token 就缓存起来，取不到回退缓存。
  'rememberToken', 'cachedToken'
];
const SW_EXTRACTED_SRC = [
  EDITOR_URL_BASE_SRC,
  "const PENDING_SLOT_PREFIX = '" + PENDING_SLOT_PREFIX + "';",
  "const HOST_NAME = '" + HOST_NAME + "';",
  "const SW_BUILD = '" + SW_BUILD + "';",
  "const FAILED_KEY = '" + FAILED_KEY + "';",
  "const HOST_BACKOFF_START_MS = 1000;",
  "const HOST_BACKOFF_MAX_MS = 30000;",
  "const HOST_KEEPALIVE_ALARM = '" + HOST_KEEPALIVE_ALARM + "';",
  "const SEEN_KEY = '" + SEEN_KEY + "';",
  SEEN_MAX_SRC,
  SEEN_TTL_MS_SRC,
  ROUTED_TTL_MS_SRC,
  SLOT_TTL_MS_SRC,
  "const TOKEN_CACHE_KEY = '" + TOKEN_CACHE_KEY + "';",
  HOST_STATE_SRC
].concat(SW_FN_NAMES.map(extractFn)).join('\n');

// fill-rules.js 全是顶层函数声明（无模块级语句），整份 eval 进同一作用域即可，
// 与 t_fillrules.js 的「自动收集全部顶层函数」同一思路。
const RULES_FN_NAMES = [];
{
  const re = /^function (\w+)\(/gm;
  let m;
  while ((m = re.exec(RULES_SRC)) !== null) RULES_FN_NAMES.push(m[1]);
}
for (const n of ['resolveFillPlan', 'collectImgSrcs', 'isRemoteSrc', 'isRelativePath']) {
  H.check('rules exports: ' + n, RULES_FN_NAMES.indexOf(n) >= 0, true);
}

// 假端口：记录 postMessage，onMessage/onDisconnect 可编程触发。
// fireMessage 返回监听器的返回值——onHostMessage 是 async 的，测试要 await 它。
function mkPort(cap) {
  const port = {
    name: HOST_NAME,
    postMessage: (msg) => { cap.portSent.push(msg); },
    onMessage: { addListener: (fn) => cap.portListeners.onMessage.push(fn) },
    onDisconnect: { addListener: (fn) => cap.portListeners.onDisconnect.push(fn) },
    fireMessage: (msg) => {
      let last;
      cap.portListeners.onMessage.forEach((f) => { last = f(msg); });
      return last;
    },
    fireDisconnect: () => cap.portListeners.onDisconnect.forEach((f) => f())
  };
  cap.ports.push(port);
  return port;
}

// 共用的 chrome stub 骨架。opts：
//   connect        'throw'（同步抛错）/ 'lasterror'（返回假 port + lastError）/
//                  'ok'（返回假 port）；cap.connectMode 可运行时改写（测重连翻身）
//   tabs           预设 tabs.query 返回；queryThrow 让 query 抛错
//   fetchResults   {url: result} 逐 URL 预设 fetchImage 结果；fetchFail=true 时
//                  其余 URL 一律失败
//   store          预设 storage 内容（badge 计数用）
function mkChrome(w, cap, opts) {
  cap.connectMode = opts.connect || 'ok';
  let nextTabId = opts.firstTabId == null ? 1 : opts.firstTabId;
  w.chrome = {
    runtime: {
      // 真实扩展里 chrome.runtime.id 一定有；测试桩默认不带（undefined），
      // 需要验证「连上宿主后自报 ID」的用例用 opts.extensionId 打开。
      id: opts.extensionId || undefined,
      connectNative: function (name) {
        cap.connectCalls.push(name);
        if (cap.connectMode === 'throw') throw new Error('stubbed connectNative failure');
        if (cap.connectMode === 'lasterror') {
          w.chrome.runtime.lastError = { message: 'Specified native messaging host not found' };
          return mkPort(cap);
        }
        w.chrome.runtime.lastError = null;
        return mkPort(cap);
      },
      lastError: null
    },
    tabs: {
      query: (q) => {
        cap.queried.push(q);
        cap.calls.push('query');
        if (opts.queryThrow) return Promise.reject(new Error('query boom'));
        return Promise.resolve(opts.tabs || []);
      },
      create: (o) => {
        cap.created.push(o);
        cap.calls.push('create');
        return Promise.resolve({ id: nextTabId++ });
      }
    },
    storage: {
      local: {
        set: (obj) => {
          // 忠实记录**每一次**写入（产物槽 + 去重台账 mp_injector_seen +
          // token 缓存 mp_injector_token 都是 storage 写入）。
          // 断言里数「几个槽」时一律按 mp_injector_pending 前缀过滤
          // （文件里本来就有这个写法），别拿总键数当槽数。
          cap.stored.push(obj);
          cap.calls.push('set');
          Object.keys(obj).forEach((k) => { cap.setArgs[k] = obj[k]; cap.store[k] = obj[k]; });
          return Promise.resolve();
        },
        get: (k) => {
          if (k === null || k === undefined) return Promise.resolve(Object.assign({}, cap.store));
          const o = {};
          if (k in cap.store) o[k] = cap.store[k];
          return Promise.resolve(o);
        },
        remove: (k) => { cap.removed.push(k); delete cap.store[k]; return Promise.resolve(); }
      },
      onChanged: { addListener: (fn) => cap.storageListeners.push(fn) }
    },
    action: { setBadgeText: (o) => { cap.badges.push(o && o.text); return Promise.resolve(); } },
    alarms: {
      create: (name, info) => { cap.alarms.push({ name: name, info: info }); },
      onAlarm: { addListener: (fn) => cap.alarmListeners.push(fn) }
    }
  };
}

function mkCap(opts) {
  return {
    connectCalls: [], portSent: [], ports: [], portListeners: { onMessage: [], onDisconnect: [] },
    queried: [], created: [], stored: [], setArgs: {}, calls: [], removed: [],
    badges: [], timers: [], alarms: [], alarmListeners: [], storageListeners: [],
    fetchUrls: [],
    store: Object.assign({}, opts.store || {})
  };
}

// 上下文一：抽取函数 + fill-rules eval，fetchImage 走 IIFE 参数桩。
function mkDraft(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'outside-only', url: 'https://mp.weixin.qq.com/'
  });
  const w = dom.window;
  const cap = mkCap(opts);
  w.__cap = cap;
  // 退避重连的 setTimeout 捕获成可编程 timer：断言退避序列（1s→2s→4s→…→30s
  // 封顶）并手动触发重连，不能真等 30 秒。
  w.setTimeout = function (fn, ms) { cap.timers.push({ fn: fn, ms: ms }); return cap.timers.length; };
  w.clearTimeout = function () {};
  mkChrome(w, cap, opts);

  const fetchImage = function (url) {
    cap.fetchUrls.push(url);
    if (opts.fetchResults && Object.prototype.hasOwnProperty.call(opts.fetchResults, url)) {
      return Promise.resolve(opts.fetchResults[url]);
    }
    if (opts.fetchFail) return Promise.resolve({ success: false, error: 'stubbed fetch failure' });
    return Promise.resolve({ success: true, dataUrl: 'data:image/png;base64,AAAA', mimeType: 'image/png', size: 4 });
  };

  const h = w.eval([
    '(function (fetchImage) {',
    RULES_SRC,
    // 平台适配层：与 fill-rules、SW 抽出来的函数在同一 IIFE 作用域里。
    // handleDraft 的平台分支（routeForPlatform / composeText / slotForDraft）全靠它。
    ADAPTERS_SRC,
    SW_EXTRACTED_SRC,
    'return {',
    '  handleImport: handleImport, handleDraft: handleDraft, normalizeDraftImages: normalizeDraftImages,',
    '  ensureHostPort: ensureHostPort, onHostMessage: onHostMessage, onHostDisconnect: onHostDisconnect,',
    '  updateBadge: updateBadge, setBadgeText: setBadgeText, replaceImgSrc: replaceImgSrc,',
    '  removeImgWithSrc: removeImgWithSrc, srcValueOfTag: srcValueOfTag, sendHostMessage: sendHostMessage,',
    '  collectBgSrcs: collectBgSrcs, bgUrlValue: bgUrlValue,',
    '  scheduleHostReconnect: scheduleHostReconnect,',
    '  extractToken: extractToken, buildEditorUrl: buildEditorUrl, pendingKeyFor: pendingKeyFor',
    '};',
    '})'
  ].join('\n'))(fetchImage);
  return { w: w, h: h, cap: cap };
}

// 上下文二：整份 SW eval（含顶层启动代码）。importScripts 垫片把 fill-rules
// eval 进同一窗口；fetch 走桩（fetchImage 的真实路径也被覆盖到）。
function mkWhole(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'outside-only', url: 'https://mp.weixin.qq.com/'
  });
  const w = dom.window;
  const cap = mkCap(opts);
  cap.messageListeners = [];
  cap.importScripts = [];
  cap.fetched = [];
  w.__cap = cap;
  w.setTimeout = function (fn, ms) { cap.timers.push({ fn: fn, ms: ms }); return cap.timers.length; };
  w.clearTimeout = function () {};
  w.importScripts = function (p) {
    cap.importScripts.push(p);
    // skipRules：模拟 importScripts 失败（坏包 / 文件缺失）——规则引擎不在场，
    // 用来验消息链路不挂断、异常不变未捕获 rejection。
    if (opts.skipRules) return;
    const s = String(p);
    if (s.indexOf('fill-rules') >= 0) w.eval(RULES_SRC);
    if (s.indexOf('platform-adapters') >= 0) w.eval(ADAPTERS_SRC);
  };
  w.fetch = function (url) {
    cap.fetched.push(url);
    if (opts.fetchFail) return Promise.reject(new Error('stubbed fetch failure'));
    return Promise.resolve({
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => {
        const buf = new ArrayBuffer(4);
        new Uint8Array(buf).set([137, 80, 78, 71]);
        return buf;
      }
    });
  };
  mkChrome(w, cap, opts);
  w.chrome.runtime.onMessage = { addListener: (fn) => cap.messageListeners.push(fn) };

  w.eval(SRC);
  return { w: w, cap: cap, listeners: cap.messageListeners };
}

// 冲刷微任务/宏任务：updateBadge 等异步链断言前调用。
const flush = () => new Promise((r) => setTimeout(r, 0));

// 新开标签页的 URL（cap.created[i].url）。
function createdUrl(cap, i) {
  return ((cap.created[i] || {}).url) || '';
}

const EDITOR_TAB = { id: 7, url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&token=111222' };

(async () => {
  // ── 1. xhs → 真实路由：开小红书发布页、写槽、报 queued ──
  //
  // 2026-11 多平台改造前这里是「非 wechat 一律 unsupported_platform」。现在平台
  // 判定走 platform-adapters.js：xhs/x 有真实路由（URL 由适配层给，不要求 token
  // ——登录态由内容脚本检测），未知平台才 unsupported_platform（见后面的用例）。
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({
      version: 2, platform: 'xhs', id: 'x1',
      title: '小红书标题', html: '<h1>小红书标题</h1><p>#甲 正文</p>'
    });
    H.check('xhs: ok', r.ok, true);
    H.check('xhs: reason queued', r.reason, 'queued');
    H.check('xhs: 不再返回 unsupported_platform',
      r.reason === 'unsupported_platform', false);
    H.check('xhs: 开的是小红书发布页', cap.created.length, 1);
    H.check('xhs: URL', createdUrl(cap, 0),
      'https://creator.xiaohongshu.com/publish/publish?target=image');
    // 槽：platform + 按平台组装的标题/正文 + plan（预览卡靠它渲染）
    const slot = cap.setArgs['mp_injector_pending:1'] || {};
    H.check('xhs: 建了一个 draft 槽',
      Object.keys(cap.setArgs).filter(k => k.indexOf('mp_injector_pending') === 0).length, 1);
    H.check('xhs: 槽里带 platform', slot.platform, 'xhs');
    H.check('xhs: 标题进槽', slot.title, '小红书标题');
    H.check('xhs: 正文是剥好的纯文本', slot.html, '小红书标题\n#甲 正文');
    H.check('xhs: draft 标志', slot.draft, true);
    H.check('xhs: autoInject=true（native 稿件默认自动填入）', slot.autoInject, true);
    H.check('xhs: draftId 带稿件 id', slot.draftId, 'x1');
    H.check('xhs: plan 透传', !!(slot.plan && slot.plan.tags), true);
    H.check('xhs: 不取图（图片上传是 G4 内容脚本的事）', cap.fetchUrls.length, 0);
    // 去重台账记 routed（同一篇重投不再开页）
    H.check('xhs: 台账记 routed',
      (cap.setArgs['mp_injector_seen'] || {}).x1 && cap.setArgs['mp_injector_seen'].x1.state, 'routed');
  }
  {
    // x：没有独立标题字段 → 标题为空、正文是纯文本；开的是**带正文的 Web Intent 页**
    // （2026-11-15 真机返工：程序化写入 DraftJS 不可靠，改由 X 自己的代码预填，
    // 见 docs/X_DOM_ANALYSIS.md §四「2026-11-15 更正」）
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({
      version: 2, platform: 'x', id: 'x2', title: '钩子', html: '<p>正文</p>'
    });
    H.check('x: ok', r.ok, true);
    H.check('x: 开的是 X 的 Web Intent 页（正文由 X 自己预填）',
      createdUrl(cap, 0), 'https://x.com/intent/post?text=' + encodeURIComponent('钩子\n\n正文'));
    const slot = cap.setArgs['mp_injector_pending:1'] || {};
    H.check('x: 槽里带 platform', slot.platform, 'x');
    H.check('x: 平台无标题字段 → 标题为空', slot.title, '');
    H.check('x: 显式标题折进正文首行', slot.html, '钩子\n\n正文');
  }
  {
    // 未知平台：仍明确拒绝（reason 不变）——不开页、不建槽，但走统一失败分支
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({ version: 2, platform: 'douyin', id: 'x3', html: '<p>正文</p>' });
    H.check('unknown: not ok', r.ok, false);
    H.check('unknown: reason 仍是 unsupported_platform', r.reason, 'unsupported_platform');
    H.checkContains('unknown: detail 带上传的值', r.detail, 'douyin');
    H.checkContains('unknown: detail 列出已接入平台', r.detail, 'wechat / xhs / x');
    H.check('unknown: 不开标签页', cap.created.length, 0);
    H.check('unknown: 不建 draft 槽',
      Object.keys(cap.setArgs).filter(k => k.indexOf('mp_injector_pending') === 0).length, 0);
    H.checkTrue('unknown: 写失败记录', !!cap.setArgs['mp_injector_failed']);
    H.check('unknown: 失败记录 reason', (cap.setArgs['mp_injector_failed'] || {}).reason,
      'unsupported_platform');
    H.check('unknown: 失败记录带 id', (cap.setArgs['mp_injector_failed'] || {}).id, 'x3');
    H.check('unknown: badge !', cap.badges[cap.badges.length - 1], '!');
  }
  {
    // 空稿件在平台判定之后、各平台链路之前：空 xhs 稿报的仍是 empty（旧顺序）
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({ version: 2, platform: 'xhs', id: 'x4', html: '' });
    H.check('xhs empty: reason', r.reason, 'empty');
    H.check('xhs empty: 不开页', cap.created.length, 0);
  }
  {
    // 去重：同一篇 xhs 稿重投不再开页（与微信同一套台账语义）
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    await h.handleDraft({ version: 2, platform: 'xhs', id: 'x5', html: '<p>正文</p>' });
    const r2 = await h.handleDraft({ version: 2, platform: 'xhs', id: 'x5', html: '<p>正文</p>' });
    H.check('xhs dup: ok', r2.ok, true);
    H.check('xhs dup: reason duplicate', r2.reason, 'duplicate');
    H.check('xhs dup: 没有多开页', cap.created.length, 1);
    H.checkContains('xhs dup: detail 提到小红书', r2.detail, '小红书');
  }

  // ── 2. 空 html → empty ──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({ version: 2, platform: 'wechat', html: '' });
    H.check('empty html', r.reason, 'empty');
    H.checkContains('empty detail', r.detail, '正文');
    H.check('empty: 不开标签页', cap.created.length, 0);
    // 空稿件也是失败：进失败记录 + badge '!'（不回 ack，spool 留给宿主重发）
    H.check('empty: 记失败', cap.setArgs['mp_injector_failed'].reason, 'empty');
    H.check('empty: badge !', cap.badges[cap.badges.length - 1], '!');
  }

  // ── 3. 本地绝对路径图片 → file:// 归一 + src 替换（裁决 4）──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd1',
      html: '<h1>大标题</h1><p>正文</p><img src="/abs/cover.png">'
    });
    H.check('local: queued', r.reason, 'queued');
    H.checkContains('file url fetched', cap.fetchUrls[0], 'file:///abs/cover.png');
    const slot = cap.setArgs['mp_injector_pending:1'];
    H.checkContains('src replaced with dataUrl', slot.html, 'data:image/png;base64,');
    H.checkNotContains('src no longer the file path', slot.html, 'src="/abs/cover.png"');
    H.check('local: title 来自规则计划（h1 回退）', slot.title, '大标题');
    H.check('local: 只取一次（封面与正文图同一路径不重复取）', cap.fetchUrls.length, 1);
  }

  // ── 4. fetchImage 失败 → notes 提示 + img 移除，不静默（Review Focus 3）──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB], fetchFail: true });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd2',
      html: '<p>正文</p><img src="/abs/bad.png">'
    });
    H.check('fetch fail: 仍然 queued（不静默丢图，稿件照常进编辑器）', r.reason, 'queued');
    H.checkContains('fetch fail noted', JSON.stringify(r.notes || r.detail), 'file://');
    H.checkContains('fetch fail note names the path', JSON.stringify(r.notes), '/abs/bad.png');
    H.checkContains('fetch fail note 给出解法（拖拽）', JSON.stringify(r.notes), '拖拽');
    H.checkNotContains('fetch fail: img 从 html 移除', cap.setArgs['mp_injector_pending:1'].html, '<img');
  }

  // ── 4b. 一张成功一张失败：成功替换、失败移除并记 note ──
  {
    const { h, cap } = mkDraft({
      tabs: [EDITOR_TAB], fetchFail: true,
      fetchResults: { 'file:///abs/ok.png': { success: true, dataUrl: 'data:image/png;base64,OK' } }
    });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd3',
      html: '<p>正文</p><img src="/abs/ok.png"><img src="/abs/bad.png">'
    });
    const slot = cap.setArgs['mp_injector_pending:1'];
    H.checkContains('mixed: ok 图换成 dataUrl', slot.html, 'data:image/png;base64,OK');
    H.checkNotContains('mixed: 失败图被移除', slot.html, '/abs/bad.png');
    H.checkContains('mixed: 失败图进 notes', JSON.stringify(r.notes), '/abs/bad.png');
  }

  // ── 4c. src 已是 file:// → 按原样 URL 直取（不再拼第二次前缀）──
  //
  // Task 5 移交的 Minor（Task 8 拖拽入口的真实形态）：外部导出的 HTML 里本地图
  // 常写成 src="file:///abs/a.png"——它就是「本地绝对路径」的 URL 形态（Task 5
  // 规格「html 里本地绝对路径 src 同样替换」说的就是它）。旧实现不认这个前缀：
  // isRemoteSrc 判 false、isRelativePath 也判 false（含 '://'），入队后被拼成
  // file://file:///abs/a.png，直取必败——图被移除，还留一条指向畸形 URL 的 note。
  // 修法（控制器 fix round 裁决）：照常入队，拼 fileUrl 时不再加前缀——直取原
  // URL，成功换 dataURL 走自动上传（本地图零人工的本意），失败走既有失败路径
  // （移除 img + note 带**正确**的 URL 与 chrome://extensions 授权指引）。
  {
    const { h, cap } = mkDraft({
      tabs: [EDITOR_TAB],
      fetchResults: {
        'file:///abs/a.png': { success: true, dataUrl: 'data:image/png;base64,FILEURL' }
      }
    });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd-fileurl',
      html: '<p>正文</p><img src="file:///abs/a.png">'
    });
    H.check('file:// src: 仍然 queued', r.reason, 'queued');
    H.check('file:// src: 直取原 URL 恰好一次（封面与正文图同一路径不重复取）',
      JSON.stringify(cap.fetchUrls), JSON.stringify(['file:///abs/a.png']));
    H.checkNotContains('file:// src: 没有 file://file:// 拼接',
      JSON.stringify(cap.fetchUrls), 'file://file://');
    H.checkContains('file:// src: 成功换 dataURL',
      cap.setArgs['mp_injector_pending:1'].html, 'data:image/png;base64,FILEURL');
    H.checkNotContains('file:// src: 原 src 已不在 html 里',
      cap.setArgs['mp_injector_pending:1'].html, 'src="file:///abs/a.png"');
  }
  // plan.images 显式给 {path:'file:///…'} 时同样按原样直取（两条入队路径一致，
  // 且与 html 里的同一 src 去重成一次）
  {
    const { h, cap } = mkDraft({
      tabs: [EDITOR_TAB],
      fetchResults: {
        'file:///abs/cover.png': { success: true, dataUrl: 'data:image/png;base64,COVER' }
      }
    });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd-fileurl-imgs',
      html: '<p>正文</p><img src="file:///abs/cover.png">',
      images: [{ path: 'file:///abs/cover.png' }]
    });
    H.check('file:// images: 直取原 URL 一次（两处入队去重）',
      JSON.stringify(cap.fetchUrls), JSON.stringify(['file:///abs/cover.png']));
    H.check('file:// images: 仍然 queued', r.reason, 'queued');
  }
  // 直取失败 → 既有失败路径：移除 img + note 带**正确**的 URL 与授权指引
  // （畸形 URL 时代 note 指向 file://file:///…，用户按提示开授权也修不好）
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB], fetchFail: true });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd-fileurl-fail',
      html: '<p>正文</p><img src="file:///abs/bad.png">'
    });
    H.check('file:// fail: 仍然 queued（不静默丢图，稿件照常进编辑器）', r.reason, 'queued');
    H.checkContains('file:// fail: note 带正确的 file:// URL',
      JSON.stringify(r.notes), 'file:///abs/bad.png');
    H.checkContains('file:// fail: note 给授权指引',
      JSON.stringify(r.notes), '允许访问 file 网址');
    H.checkNotContains('file:// fail: note 不再是畸形 URL',
      JSON.stringify(r.notes), 'file://file://');
    H.checkNotContains('file:// fail: img 从 html 移除',
      cap.setArgs['mp_injector_pending:1'].html, '<img');
  }

  // ── 4d. background-image 本地路径 → file:// 归一 + url() 换成 dataUrl（C1）──
  //
  // 端到端复现 C1：bg 路径进归一管线（plan.images 显式给 + html 里扫到两条路都算），
  // fetch 到的 dataURL 回填进 background-image:url()，不再"取了就扔"。
  {
    const { h, cap } = mkDraft({
      tabs: [EDITOR_TAB],
      fetchResults: {
        'file:///abs/img.png': { success: true, dataUrl: 'data:image/png;base64,IMG' },
        'file:///abs/bg.png': { success: true, dataUrl: 'data:image/png;base64,BG' }
      }
    });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd-bg',
      html: '<h1>标题</h1><p>正文</p><img src="/abs/img.png">'
        + '<div style="background-image:url(/abs/bg.png)">组件</div>',
      images: [{ path: '/abs/img.png' }, { path: '/abs/bg.png' }]
    });
    H.check('bg: queued', r.reason, 'queued');
    H.checkContains('bg: img 也取了', JSON.stringify(cap.fetchUrls), 'file:///abs/img.png');
    H.checkContains('bg: background 也取了', JSON.stringify(cap.fetchUrls), 'file:///abs/bg.png');
    const slot = cap.setArgs['mp_injector_pending:1'];
    H.checkContains('bg: img src 换成 dataUrl', slot.html, 'data:image/png;base64,IMG');
    H.checkContains('bg: background url 换成 dataUrl（C1 修复点）',
      slot.html, 'background-image:url(data:image/png;base64,BG)');
    H.checkNotContains('bg: background 不再是本地路径', slot.html, 'url(/abs/bg.png)');
  }
  // bg 只在 html 里、plan.images 没显式给：collectBgSrcs 扫到也要归一（拖拽裸 HTML 形态）
  {
    const { h, cap } = mkDraft({
      tabs: [EDITOR_TAB],
      fetchResults: { 'file:///abs/only-bg.png': { success: true, dataUrl: 'data:image/png;base64,ONLYBG' } }
    });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd-bg-html-only',
      html: '<p>正文</p><div style="background-image:url(/abs/only-bg.png)">组件</div>'
    });
    H.check('bg html-only: queued', r.reason, 'queued');
    H.checkContains('bg html-only: 从 html 扫到并取', JSON.stringify(cap.fetchUrls), 'file:///abs/only-bg.png');
    H.checkContains('bg html-only: url 换成 dataUrl',
      cap.setArgs['mp_injector_pending:1'].html, 'background-image:url(data:image/png;base64,ONLYBG)');
  }
  // ── 4e. background-image 取失败 → url() 移除 + note（镜像 removeImgWithSrc）──
  {
    const { h, cap } = mkDraft({
      tabs: [EDITOR_TAB], fetchFail: true,
      fetchResults: { 'file:///abs/img.png': { success: true, dataUrl: 'data:image/png;base64,IMG' } }
    });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd-bg-fail',
      html: '<p>正文</p><img src="/abs/img.png">'
        + '<div style="background-image:url(/abs/bg.png)">组件</div>'
    });
    const slot = cap.setArgs['mp_injector_pending:1'];
    H.checkContains('bg fail: img 仍换成 dataUrl', slot.html, 'data:image/png;base64,IMG');
    H.checkNotContains('bg fail: background url() 被移除', slot.html, 'url(/abs/bg.png)');
    H.checkNotContains('bg fail: background 声明不在 html 里', slot.html, 'background-image');
    H.checkContains('bg fail: note 记该路径', JSON.stringify(r.notes), '/abs/bg.png');
    H.checkContains('bg fail: note 给授权指引', JSON.stringify(r.notes), '允许访问 file 网址');
  }
  // ── 4f. 远程 background url 原样不取（与 img 对称）──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd-bg-remote',
      html: '<p>正文</p><div style="background-image:url(https://x/a.png)">组件</div>'
    });
    H.check('bg remote: queued', r.reason, 'queued');
    H.check('bg remote: 不取', cap.fetchUrls.length, 0);
    H.checkContains('bg remote: url 原样', cap.setArgs['mp_injector_pending:1'].html, 'url(https://x/a.png)');
  }

  // ── 5. 相对路径 src → notes 警告 + 保留在 html 里（Review Focus 5 / 裁决 4）──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd4',
      html: '<p>正文</p><img src="./rel.png">'
    });
    H.checkContains('relative noted', JSON.stringify(r), './rel.png');
    H.checkContains('relative: img 保留在 html 里（走本地图人工上传）',
      cap.setArgs['mp_injector_pending:1'].html, './rel.png');
    H.check('relative: 不去取相对路径', cap.fetchUrls.length, 0);
  }

  // ── 6. 远程 URL 原样，不取（编辑器侧 classifyImages 自己上传）──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({
      version: 2, platform: 'wechat', id: 'd5',
      html: '<p>正文</p><img src="https://x/a.png">'
    });
    H.check('remote: queued', r.reason, 'queued');
    H.check('remote: 不取', cap.fetchUrls.length, 0);
    H.checkContains('remote: src 原样', cap.setArgs['mp_injector_pending:1'].html, 'src="https://x/a.png"');
  }

  // ── 7. 无 token → 复用 no_token，不开编辑器（Review Focus 2）──
  {
    const { h, cap } = mkDraft({ tabs: [] });
    const r = await h.handleDraft({ version: 2, platform: 'wechat', id: 'd6', html: '<p>正文</p>' });
    H.check('no token', r.reason, 'no_token');
    H.check('no tab created without token', cap.created.length, 0);
    H.check('no token: 不写 pending 槽', Object.keys(cap.setArgs).filter(k => k.indexOf('mp_injector_pending') === 0).length, 0);
    H.checkContains('no token detail 提示先登录', r.detail, '登录');
  }

  // ── 8. 正常 → queued + 分槽 + draft 标志 + autoInject=true + plan 透传 ──
  //
  // autoInject：native 来的稿件 = 用户明确按了「把这篇发进去」→ **自动注入
  // 正文**（2026-11-08 改）。旧行为是 autoInject:false（只画预览卡、等用户点
  // 「一键填入」），于是 push 完正文永远不进编辑器——正是当时用户报的现象。
  // 现在只有载荷显式写 autoInject:false 才退回手动（槽里落 'manual'）。
  // 见 service-worker.js 的 handleDraft 与 content.js 的 wantsAutoInject，
  // 以及 docs/PUBKIT_PROTOCOL.md §五.4。
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleDraft({ version: 2, platform: 'wechat', id: 'd7', html: '<p>正文</p>' });
    H.check('queued', r.reason, 'queued');
    H.check('slot key', Object.keys(cap.setArgs).filter(k => k.indexOf('mp_injector_pending') === 0)[0], 'mp_injector_pending:1');
    H.check('draft flag', cap.setArgs['mp_injector_pending:1'].draft, true);
    H.check('autoInject: native 稿件默认自动注入', cap.setArgs['mp_injector_pending:1'].autoInject, true);
    H.check('draft: targetTabId 指向新开页', cap.setArgs['mp_injector_pending:1'].targetTabId, 1);
    // Task 6：plan（封面/标签/图片计数/notes）透传进槽，content 侧预览卡靠它渲染。
    // 封面本身**不单独**进槽顶层——它在 plan.cover 里，与槽的 {html,title,…}
    // 字段分开（预览卡只读 plan，注入只读 html/title，两条线不混）。
    const slot8 = cap.setArgs['mp_injector_pending:1'];
    H.check('cover: 不写进 storage 槽顶层', 'cover' in slot8, false);
    H.checkTrue('plan: 透传进槽', !!slot8.plan);
    const plan8 = slot8.plan || {};
    H.check('plan: platform', plan8.platform, 'wechat');
    H.check('plan: title 与槽一致', plan8.title, slot8.title);
    H.check('plan: 带 images/tags/notes 字段',
      Array.isArray(plan8.images) && Array.isArray(plan8.tags) && Array.isArray(plan8.notes), true);
    // Task 9 折叠 Minor：plan.html（归一**前**的原文）不写进槽——预览卡只读
    // 封面/标签/计数/notes，两份 html 一起进槽会把大稿件的 chrome.storage
    // 占用翻倍（槽内 html 已是归一后版本）。
    H.check('plan: 槽内不含 plan.html（归一前原文，配额减半）', 'html' in plan8, false);
  }

  // ── 9. 两篇并发 → 两个槽两个 tab，互不覆盖（Review Focus 4）──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r1 = await h.handleDraft({ version: 2, platform: 'wechat', id: 'a', html: '<p>正文A</p>' });
    const r2 = await h.handleDraft({ version: 2, platform: 'wechat', id: 'b', html: '<p>正文B</p>' });
    H.check('concurrent: 两篇都 queued', r1.reason + ',' + r2.reason, 'queued,queued');
    H.check('concurrent: 两个标签页', cap.created.length, 2);
    H.check('concurrent: 两个槽', Object.keys(cap.setArgs).filter(k => k.indexOf('mp_injector_pending') === 0).length, 2);
    H.checkContains('concurrent: 槽 A 是 A 的内容', cap.setArgs['mp_injector_pending:1'].html, '正文A');
    H.checkContains('concurrent: 槽 B 是 B 的内容', cap.setArgs['mp_injector_pending:2'].html, '正文B');
    H.check('concurrent: 槽 A 指向 tab 1', cap.setArgs['mp_injector_pending:1'].targetTabId, 1);
    H.check('concurrent: 槽 B 指向 tab 2', cap.setArgs['mp_injector_pending:2'].targetTabId, 2);
  }

  // ── 10. handleImport 向后兼容：不传 opts 与 0.2.1 完全一致 ──
  {
    const { h, cap } = mkDraft({ tabs: [EDITOR_TAB] });
    const r = await h.handleImport({ html: '<p>旧调用方</p>', title: '标题' });
    H.check('compat: ok', r.ok, true);
    H.check('compat: reason queued', r.reason, 'queued');
    H.check('compat: autoInject 缺省 true', cap.setArgs['mp_injector_pending:1'].autoInject, true);
    H.check('compat: draft 缺省 false', cap.setArgs['mp_injector_pending:1'].draft, false);
    H.check('compat: 不取图', cap.fetchUrls.length, 0);
    H.check('compat: 新开一个标签页', cap.created.length, 1);
  }

  // ── 11. srcValueOfTag / replaceImgSrc / removeImgWithSrc 单元 ──
  //
  // 这三种引号写法与自闭合写法必须都认：拖拽进来的裸 HTML 什么形态都有。
  // 顺带锁「只动 src、不动正文里同名文本」和「data-src 不误判」。
  {
    const { h } = mkDraft({});
    H.check('src: 双引号', h.srcValueOfTag('<img src="/a.png">').value, '/a.png');
    H.check('src: 单引号', h.srcValueOfTag("<img src='/a.png'>").value, '/a.png');
    H.check('src: 无引号', h.srcValueOfTag('<img src=/a.png>').value, '/a.png');
    H.check('src: 等号两边有空格', h.srcValueOfTag('<img src = "/a.png">').value, '/a.png');
    H.check('src: 自闭合无引号（尾斜杠不算 URL 一部分）', h.srcValueOfTag('<img src=/a.png/>').value, '/a.png');
    H.check('src: data-src 不误判', h.srcValueOfTag('<img data-src="/d.png">'), null);
    H.check('src: 没有 src', h.srcValueOfTag('<img alt="x">'), null);
    H.check('replace: 双引号风格保持', h.replaceImgSrc('<img src="/a.png">', '/a.png', 'data:x'), '<img src="data:x">');
    H.check('replace: 单引号风格保持', h.replaceImgSrc("<img src='/a.png'>", '/a.png', 'data:x'), "<img src='data:x'>");
    H.check('replace: 原本无引号补双引号（dataURL 含 + / =）', h.replaceImgSrc('<img src=/a.png>', '/a.png', 'data:x'), '<img src="data:x">');
    H.check('replace: 只换匹配的那个 src', h.replaceImgSrc('<img src="/a.png"><img src="/b.png">', '/a.png', 'data:x'), '<img src="data:x"><img src="/b.png">');
    H.check('replace: 正文里的同名路径不动', h.replaceImgSrc('<p>/a.png</p><img src="/a.png">', '/a.png', 'data:x'), '<p>/a.png</p><img src="data:x">');
    H.check('remove: 整标签删', h.removeImgWithSrc('<p>x</p><img src="/a.png"><p>y</p>', '/a.png'), '<p>x</p><p>y</p>');
    H.check('remove: 不匹配的保留', h.removeImgWithSrc('<img src="/b.png">', '/a.png'), '<img src="/b.png">');
  }

  // ── 11b. background-image:url() 归一（C1：skill SVG 组件图的用图方式）──
  //
  // skill 生成的图片有的走 <img>、有的走 <rect> + background-image（content.js
  // classifyImages 同款扫描，见 docs/WECHAT_LIMITS.md §3.5）。旧 SW 的
  // replaceImgSrc / removeImgWithSrc 只认 <img>：push.js 把 background 的 dataURL
  // 改写成本地路径、记进 payload.images，SW 归一时确实会去 fetch 它，但取到的
  // dataURL 回填不进非 <img> 标签，html 里残留 url(本地路径)——content 分类为
  // local，永不上传、injectBtn 被禁用（"取了就扔"）。修法：替换与移除对 <img>
  // 对称，也处理 background-image:url()。
  //
  // 引号三形态（无/单/双）+ URL( 大写 + 空白都要认；url() 内引号在代码里剥，
  // 不写进正则（抽取器会把正则里的引号当字符串定界，见 srcValueOfTag 顶部约定）。
  {
    const { h } = mkDraft({});
    H.check('bg value: 无引号', h.bgUrlValue('/abs/a.png'), '/abs/a.png');
    H.check('bg value: 双引号', h.bgUrlValue('"/abs/a.png"'), '/abs/a.png');
    H.check('bg value: 单引号', h.bgUrlValue("'/abs/a.png'"), '/abs/a.png');
    H.check('bg value: 首尾空白', h.bgUrlValue('  /abs/a.png  '), '/abs/a.png');
    H.check('bg value: 引号+空白', h.bgUrlValue('  "/abs/a.png"  '), '/abs/a.png');
    H.check('bg collect: 无引号', JSON.stringify(h.collectBgSrcs('<div style="background-image:url(/abs/a.png)">')), JSON.stringify(['/abs/a.png']));
    H.check('bg collect: 双引号', JSON.stringify(h.collectBgSrcs('<div style=\'background-image:url("/abs/a.png")\'>')), JSON.stringify(['/abs/a.png']));
    H.check('bg collect: 单引号', JSON.stringify(h.collectBgSrcs("<div style='background-image:url(/abs/a.png)'>")), JSON.stringify(['/abs/a.png']));
    H.check('bg collect: URL( 大写不崩', JSON.stringify(h.collectBgSrcs('<div style="BACKGROUND-IMAGE:URL(/abs/a.png)">')), JSON.stringify(['/abs/a.png']));
    H.check('bg collect: 远程 url 也收集（分类交给上层）', JSON.stringify(h.collectBgSrcs('<div style="background-image:url(https://x/a.png)">')), JSON.stringify(['https://x/a.png']));
    H.check('bg collect: 空 url 跳过', JSON.stringify(h.collectBgSrcs('<div style="background-image:url()">')), JSON.stringify([]));
    H.check('bg collect: 多处按序', JSON.stringify(h.collectBgSrcs('<i style="background-image:url(/a.png)"></i><i style="background-image:url(/b.png)"></i>')), JSON.stringify(['/a.png', '/b.png']));
    // replaceImgSrc 对 background 对称：url() 内的**引号风格沿用原来的**
    // （2026-11-08 修）。原来有引号就沿用；原来没引号就**不补**——
    // 补了会把 style="..." 属性在 data: 前那个引号处截断（微信解析器认
    // 不出这张图 → 注入前的「还有 data: 图没上传成功」守卫拦下）。
    // dataURL 的 base64 里没有空格/引号/括号，裸写在 url() 里是合法 CSS。
    H.check('bg replace: 无引号', h.replaceImgSrc('<div style="background-image:url(/abs/a.png)">', '/abs/a.png', 'data:x'), '<div style="background-image:url(data:x)">');
    H.check('bg replace: 双引号', h.replaceImgSrc('<div style=\'background-image:url("/abs/a.png")\'>', '/abs/a.png', 'data:x'), '<div style=\'background-image:url("data:x")\'>');
    H.check('bg replace: 只换匹配的那个', h.replaceImgSrc('<i style="background-image:url(/abs/a.png)"></i><i style="background-image:url(/abs/b.png)"></i>', '/abs/a.png', 'data:x'), '<i style="background-image:url(data:x)"></i><i style="background-image:url(/abs/b.png)"></i>');
    H.check('bg replace: 与 img 同一次调用两处都换', h.replaceImgSrc('<img src="/abs/a.png"><div style="background-image:url(/abs/a.png)">', '/abs/a.png', 'data:x'), '<img src="data:x"><div style="background-image:url(data:x)">');
    // removeImgWithSrc 对 background 对称：整个 background-image 声明移除（镜像整标签删）
    H.check('bg remove: 整个声明移除', h.removeImgWithSrc('<p>x</p><div style="background-image:url(/abs/a.png)">', '/abs/a.png'), '<p>x</p><div style="">');
    H.check('bg remove: 不匹配的保留', h.removeImgWithSrc('<div style="background-image:url(/abs/b.png)">', '/abs/a.png'), '<div style="background-image:url(/abs/b.png)">');
    H.check('bg remove: 多属性只删 background-image 声明', h.removeImgWithSrc('<div style="color:red;background-image:url(/abs/a.png);font-size:12px">', '/abs/a.png'), '<div style="color:red;;font-size:12px">');
  }

  // ── 12. 端口管理：抛错不崩 + 退避序列 + lastError 分支 ──
  {
    const { h, cap } = mkDraft({ connect: 'throw' });
    const port = h.ensureHostPort();
    H.check('backoff: 宿主连不上返回 null', port, null);
    H.checkContains('backoff: 连的是 com.pubkit.agent', cap.connectCalls[0], 'com.pubkit.agent');
    H.check('backoff: 安排了重连', cap.timers.length, 1);
    H.check('backoff: 第一档 1000ms', cap.timers[0].ms, 1000);
    cap.timers[0].fn();
    H.check('backoff: 重连了', cap.connectCalls.length, 2);
    H.check('backoff: 第二档 2000ms', cap.timers[1].ms, 2000);
    cap.timers[1].fn();
    H.check('backoff: 第三档 4000ms', cap.timers[2].ms, 4000);
    cap.timers[2].fn(); cap.timers[3].fn(); cap.timers[4].fn();
    H.check('backoff: 封顶 30000ms', cap.timers[5].ms, 30000);
  }
  {
    // 已有 pending timer 时不叠新的（链式退避，不是每失败都新起一个定时器）
    const { h, cap } = mkDraft({ connect: 'throw' });
    h.scheduleHostReconnect();
    h.scheduleHostReconnect();
    h.scheduleHostReconnect();
    H.check('backoff: pending 期间不叠 timer', cap.timers.length, 1);
    cap.timers[0].fn();
    H.check('backoff: 触发后才能再排', cap.timers.length, 2);
  }
  {
    // lastError 分支：connectNative 返回了 port 但宿主其实没注册。
    // 必须先判 lastError 再接线——否则往一个死端口上挂监听、还报 connected。
    const { h, cap } = mkDraft({ connect: 'lasterror' });
    H.check('lasterror: 返回 null', h.ensureHostPort(), null);
    H.check('lasterror: 没有给死端口接线', cap.portListeners.onMessage.length, 0);
    H.check('lasterror: 安排了重连', cap.timers.length, 1);
  }
  {
    // 连上：接线 + 幂等 + 断开后重连（退避重置）
    const { h, cap } = mkDraft({ connect: 'ok' });
    const port = h.ensureHostPort();
    H.checkTrue('connect: 返回端口', !!port);
    H.check('connect: onMessage 接线', cap.portListeners.onMessage.length, 1);
    H.check('connect: onDisconnect 接线', cap.portListeners.onDisconnect.length, 1);
    H.check('connect: 重复调用不重连', h.ensureHostPort(), port);
    H.check('connect: connectNative 只调一次', cap.connectCalls.length, 1);
    h.onHostDisconnect();
    H.check('disconnect: 安排了重连', cap.timers.length, 1);
    H.check('disconnect: 退避重置为 1000', cap.timers[0].ms, 1000);
    cap.timers[0].fn();
    H.check('disconnect: 重连成功', cap.connectCalls.length, 2);
    H.check('disconnect: 重新接线', cap.portListeners.onMessage.length, 2);
  }

  // ── 12b. 连上宿主后自报扩展 ID（宿主写 ~/.pubkit/extension-id）──
  //
  // 走已有的 ping 帧：宿主收到后回 pong，同时把 extensionId 落到约定文件。
  // 只在**新连接**时发；端口复用 / 保活不能每 30s 写一次文件。
  {
    const extId = 'a'.repeat(32);
    const { h, cap } = mkDraft({ connect: 'ok', extensionId: extId });
    const port = h.ensureHostPort();
    H.checkTrue('identity: 连上返回端口', !!port);
    const pings = cap.portSent.filter((m) => m.type === 'ping');
    H.check('identity: 新连接发一帧 ping', pings.length, 1);
    H.check('identity: ping 带 chrome.runtime.id', pings[0] && pings[0].extensionId, extId);
    H.check('identity: ping 带 SW_BUILD', pings[0] && pings[0].build, SW_BUILD);
    // 复用端口不重复写文件
    h.ensureHostPort();
    H.check('identity: 复用端口不重复上报',
      cap.portSent.filter((m) => m.type === 'ping').length, 1);
    // 断开重连 → 新端口再上报一次（扩展重载 / 换 profile 后宿主靠它覆盖旧 ID）
    h.onHostDisconnect();
    cap.timers[0].fn();
    H.check('identity: 重连后再上报',
      cap.portSent.filter((m) => m.type === 'ping').length, 2);
  }
  {
    // 没有 chrome.runtime.id（派生内核 / 测试桩）：不发身份帧，也不崩。
    const { h, cap } = mkDraft({ connect: 'ok' });
    h.ensureHostPort();
    H.check('identity: 没有 runtime.id 时不发 ping', cap.portSent.length, 0);
  }

  // ── 13. onHostMessage：ping → pong；未知帧忽略 ──
  {
    const { h, cap } = mkDraft({ connect: 'ok' });
    h.ensureHostPort();
    await h.onHostMessage({ type: 'ping' });
    H.check('ping: 回 pong', cap.portSent[0].type, 'pong');
    H.check('ping: version 是 SW_BUILD', cap.portSent[0].version, SW_BUILD);
    await h.onHostMessage({ type: 'unknown-frame' });
    await h.onHostMessage(null);
    await h.onHostMessage('not-an-object');
    H.check('unknown: 不乱回', cap.portSent.length, 1);
  }

  // ── 14. draft 路由成功 → 回 ack（id 取 payload.id）──
  {
    const { h, cap } = mkDraft({ connect: 'ok', tabs: [EDITOR_TAB] });
    h.ensureHostPort();
    await h.onHostMessage({ type: 'draft', payload: { version: 2, platform: 'wechat', id: 'draft-42', html: '<p>正文</p>' } });
    const acks = cap.portSent.filter((m) => m.type === 'ack');
    H.check('ack: 恰好一个 ack', acks.length, 1);
    H.check('ack: id 来自 payload', acks[0].id, 'draft-42');
    H.check('ack: 开了编辑器页', cap.created.length, 1);
    H.check('ack: 写了 draft 槽', cap.setArgs['mp_injector_pending:1'].draft, true);
    H.check('ack: 成功路径清失败记录（幂等）', cap.removed.indexOf('mp_injector_failed') >= 0, true);
  }

  // ── 15. 失败不回 ack + failed 记录 + badge '!'（裁决 2）──
  //
  // 不回 ack 是至少一次语义的一半：spool 文件留着，宿主进程重启（浏览器重启）
  // 后补发。用户侧靠 mp_injector_failed 与 badge 知道「有东西卡住了」。
  {
    const { h, cap } = mkDraft({ connect: 'ok', tabs: [] });
    h.ensureHostPort();
    const r = await h.onHostMessage({ type: 'draft', payload: { version: 2, platform: 'wechat', id: 'draft-43', html: '<p>正文</p>' } });
    H.check('no-ack: 失败不回 ack', cap.portSent.filter((m) => m.type === 'ack').length, 0);
    H.check('no-ack: reason', r.reason, 'no_token');
    H.check('no-ack: 不开编辑器页', cap.created.length, 0);
    H.check('no-ack: 写了失败记录', !!cap.setArgs['mp_injector_failed'], true);
    const failed = cap.setArgs['mp_injector_failed'];
    H.check('no-ack: 失败记录带 id（瘦身台账）', failed.id, 'draft-43');
    H.check('no-ack: 失败记录不存整个 payload', 'payload' in failed, false);
    H.check('no-ack: 失败记录带 reason', failed.reason, 'no_token');
    H.check('no-ack: 失败记录带 detail', typeof failed.detail, 'string');
    H.checkTrue('no-ack: 失败记录带 at', typeof failed.at === 'number' && failed.at > 0);
    H.check('no-ack: badge 显示 !', cap.badges[cap.badges.length - 1], '!');
  }
  {
    // xhs 帧：路由成功 → 回 ack、开发布页、建 draft 槽（与微信帧同一条链路）
    const { h, cap } = mkDraft({ connect: 'ok', tabs: [EDITOR_TAB] });
    h.ensureHostPort();
    await h.onHostMessage({ type: 'draft', payload: { version: 2, platform: 'xhs', id: 'x9', title: '题', html: '<p>甲</p>' } });
    H.check('xhs frame: 回 ack', cap.portSent.filter((m) => m.type === 'ack').length, 1);
    H.check('xhs frame: ack 带稿件 id',
      (cap.portSent.filter((m) => m.type === 'ack')[0] || {}).id, 'x9');
    H.check('xhs frame: 开了发布页', cap.created.length, 1);
    H.check('xhs frame: URL', createdUrl(cap, 0),
      'https://creator.xiaohongshu.com/publish/publish?target=image');
    H.check('xhs frame: 建了 draft 槽',
      Object.keys(cap.setArgs).filter(k => k.indexOf('mp_injector_pending') === 0).length, 1);
    H.check('xhs frame: 槽里带 platform', (cap.setArgs['mp_injector_pending:1'] || {}).platform, 'xhs');
    H.check('xhs frame: 没有失败记录', !!cap.setArgs['mp_injector_failed'], false);
    H.check('xhs frame: badge 是未消费计数（不是 !）', cap.badges[cap.badges.length - 1], '1');
  }
  {
    // 未知平台帧：仍不回 ack、不开页、不建 draft 槽，写失败记录 + badge '!'
    const { h, cap } = mkDraft({ connect: 'ok', tabs: [EDITOR_TAB] });
    h.ensureHostPort();
    await h.onHostMessage({ type: 'draft', payload: { version: 2, platform: 'douyin', id: 'x10', html: '<p>甲</p>' } });
    H.check('unknown frame: 不回 ack', cap.portSent.length, 0);
    H.checkTrue('unknown frame: 写失败记录', !!cap.setArgs['mp_injector_failed']);
    H.check('unknown frame: 失败记录 reason',
      (cap.setArgs['mp_injector_failed'] || {}).reason, 'unsupported_platform');
    H.check('unknown frame: badge !', cap.badges[cap.badges.length - 1], '!');
    H.check('unknown frame: 没有 draft 槽',
      Object.keys(cap.setArgs).filter(k => k.indexOf('mp_injector_pending') === 0).length, 0);
    H.check('unknown frame: 不开页', cap.created.length, 0);
  }

  // ── 16. badge：未消费 draft 计数、失败优先、消费后清零 ──
  //
  // 计数靠 storage.onChanged 重算（消费动作发生在 content script 的上下文里，
  // 只有 storage 变更是双方都看得见的信号）；这里直接驱动 updateBadge，
  // onChanged 的接线在 mkWhole 组里断言。
  {
    const { h, cap } = mkDraft({ connect: 'ok', tabs: [EDITOR_TAB] });
    h.ensureHostPort();
    await h.handleDraft({ version: 2, platform: 'wechat', id: 'b1', html: '<p>一</p>' });
    await h.handleDraft({ version: 2, platform: 'wechat', id: 'b2', html: '<p>二</p>' });
    await h.updateBadge();
    H.check('badge: 两篇未消费 = 2', cap.badges[cap.badges.length - 1], '2');
    // 非 draft 槽（popup 快速导入的旧槽）不计入
    cap.store['mp_injector_pending:9'] = { html: '<p>x</p>', autoInject: true, draft: false, targetTabId: 9 };
    await h.updateBadge();
    H.check('badge: 非 draft 槽不计', cap.badges[cap.badges.length - 1], '2');
    // 失败记录优先于计数
    cap.store['mp_injector_failed'] = { id: 'x', reason: 'no_token', detail: 'x', at: 1 };
    await h.updateBadge();
    H.check('badge: 失败记录优先显示 !', cap.badges[cap.badges.length - 1], '!');
    // 槽被消费（content script 删键）→ 清零
    delete cap.store['mp_injector_pending:1'];
    delete cap.store['mp_injector_pending:2'];
    delete cap.store['mp_injector_failed'];
    await h.updateBadge();
    H.check('badge: 消费后清零', cap.badges[cap.badges.length - 1], '');
  }
  {
    // 成功路径会清掉上一次的失败记录并重算 badge
    const { h, cap } = mkDraft({ connect: 'ok', tabs: [EDITOR_TAB] });
    h.ensureHostPort();
    cap.store['mp_injector_failed'] = { id: 'x', reason: 'no_token', detail: 'x', at: 1 };
    await h.handleDraft({ version: 2, platform: 'wechat', id: 'b3', html: '<p>三</p>' });
    H.check('badge: 成功后清除失败记录', cap.removed.indexOf('mp_injector_failed') >= 0, true);
    H.check('badge: 成功后显示未消费数', cap.badges[cap.badges.length - 1], '1');
  }

  // ── 17. 整份 SW：宿主没注册时启动不崩（Review Focus 1）──
  //
  // 顶层 eval 抛错会直接带崩这个测试文件——能走到这里就是「没崩」的证据。
  {
    const { cap, listeners } = mkWhole({ connect: 'throw' });
    H.checkTrue('startup: SW 顶层加载未崩（监听器已注册）', listeners.length >= 1);
    H.check('startup: connectNative 用了宿主名', cap.connectCalls[0], 'com.pubkit.agent');
    H.check('startup: importScripts 加载规则引擎', cap.importScripts[0], 'fill-rules.js');
    H.check('startup: importScripts 加载平台适配层', cap.importScripts[1], 'platform-adapters.js');
    H.check('startup: 两个模块都载入了', cap.importScripts.join(','), 'fill-rules.js,platform-adapters.js');
    H.check('startup: 安排了退避重连', cap.timers.length, 1);
    H.check('startup: 第一档 1000ms', cap.timers[0].ms, 1000);
    let resp = null;
    listeners[0]({ type: 'hostStatus' }, {}, (r) => { resp = r; });
    H.check('hostStatus: 宿主不在时 connected=false', resp.connected, false);
    H.check('hostStatus: build 是 SW_BUILD', resp.build, SW_BUILD);
    // 退避重连翻身：连上后 connected=true 且不再重试
    cap.connectMode = 'ok';
    cap.timers[0].fn();
    H.check('startup: 退避后重连', cap.connectCalls.length, 2);
    H.check('startup: 连上后不再排重连', cap.timers.length, 1);
    let resp2 = null;
    listeners[0]({ type: 'hostStatus' }, {}, (r) => { resp2 = r; });
    H.check('hostStatus: 连上后 connected=true', resp2.connected, true);
  }

  // ── 18. 整份 SW：alarms 半分钟保活 ──
  {
    const { cap } = mkWhole({ connect: 'throw' });
    H.check('alarms: 建了保活 alarm', cap.alarms.length, 1);
    H.check('alarms: 名字', cap.alarms[0].name, 'mp-host-keepalive');
    H.check('alarms: 周期 0.5 分钟（chrome.alarms 下限 30s）', cap.alarms[0].info.periodInMinutes, 0.5);
    H.check('alarms: 注册了监听', cap.alarmListeners.length, 1);
    cap.alarmListeners[0]({ name: 'mp-host-keepalive' });
    H.check('alarms: 触发时确保端口在（重连）', cap.connectCalls.length, 2);
    cap.alarmListeners[0]({ name: '别的-alarm' });
    H.check('alarms: 别人的 alarm 不碰', cap.connectCalls.length, 2);
  }

  // ── 19. 整份 SW：端口上的 draft → ack 全链路（含真实 fetchImage + w.fetch 桩）──
  {
    const { cap } = mkWhole({ connect: 'ok', tabs: [EDITOR_TAB] });
    await cap.ports[0].fireMessage({
      type: 'draft',
      payload: { version: 2, platform: 'wechat', id: 'port-draft', html: '<h1>端口稿</h1><p>正文</p><img src="/abs/cover.png">' }
    });
    H.checkContains('port draft: 走 file:// 直取', cap.fetched[0], 'file:///abs/cover.png');
    H.check('port draft: 回 ack', cap.portSent.some((m) => m.type === 'ack' && m.id === 'port-draft'), true);
    H.check('port draft: 新开编辑器页', cap.created.length, 1);
    H.checkContains('port draft: src 换成 dataUrl', cap.setArgs['mp_injector_pending:1'].html, 'data:image/png;base64,');
    H.check('port draft: 槽带 draft 标志', cap.setArgs['mp_injector_pending:1'].draft, true);
  }

  // ── 20. 整份 SW：importDraftFile 消息（popup 拖拽入口，Task 8 用）──
  {
    const { cap, listeners } = mkWhole({ connect: 'ok', tabs: [EDITOR_TAB] });
    let resp = null;
    const ret = listeners[0]({
      type: 'importDraftFile',
      payload: { version: 2, platform: 'wechat', id: 'drag-1', html: '<p>拖拽正文</p>' }
    }, {}, (r) => { resp = r; });
    H.check('importDraftFile: 走异步回执通道', ret, true);
    await flush();
    H.check('importDraftFile: 路由结果', resp && resp.reason, 'queued');
    H.check('importDraftFile: 写了 draft 槽', cap.setArgs['mp_injector_pending:1'].draft, true);
    H.check('importDraftFile: autoInject=true（同 handleDraft：native 稿件默认自动注入）', cap.setArgs['mp_injector_pending:1'].autoInject, true);
    H.check('importDraftFile: 不给宿主回 ack（不是宿主来的）',
      cap.portSent.filter((m) => m.type === 'ack').length, 0);
    // xhs 也走真实路由（多平台改造后不再是 unsupported_platform）
    let resp2 = null;
    listeners[0]({ type: 'importDraftFile', payload: { version: 2, platform: 'xhs', id: 'drag-2', html: '<p>甲</p>' } }, {}, (r) => { resp2 = r; });
    await flush();
    H.check('importDraftFile xhs: reason', resp2.reason, 'queued');
    H.check('importDraftFile xhs: 开小红书发布页',
      (cap.created[1] || {}).url, 'https://creator.xiaohongshu.com/publish/publish?target=image');
    H.check('importDraftFile xhs: 第二个槽带 platform',
      (cap.setArgs['mp_injector_pending:2'] || {}).platform, 'xhs');
    H.check('importDraftFile xhs: 不给宿主回 ack（不是宿主来的）',
      cap.portSent.filter((m) => m.type === 'ack').length, 0);
  }

  // ── 21. 整份 SW：规则引擎缺失时消息链路不挂断（坏包的兜底）──
  //
  // importScripts 失败（文件缺失）时 resolveFillPlan 不在场，handleDraft 会抛。
  // 两个入口都必须把它变成明确失败：端口路径不当未捕获 rejection（且不回 ack，
  // 宿主重发），popup 路径必须拿到回执（挂着比报错更糟）。
  {
    const { cap } = mkWhole({ connect: 'ok', tabs: [EDITOR_TAB], skipRules: true });
    const r = await cap.ports[0].fireMessage({
      type: 'draft',
      payload: { version: 2, platform: 'wechat', id: 'broken', html: '<p>甲</p>' }
    });
    H.check('rules missing: 端口路径不当成成功', r && r.ok, false);
    H.checkContains('rules missing: 端口路径 detail 自解释', r && r.detail, 'draft');
    H.check('rules missing: 不回 ack', cap.portSent.filter((m) => m.type === 'ack').length, 0);
  }
  {
    const { cap, listeners } = mkWhole({ connect: 'ok', tabs: [EDITOR_TAB], skipRules: true });
    let resp = null;
    listeners[0]({
      type: 'importDraftFile',
      payload: { version: 2, platform: 'wechat', id: 'broken2', html: '<p>甲</p>' }
    }, {}, (r) => { resp = r; });
    await flush();
    H.check('rules missing: popup 拿到明确失败（不挂断）', resp && resp.ok, false);
    H.checkContains('rules missing: popup detail 有异常信息', resp && resp.detail, 'draft');
  }

  // ── 22. 整份 SW：storage.onChanged 驱动 badge ──
  {
    const { cap } = mkWhole({ connect: 'ok', tabs: [EDITOR_TAB] });
    await flush();
    H.check('badge: 注册了 storage 监听', cap.storageListeners.length, 1);
    cap.store['mp_injector_pending:1'] = { html: '<p>x</p>', draft: true, targetTabId: 1 };
    cap.storageListeners[0]({ 'mp_injector_pending:1': {} }, 'local');
    await flush();
    H.check('badge: 新槽进来自动计数', cap.badges[cap.badges.length - 1], '1');
    const before = cap.badges.length;
    cap.storageListeners[0]({ 'mp_injector_panel_open': {} }, 'local');
    await flush();
    H.check('badge: 无关键不重算', cap.badges.length, before);
  }

  // ── 23. 源码层与 manifest 锁定 ──
  {
    H.checkContains('src: importScripts 加载规则引擎', SRC, "importScripts('fill-rules.js')");
    H.checkContains('src: 宿主名', SRC, "const HOST_NAME = 'com.pubkit.agent'");
    H.checkContains('src: 仅成功才 ack', SRC, "if (result && result.ok) sendHostMessage({ type: 'ack', id: payload.id })");
    H.checkNotContains('src: 不把规则引擎复制进 SW', SRC, 'function resolveFillPlan');
    H.checkContains('src: importScripts 平台适配层', SRC, "importScripts('platform-adapters.js')");
    // 开页逻辑：chrome.tabs.create 只允许两处——handleImport（微信：buildEditorUrl
    // 取 token + 拿不到不开页）与 handleDraft 的平台分支（xhs/x：URL 由适配层的
    // routeForPlatform 给，不要求 token）。两处都遵守「先 create 再 prune 再 set
    // 分槽」同一顺序（t_sw_import.js / 本文件都有断言），不允许出现第三处。
    H.check('src: chrome.tabs.create 只有两处（微信 + 平台分支）',
      (SRC.match(/chrome\.tabs\.create/g) || []).length, 2);
    H.checkContains('src: 平台分支的 URL 来自适配层', SRC, 'chrome.tabs.create({ url: pageRoute.url })');
    H.checkContains('src: 槽由 slotForDraft 统一给', SRC, 'slotForDraft(payload,');
    // manifest：file:///*（裁决 1）+ nativeMessaging/alarms（API 必需权限）
    H.check('manifest: host_permissions 有 file:///*', MANIFEST.host_permissions.indexOf('file:///*') >= 0, true);
    H.check('manifest: nativeMessaging 权限', MANIFEST.permissions.indexOf('nativeMessaging') >= 0, true);
    H.check('manifest: alarms 权限', MANIFEST.permissions.indexOf('alarms') >= 0, true);
    // 多平台：host_permissions（G2 加）+ 平台内容脚本（G4 加）。
    H.check('manifest: 小红书发布页权限',
      MANIFEST.host_permissions.indexOf('https://creator.xiaohongshu.com/*') >= 0, true);
    H.check('manifest: x.com 权限', MANIFEST.host_permissions.indexOf('https://x.com/*') >= 0, true);
    // G4 落地后：content_scripts 由两条变四条（微信 + 网页桥 + 小红书 + X）。
    H.check('manifest: content_scripts 四条（微信 / 桥 / 小红书 / X）',
      MANIFEST.content_scripts.length, 4);
    // 平台内容脚本条目的形状：matches 对、js 顺序对（platform-shell 必须在前）。
    const csText = JSON.stringify(MANIFEST.content_scripts);
    H.check('manifest: 有小红书内容脚本条目', csText.indexOf('xiaohongshu') >= 0, true);
    H.check('manifest: 有 X 内容脚本条目', csText.indexOf('content-x.js') >= 0, true);
    const xhsCs = MANIFEST.content_scripts.filter(c => JSON.stringify(c.matches).indexOf('xiaohongshu') >= 0)[0];
    const xCs = MANIFEST.content_scripts.filter(c => JSON.stringify(c.matches).indexOf('x.com') >= 0)[0];
    H.checkTrue('manifest: 小红书条目存在', !!xhsCs);
    H.checkTrue('manifest: X 条目存在', !!xCs);
    if (xhsCs) {
      H.check('manifest: 小红书 js 数组顺序（shell 在前，内容脚本在后）',
        xhsCs.js.join(','),
        'content/platform-shell.js,background/fill-rules.js,background/platform-adapters.js,content/content-xhs.js');
    }
    if (xCs) {
      H.check('manifest: X js 数组顺序（shell 在前，内容脚本在后）',
        xCs.js.join(','),
        'content/platform-shell.js,background/fill-rules.js,background/platform-adapters.js,content/content-x.js');
    }
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
