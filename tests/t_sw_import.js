// Service worker 的 mpImport 交接层回归。
//
// 为什么有这些测试：交接层原来把 chrome.tabs.query / chrome.tabs.sendMessage
// 直接写在文章页的 content script 里，权限一缺（manifest 无 "tabs"）或处在
// file:// 页（未授权文件访问）整条链就静默断裂——verify8 实测点导入毫无反应。
// 现在标签页操作全部收敛到 service worker，本文件锁住它的分支行为。
//
// 本轮的契约变化（重要）：导入**不再复用**已有的编辑器页，也**不再等待**
// 注入完成。handleImport 现在的唯一路径是：
//
//   1. 查 tabs —— 只为拿 token（微信后台的登录凭据）
//   2. chrome.tabs.create —— **总是新开一个编辑器标签页**
//   3. chrome.storage.local.set —— 写 pending，且带 targetTabId
//
// 两处关键细节必须被测试锁死：
//
//   ① **先 create 再 set**。chrome.storage.onChanged 是**广播**给所有标签页的。
//      如果先写 pending 再开标签页，页面上其它已打开的编辑器页会同时收到变更、
//      同时尝试消费——谁先 remove 键谁拿到内容。新开的那个页于是空无一物，
//      而内容可能进了用户看不到的旧页。所以顺序本身就是契约。
//
//   ② pending 带 targetTabId。只有 targetTabId 等于自己 tabId 的编辑器页才消费
//      这份产物，别的页一律忽略。
//
// 用 runUnitSafe 逐文件抽取 handler 源码再 eval，避免加载整个 service worker
// （它顶层就注册 chrome.runtime.onMessage，在 node 里会因 chrome 未定义而崩）。
//
// 本轮（多平台）新增两块覆盖：
//   · handleImport 的产物槽改由 platform-adapters.js 的 slotForDraft 统一给
//     （字段顺序/缺省与旧写法逐字一致，只多一个 platform），所以这里要 eval 平台
//     适配层、并锁「槽里带 platform + 字段序不变」；
//   · 平台路由（xhs/x 真实路由、未知平台仍 unsupported_platform）走整份 SW eval
//     的 importDraftFile 消息——它与宿主 draft 是同一条 handleDraft。
const fs = require('fs');
const { JSDOM } = require('jsdom');
const H = require('./harness.js');

const SRC = fs.readFileSync(__dirname + '/../plugin/background/service-worker.js', 'utf8');
// 规则引擎与平台适配层：SW 用 importScripts 加载，这里读源码 + eval 等效。
const RULES_SRC = fs.readFileSync(__dirname + '/../plugin/background/fill-rules.js', 'utf8');
const ADAPTERS_SRC = fs.readFileSync(__dirname + '/../plugin/background/platform-adapters.js', 'utf8');
// 平台契约的直接引用（跨模块断言用：槽形状、no_token 文案）。
const PA = require('../plugin/background/platform-adapters.js');

// 抽出 handler 源码，供 eval。
// handleImport 是 async 的，必须把 `async ` 前缀一起抽走，否则 await 会落到
// 非异步函数里直接 SyntaxError。截取用括号配对，不能用「找下一个注释」这种
// 标记法——那会切在收尾 '}' 之前，得到半截函数。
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
// 除 handleImport 外还要带上顶层的编辑器 URL 常量与两个取 token 的辅助函数——
// 排队分支要用它们开编辑器 tab，漏了会在那里抛 ReferenceError，然后被自己的
// try/catch 吞成 queue_failed，表现为「created 为 0」这种看不出根怪的失败。
const EDITOR_URL_SRC = (function () {
  const m = /const EDITOR_URL_BASE = '[^']*';/.exec(SRC);
  if (!m) throw new Error('EDITOR_URL_BASE not found in service-worker.js');
  return m[0];
})();

// 产物分槽用的键前缀（模块级 const）——pendingKeyFor 依赖它，
// 漏了会在 handleImport 里抛 ReferenceError。
const PENDING_SLOT_PREFIX_SRC = (function () {
  const m = /const PENDING_SLOT_PREFIX = '[^']*';/.exec(SRC);
  if (!m) throw new Error('PENDING_SLOT_PREFIX not found in service-worker.js');
  return m[0];
})();

// token 缓存的键（模块级 const）——rememberToken / cachedToken 依赖它，
// 漏了会在 buildEditorUrl 里抛 ReferenceError（rememberToken is not defined）。
const TOKEN_CACHE_KEY_SRC = (function () {
  const m = /const TOKEN_CACHE_KEY = '[^']*';/.exec(SRC);
  if (!m) throw new Error('TOKEN_CACHE_KEY not found in service-worker.js');
  return m[0];
})();

// 产物槽的存活期（模块级 const）——pruneStaleSlots 依赖它。
const SLOT_TTL_MS_SRC = (function () {
  const m = /const SLOT_TTL_MS = [^;]*;/.exec(SRC);
  if (!m) throw new Error('SLOT_TTL_MS not found in service-worker.js');
  return m[0];
})();

const HANDLER_SRC = [
  EDITOR_URL_SRC,
  PENDING_SLOT_PREFIX_SRC,
  TOKEN_CACHE_KEY_SRC,
  SLOT_TTL_MS_SRC,
  // 平台适配层（platform-adapters.js）：槽形状、平台路由、no_token 文案都在那里。
  // 它的顶层函数/常量与抽出来的 SW 函数在同一 IIFE 作用域里，直接互调。
  ADAPTERS_SRC,
  extractFn('extractToken'),
  // buildEditorUrl 取到 token 就缓存起来（rememberToken），取不到回退缓存
  // （cachedToken）——2026-11-08 修 no_token。两个 helper 漏抽都会抛
  // ReferenceError，而不是给出可读的失败。
  extractFn('rememberToken'),
  extractFn('cachedToken'),
  extractFn('buildEditorUrl'),
  extractFn('pendingKeyFor'),
  // 写槽前的过期/已死槽清理（配额保卫战）——handleImport 直接调它，
  // 漏抽会抛 ReferenceError 并被 handleImport 的 try/catch 吞成
  // queue_failed，表现为「created 为 0」这种看不出根怪的失败。
  extractFn('isPendingSlotKey'),
  extractFn('tabAlive'),
  extractFn('pruneStaleSlots'),
  extractFn('closeTabQuietly'),
  // normalizeImportOpts：mpImport 的 payload → handleImport 的 opts。
  // 抽它是因为 saveDraft 就是在这里从 payload 落到 opts 的（纯函数，
  // 不需要 chrome.*，单独断言最省事）。
  extractFn('normalizeImportOpts'),
  extractFn('handleImport')
].join('\n');

// 造一个带 chrome stub 的 jsdom window，把 handler 源码 eval 进去。
// opts.tabs 预设 tabs.query 的返回；opts.createThrow 让 tabs.create 抛错；
// opts.createTabId 预设新建标签页返回的 id（默认 99）。
//
// cap.calls 记录**调用顺序**（'query' / 'create' / 'set'）——顺序本身是契约
// （必须先 create 再 set），光看最终状态是断言不出来的。
function mk(opts) {
  opts = opts || {};
  // runScripts:'outside-only' 是必须的：否则 w.eval 不在 jsdom 窗口作用域里执行，
  // 里面的 chrome 解析不到我们挂的 stub（harness.js 的 makeDom 同样开这个选项）。
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'outside-only', url: 'https://mp.weixin.qq.com/'
  });
  const w = dom.window;
  const cap = { queried: [], sent: [], created: [], stored: [], calls: [], store: {} };
  w.__cap = cap;
  // fill-rules 也装进窗口：平台适配层按需取规则函数（SW 里由 importScripts 保证
  // 在同一作用域，这里用 eval 等效）。handleImport 自己不调规则，装了只为上下文完整。
  w.eval(RULES_SRC);
  w.chrome = {
    tabs: {
      query: (q) => {
        cap.queried.push(q);
        cap.calls.push('query');
        if (opts.queryThrow) return Promise.reject(new Error('query boom'));
        return Promise.resolve(opts.tabs || []);
      },
      // sendMessage 保留在 stub 里，但**期望永远不被调用**：新契约不再往
      // 任何已有页面发消息。留着它才能断言「确实没发」。
      sendMessage: (id, msg) => {
        cap.sent.push({ id: id, msg: msg });
        return Promise.resolve(opts.sendResp);
      },
      create: (o) => {
        cap.created.push(o);
        cap.calls.push('create');
        if (opts.createThrow) return Promise.reject(new Error('create boom'));
        return Promise.resolve({ id: opts.createTabId == null ? 99 : opts.createTabId });
      }
    },
    storage: {
      local: {
        // token 缓存（mp_injector_token）是 buildEditorUrl 的**副作用**：
        // 每次从标签页取到 token 都写一次。它不是产物槽写入，所以 cap.calls
        // 里标成 'set-token'，与排队写入的 'set' 区分开——顺序契约
        // （先 create 再 set）说的是产物槽那一笔。
        get: (k) => {
          if (k === null || k === undefined) return Promise.resolve(Object.assign({}, cap.store));
          const o = {};
          if (k in cap.store) o[k] = cap.store[k];
          return Promise.resolve(o);
        },
        set: (o) => {
          const isPending = Object.keys(o).some(k => k.indexOf('mp_injector_pending') === 0);
          cap.stored.push(o);
          cap.calls.push(isPending ? 'set' : 'set-token');
          Object.keys(o).forEach((k) => { cap.store[k] = o[k]; });
          return Promise.resolve();
        }
      }
    }
  };
  const evalResult = w.eval(['(function () {', HANDLER_SRC,
    'return { handleImport: handleImport,',
    '         normalizeImportOpts: normalizeImportOpts,',
    '         extractToken: extractToken, buildEditorUrl: buildEditorUrl,',
    '         pendingKeyFor: pendingKeyFor };', '})()'].join('\n'));
  return { w: w, h: evalResult, cap: cap };
}

// 单独 eval **整个** service worker，只为测 chrome.runtime.onMessage 里的
// whoAmI 分支，以及（多平台之后）平台路由分支。
//
// 为什么要整个文件：whoAmI / importDraftFile 都是监听器里的 if 分支，抽不出来——
// 它们不是独立函数。整个文件在 node 里直接 require 会崩（顶层就调
// chrome.runtime.onMessage.addListener），但放进 jsdom 并挂好 chrome stub 就没问题。
//
// importScripts 用垫片把 fill-rules 与 platform-adapters eval 进**同一窗口**
// （与真机 SW 的 importScripts 同作用域等效，t_sw_draft.js 同款）——少了这个，
// handleDraft 一上来就 ReferenceError，路由分支根本没跑到。
function mkWhole(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'outside-only', url: 'https://mp.weixin.qq.com/'
  });
  const w = dom.window;
  const listeners = [];
  // 外部入口（onMessageExternal）单列一个账本：它的消息来自**网页**而不是扩展
  // 内部，白名单闸门与响应契约都和 onMessage 不同，测试里必须能分开驱动。
  const externalListeners = [];
  const cap = {
    created: [], stored: [], store: {}, removed: [], badges: [],
    importScripts: [], sent: [], queried: [], executed: []
  };
  w.__cap = cap;
  w.importScripts = function (p) {
    cap.importScripts.push(p);
    const s = String(p);
    if (s.indexOf('fill-rules') >= 0) w.eval(RULES_SRC);
    if (s.indexOf('platform-adapters') >= 0) w.eval(ADAPTERS_SRC);
  };
  w.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onMessageExternal: { addListener: (fn) => externalListeners.push(fn) },
      // 宿主未注册：connectNative 抛错——SW 顶层启动必须自己兜住（不能崩）。
      connectNative: function () { throw new Error('no native host in unit test'); },
      lastError: null
    },
    tabs: {
      query: (q) => { cap.queried.push(q); return Promise.resolve(opts.tabs || []); },
      get: (id) => Promise.resolve(opts.deadTabs ? null : { id: id }),
      create: (o) => { cap.created.push(o); return Promise.resolve({ id: 1 }); }
    },
    // 外部入口的红线断言用：投递全程一次都不该往页面里执行脚本。
    scripting: { executeScript: (o) => { cap.executed.push(o); return Promise.resolve([]); } },
    action: { setBadgeText: (o) => { cap.badges.push(o && o.text); } },
    storage: {
      local: {
        get: (k) => {
          if (k === null || k === undefined) return Promise.resolve(Object.assign({}, cap.store));
          const o = {};
          if (k in cap.store) o[k] = cap.store[k];
          return Promise.resolve(o);
        },
        set: (o) => {
          cap.stored.push(o);
          Object.keys(o).forEach((k) => { cap.store[k] = o[k]; });
          return Promise.resolve();
        },
        remove: (k) => { cap.removed.push(k); return Promise.resolve(); }
      },
      onChanged: { addListener: () => {} }
    }
  };
  w.eval(SRC);
  return { w: w, listeners: listeners, externalListeners: externalListeners, cap: cap };
}

const EDITOR_TAB = { id: 7, url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&token=111222' };
const HOME_TAB = { id: 3, url: 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=522370588' };
const HTML = '<p>正文</p><mp-style-type data-value="10000"></mp-style-type>';

// 安全读取：实现一旦回归（没开标签页 / 没写 pending），直接读字段会抛
// TypeError 把整个测试文件带崩，输出变成一段堆栈而不是可读的失败清单。
// 这里统一兜底成空值，让断言正常地红。
// 从 storage 里取出产物。
//
// 产物现在**按目标标签页分槽**存（键是 `mp_injector_pending:<tabId>`），
// 所以不能按固定键名找，得找出那个值里带 html 的槽位。
//
// 注意：storage 里还有别的写入（token 缓存 mp_injector_token），
// 所以要**扫全部写入**，不能只看第一条。
function pendingOf(cap) {
  for (const obj of cap.stored) {
    if (obj.mp_injector_pending) return obj.mp_injector_pending;
    for (const k of Object.keys(obj)) {
      if (k.indexOf('mp_injector_pending') === 0 && obj[k] && obj[k].html) return obj[k];
    }
  }
  return {};
}

// 产物槽的写入次数（数「写了几个槽」，而不是 storage 总写入次数）。
function pendingWriteCount(cap) {
  let n = 0;
  for (const obj of cap.stored) {
    if (Object.keys(obj).some(k => k.indexOf('mp_injector_pending') === 0)) n++;
  }
  return n;
}

// 产物在 storage 里的键名（用来断言分槽）。
function pendingKeyOf(cap) {
  for (const obj of cap.stored) {
    for (const k of Object.keys(obj)) {
      if (k.indexOf('mp_injector_pending') === 0 && obj[k] && obj[k].html) return k;
    }
  }
  return '';
}
function createdUrl(cap, i) {
  return ((cap.created[i] || {}).url) || '';
}

// 冲刷微任务：走消息监听器（importDraftFile）的回执是异步的，断言前先把 Promise
// 链跑完（t_sw_draft.js 同款）。
const flush = () => new Promise((r) => setTimeout(r, 0));

// 走 importDraftFile 消息发一份稿件（与宿主转来的 draft 是同一条 handleDraft，
// 不需要另起一条路由），回执由 callback 收。
function routeDraft(listeners, payload) {
  return new Promise((resolve) => {
    listeners[0]({ type: 'importDraftFile', payload: payload }, {}, (r) => { resolve(r); });
  });
}

// 外部入口的两个纯函数：从**整份 SW** 的窗口作用域里取。
//
// 之所以能单独打（不用抽源码、不用装 chrome 桩）：它们不碰 chrome、不碰 DOM、
// 不读时钟——SW 顶层函数声明即窗口全局，与 importScripts 加载的
// fill-rules / platform-adapters 同作用域。
// utf8ByteLength 同理，③-13 要造一个「恰好等于上限」的 payload。
const __probe = mkWhole({ tabs: [EDITOR_TAB] });
const w_isExternalOriginAllowed = __probe.w.eval('isExternalOriginAllowed');
const w_normalizeExternalOriginInput = __probe.w.eval('normalizeExternalOriginInput');
const utf8ByteLength = __probe.w.eval('utf8ByteLength');

(async () => {
  // ── 1. 正常路径：新开编辑器页 → 写 pending → 报 queued ──
  //
  // 关键点：reason 恒为 queued。内容是**异步自动注入**的，SW 不等注入完成就
  // 返回了（等了也没意义——新页的正文区要好几秒才渲染出来）。
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB] });
    const r = await h.handleImport({ html: HTML, title: '标题' });
    H.check('import: ok', r.ok, true);
    H.check('import: reason 恒为 queued', r.reason, 'queued');
    H.check('import: 查询过 mp 标签页', cap.queried.length, 1);
    H.checkContains('import: query url is mp.weixin', cap.queried[0].url, 'mp.weixin.qq.com');
    H.check('import: 只查一次（只为了拿 token）', cap.calls.filter(c => c === 'query').length, 1);
    H.check('import: 新建了恰好一个标签页', cap.created.length, 1);
    H.checkContains('import: 新页 URL 是 v2 编辑器', createdUrl(cap, 0), 'appmsg_edit_v2');
    H.checkContains('import: 新页 URL 带 token', createdUrl(cap, 0), 'token=111222');
    H.check('import: 没有往任何已有页发消息', cap.sent.length, 0);
    H.check('import: 写了一次 pending', pendingWriteCount(cap), 1);
    // 后面几条要读 pending 的字段，所以先兜住「没写」的情况——否则实现一旦
    // 回归，这里会抛 TypeError，测试直接崩掉而不是报出可读的失败。
    const pending = pendingOf(cap);
    H.check('import: pending 存在', !!pending.html, true);
    H.check('import: pending html', pending.html, HTML);
    H.check('import: pending title', pending.title, '标题');
    H.check('import: pending autoInject', pending.autoInject, true);
    H.check('import: pending targetTabId 等于新建页的 id', pending.targetTabId, 99);
    // 多平台：槽里必须带 platform（xhs/x 的内容脚本靠它识别；wechat 缺省视为
    // wechat，兼容旧槽）。字段顺序/缺省与旧写法逐字一致，只多这一个键。
    H.check('import: pending 带 platform=wechat', pending.platform, 'wechat');
    H.check('import: 槽字段顺序与 slotForDraft 契约一致',
      Object.keys(pending).join(','),
      'platform,html,title,autoInject,draft,saveDraft,draftId,targetTabId,writtenAt,plan');
    H.check('import: writtenAt 仍在（pruneStaleSlots 的清理依据）',
      typeof pending.writtenAt, 'number');
    H.checkContains('import: detail 说明新开了标签页', r.detail, '已打开新的编辑器标签页');
    H.checkContains('import: detail 说明内容会自动注入', r.detail, '自动注入');
    H.checkNotContains('import: 拿到 token 时不提重新登录', r.detail, '重新登录');
  }

  // ── 1-b. saveDraft 透传 ──
  //
  // 网页自动按钮入口（bridge.js）发的 payload 里 saveDraft:true 是写死的，
  // 它经 SW 的 normalizeImportOpts 落成 opts，再写进产物槽。槽里少了这个字段，
  // content 侧就不知道该点「保存为草稿」——而用户看到的是「一键发布只填了正文」。
  //
  // 另一半同样要钉死：**不传** opts 时槽里不该有 saveDraft:true。
  // popup 快速导入、Agent 稿件这些旧调用方是零感知的——它们点的不是「发布」，
  // 没理由被顺手存成草稿。
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB] });
    const r = await h.handleImport(
      { html: HTML, title: '一键发布' },
      h.normalizeImportOpts({ html: HTML, title: '一键发布', saveDraft: true }));
    H.check('saveDraft: ok', r.ok, true);
    H.check('saveDraft: 槽里带着 saveDraft', pendingOf(cap).saveDraft, true);
    H.check('saveDraft: 不影响正文与标题',
      [pendingOf(cap).html, pendingOf(cap).title], [HTML, '一键发布']);
  }
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB] });
    await h.handleImport({ html: HTML, title: '普通导入' });
    H.check('saveDraft: 不传 opts 时槽里没有 saveDraft',
      pendingOf(cap).saveDraft, false);
    H.check('saveDraft: 旧调用方的 autoInject 仍是 true',
      pendingOf(cap).autoInject, true);
    H.check('saveDraft: 旧调用方的 draft 仍是 false',
      pendingOf(cap).draft, false);
  }

  // ── 2. 不复用已有的编辑器页 ──
  //
  // 用户明确要求「不要动我正在用的编辑器」。而且复用还会踩那个广播的坑：
  // 产物会进到旧页，新页空着。所以即便已经有一个编辑器页开着，也**必须**
  // 新开一个，产物只投递给新开的那一个。
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB, HOME_TAB] });
    const r = await h.handleImport({ html: HTML, title: '新文章' });
    H.check('reuse: ok', r.ok, true);
    H.check('reuse: 仍然新开一个标签页', cap.created.length, 1);
    H.check('reuse: 没有往已有编辑器页发消息', cap.sent.length, 0);
    H.check('reuse: pending 指向新开的页，不是旧的',
      pendingOf(cap).targetTabId, 99);
    H.check('reuse: 已开着的编辑器页 id 不是目标',
      (pendingOf(cap).targetTabId === EDITOR_TAB.id), false);
  }

  // ── 3. token 来源 ──
  //
  // token 少了，微信会跳「请重新登录」，正文区永远不渲染——插件就永远等不到
  // 编辑器。所以 token 必须在**任意**已打开的 mp.weixin.qq.com 页面上找，
  // 并且优先用编辑器页的那个（它带 type=10/77，与我们打开的目标一致）。
  {
    // 3-a. 从编辑器页取
    const { h } = mk({ tabs: [EDITOR_TAB] });
    H.check('token: 从编辑器页取', h.extractToken([EDITOR_TAB]), '111222');
    // buildEditorUrl 是 async（2026-11-08 加了 token 缓存：要 await
    // cachedToken 才能回退），所以这里必须 await——不 await 拿到的是
    // Promise，checkContains 只会看到 '[object Promise]'。
    H.checkContains('token: buildEditorUrl 用编辑器页的 token',
      await h.buildEditorUrl([EDITOR_TAB]), 'token=111222');
  }
  {
    // 3-b. 从后台主页取（编辑器没开着）
    const { h } = mk({ tabs: [HOME_TAB] });
    H.check('token: 从后台主页取', h.extractToken([HOME_TAB]), '522370588');
    H.checkContains('token: buildEditorUrl 用主页的 token',
      await h.buildEditorUrl([HOME_TAB]), 'token=522370588');
  }
  {
    // 3-c. 多个 mp 页时优先编辑器页的
    const HOME = { id: 1, url: 'https://mp.weixin.qq.com/cgi-bin/home?token=HOME_TOKEN' };
    const ED = { id: 2, url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&token=EDITOR_TOKEN' };
    const { h } = mk({ tabs: [HOME, ED] });
    H.check('token: 多个 mp 页时优先编辑器页', h.extractToken([HOME, ED]), 'EDITOR_TOKEN');
    // 反过来（编辑器在前）也要拿编辑器那个
    H.check('token: 顺序不影响优先级', h.extractToken([ED, HOME]), 'EDITOR_TOKEN');
  }
  {
    // 3-d. 端到端：只有主页开着 → 新开的编辑器页也要带 token
    const { h, cap } = mk({ tabs: [HOME_TAB] });
    const r = await h.handleImport({ html: HTML, title: '一键注入' });
    H.check('token: ok', r.ok, true);
    H.check('token: reason queued', r.reason, 'queued');
    H.check('token: 新建一个编辑器页', cap.created.length, 1);
    H.checkContains('token: 新页 URL 带 token', createdUrl(cap, 0), 'token=522370588');
    H.checkContains('token: 新页 URL 是 v2 编辑器', createdUrl(cap, 0), 'appmsg_edit_v2');
    H.checkContains('token: 新页 URL 带 lang', createdUrl(cap, 0), 'lang=zh_CN');
    H.check('token: pending 排队等待自动注入',
      pendingOf(cap).autoInject, true);
    H.checkNotContains('token: 拿到 token 时不提重新登录', r.detail, '重新登录');
  }

  // ── 3-e. token 缓存：取到就存起来，取不到回退缓存 ──
  //
  // 2026-11-08 修 no_token：把公众号后台的标签页都关掉之后再导入就报
  // no_token（token 只从「已打开的标签页 URL」里取，一个都没开就取不到）。
  // 修法是每次取到 token 就缓存进 storage；下次取不到时回退缓存。
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB] });
    await h.buildEditorUrl([EDITOR_TAB]);
    H.check('token 缓存: 取到 token 就写进 storage', cap.store.mp_injector_token, '111222');
  }
  {
    const { h, cap } = mk({ tabs: [] });
    cap.store.mp_injector_token = 'CACHED_TOKEN';
    H.checkContains('token 缓存: 取不到时回退缓存里的 token',
      await h.buildEditorUrl([]), 'token=CACHED_TOKEN');
  }
  {
    const { h } = mk({ tabs: [] });
    H.checkNotContains('token 缓存: 缓存里也没有时 URL 不带 token',
      await h.buildEditorUrl([]), 'token=');
  }

  // ── 4. 拿不到 token → **不开编辑器**，明确要求先登录 ──
  //
  // 没有 token 的编辑器页会被微信判成未登录，跳「请重新登录」，正文区永远
  // 不渲染——开了也只会让用户看到一个登录页，还以为插件坏了。
  //
  // 所以现在**不开页**，直接返回 no_token，让用户先登录、先打开一次后台。
  // 这也避免了「假装 queued 成功，用户却等不到内容」。
  {
    const NO_TOKEN = { id: 4, url: 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index' };
    const { h, cap } = mk({ tabs: [NO_TOKEN] });
    H.check('token: 取不到时返回空串', h.extractToken([NO_TOKEN]), '');
    const r = await h.handleImport({ html: HTML, title: '无 token' });
    H.check('token: 不开编辑器页', cap.created.length, 0);
    H.check('token: 不写 pending', pendingWriteCount(cap), 0);
    H.checkContains('token: detail 提示先登录', r.detail, '登录');
    // 文案现在由平台适配层给（NO_TOKEN_DETAIL，一份来源两个调用方）——逐字未变
    H.check('token: detail 与适配层 NO_TOKEN_DETAIL 一致', r.detail, PA.NO_TOKEN_DETAIL);
    H.check('token: 原因不是 ok', r.ok, false);
    H.check('token: reason 是 no_token', r.reason, 'no_token');
  }
  {
    // 完全没有 mp 标签页 → 同样没有 token
    const { h } = mk({ tabs: [] });
    H.check('token: 没有标签页时为空', h.extractToken([]), '');
    H.check('token: 非数组入参也为空', h.extractToken(null), '');
  }

  // ── 5. 调用顺序：必须先 create 再 set ──
  //
  // 这是本轮最容易回归的一条。storage.onChanged 是广播：先写 pending 再开
  // 标签页的话，页面上**其它**已打开的编辑器页会同时收到变更、同时尝试消费，
  // 谁先 remove 键谁拿到内容。新开的页于是空着，内容却进了用户看不到的旧页。
  //
  // 所以这里断言的是**调用顺序**本身（cap.calls 里 create 的下标 < set 的
  // 下标），而不是只看最终状态——只看最终状态的话，两种顺序长得一模一样。
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB] });
    await h.handleImport({ html: HTML, title: '顺序' });
    // cap.calls 里 'set' = 产物槽的写入，'set-token' = token 缓存的写入
    // （buildEditorUrl 的副作用，见 mk() 的 storage stub）。顺序契约说的是
    // 产物槽那一笔，所以先把 token 缓存那笔剔掉再看序列。
    const seq = cap.calls.filter(c => c !== 'set-token');
    H.check('order: 调过 query/create/set', seq.join(','), 'query,create,set');
    H.checkTrue('order: create 早于 set', cap.calls.indexOf('create') < cap.calls.indexOf('set'));
    H.check('order: create 只调一次', cap.calls.filter(c => c === 'create').length, 1);
    H.check('order: set 只调一次', cap.calls.filter(c => c === 'set').length, 1);
    // token 缓存那笔另算：它发生在 query 之后、create 之前，不影响契约。
    H.check('order: token 缓存单独记一笔（buildEditorUrl 的副作用）',
      cap.calls.filter(c => c === 'set-token').length, 1);
  }
  {
    // 顺序反了的话，内容会被旧页抢走——这里用一个「先写后开」的对照 stub
    // 证明 cap.calls 确实能区分出顺序（否则上面的断言是空的）。
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
      runScripts: 'outside-only', url: 'https://mp.weixin.qq.com/'
    });
    const w = dom.window;
    const calls = [];
    w.chrome = {
      tabs: {
        query: () => Promise.resolve([EDITOR_TAB]),
        create: () => { calls.push('create'); return Promise.resolve({ id: 99 }); }
      },
      storage: { local: { set: () => { calls.push('set'); return Promise.resolve(); } } }
    };
    // 反序版：先写 pending，再开标签页
    await (async () => {
      await w.chrome.storage.local.set({ mp_injector_pending: {} });
      await w.chrome.tabs.create({ url: 'x' });
    })();
    H.check('order: 反序的调用序列确实是 set,create（说明顺序可被区分）', calls.join(','), 'set,create');
  }

  // ── 6. tabs.create 抛错 → queue_failed ──
  //
  // 注意 pending 也不会被写：create 失败时根本没有目标标签页，写了也没人收。
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB], createThrow: true });
    const r = await h.handleImport({ html: HTML, title: 't' });
    H.check('create_fail: not ok', r.ok, false);
    H.check('create_fail: reason', r.reason, 'queue_failed');
    H.checkContains('create_fail: detail 带错误信息', r.detail, 'create boom');
    H.check('create_fail: 没有写 pending', pendingWriteCount(cap), 0);
  }

  // ── 7. tabs.query 抛错 → query_failed ──
  //
  // 查 tabs 只是为了拿 token，失败了就没法开带凭据的编辑器页，所以这里明确
  // 失败而不是静默开一个没 token 的页（那会跳登录页，用户一脸懵）。
  {
    const { h, cap } = mk({ queryThrow: true });
    const r = await h.handleImport({ html: HTML, title: 't' });
    H.check('query_fail: not ok', r.ok, false);
    H.check('query_fail: reason', r.reason, 'query_failed');
    H.checkContains('query_fail: detail has error text', r.detail, 'query boom');
    H.check('query_fail: 没有开标签页', cap.created.length, 0);
    H.check('query_fail: 没有写 pending', pendingWriteCount(cap), 0);
  }

  // ── 8. 空 html → 拒绝，不开页不写 pending ──
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB] });
    const r = await h.handleImport({ html: '', title: 't' });
    H.check('empty: not ok', r.ok, false);
    H.check('empty: reason', r.reason, 'empty');
    H.check('empty: nothing created', cap.created.length, 0);
    H.check('empty: nothing stored', cap.stored.length, 0);
    H.check('empty: 没有查询标签页', cap.queried.length, 0);
  }

  // ── 9. title 缺省 → 空串而非 undefined ──
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB] });
    await h.handleImport({ html: HTML });
    H.check('no_title: title is empty string', pendingOf(cap).title, '');
  }

  // ── 10. targetTabId 取自 create 的返回值，不是写死的 ──
  {
    const { h, cap } = mk({ tabs: [EDITOR_TAB], createTabId: 4242 });
    await h.handleImport({ html: HTML, title: 't' });
    H.check('target: pending.targetTabId 用的是 create 返回的 id',
      pendingOf(cap).targetTabId, 4242);
  }

  // ── 11. 旧的复用逻辑已经删除 ──
  //
  // pickEditorTab（找已有编辑器页）和 retryInject（轮询重试注入）都不该再
  // 存在：新契约里不用已有页，注入也不用 SW 轮询（等的是新页的 content
  // script 挂上，由 storage 广播自己完成）。
  {
    H.checkNotContains('legacy: pickEditorTab 已删除', SRC, 'function pickEditorTab');
    H.checkNotContains('legacy: retryInject 已删除', SRC, 'function retryInject');
  }

  // ── 12. whoAmI：content script 问「我的标签页 id 是多少」 ──
  //
  // content script 自己拿不到 tabId（manifest 没这个权限），但发消息给
  // service worker 时 sender.tab.id 就是它的标签页 id。产物带 targetTabId 之后，
  // 只有「targetTabId == 我的 id」的那个编辑器页才会消费。
  {
    const { listeners } = mkWhole();
    H.check('whoAmI: 监听器注册成功', listeners.length >= 1, true);
    const fn = listeners[0];
    let resp = null;
    const ret = fn({ type: 'whoAmI' }, { tab: { id: 42 } }, (r) => { resp = r; });
    H.check('whoAmI: 回了 tabId', resp && resp.tabId, 42);
    H.check('whoAmI: 返回 true（走异步回执通道）', ret, true);
  }
  {
    // 拿不到 tab 的极端情况（比如别的扩展页发来的）不能崩，返回 null 即可
    const { listeners } = mkWhole();
    let resp = null;
    listeners[0]({ type: 'whoAmI' }, {}, (r) => { resp = r; });
    H.check('whoAmI: 没有 sender.tab 时返回 null', resp && resp.tabId, null);
  }
  {
    // 源码层面再锁一次：whoAmI 分支必须读 sender.tab.id，
    // 否则产物会被所有编辑器页抢（广播的老问题重现）。
    H.checkContains('whoAmI: 源码读的是 sender.tab.id', SRC, 'sender.tab.id');
  }

  // ── 13. 平台路由：xhs / x 走真实路由，未知平台仍 unsupported_platform ──
  //
  // 入口用 importDraftFile 消息（popup 拖拽兜底）——它与宿主转来的 draft 走同一条
  // handleDraft，平台分支只有一处。整份 SW eval + importScripts 垫片（fill-rules 与
  // platform-adapters 都装进同一窗口，与真机同作用域等效）。
  //
  // 微信那条链路的断言（上面 1~12 全部）一条都没改——这里只新增平台分支。
  {
    const { cap, listeners } = mkWhole({ tabs: [EDITOR_TAB] });
    const r = await routeDraft(listeners, {
      version: 2, platform: 'xhs', id: 'r1',
      title: '小红书标题', html: '<h1>小红书标题</h1><p>#甲 正文</p>'
    });
    H.check('route xhs: ok', r && r.ok, true);
    H.check('route xhs: reason queued', r && r.reason, 'queued');
    H.check('route xhs: 不再返回 unsupported_platform',
      r && r.reason === 'unsupported_platform', false);
    H.check('route xhs: 开的是小红书发布页', createdUrl(cap, 0),
      'https://creator.xiaohongshu.com/publish/publish?target=image');
    const slot = pendingOf(cap);
    H.check('route xhs: 槽里带 platform', slot.platform, 'xhs');
    H.check('route xhs: 标题进槽', slot.title, '小红书标题');
    H.check('route xhs: 正文是剥好的纯文本', slot.html, '小红书标题\n#甲 正文');
    H.check('route xhs: draft 标志', slot.draft, true);
    H.check('route xhs: autoInject 默认自动填入', slot.autoInject, true);
    H.check('route xhs: 分槽键带 targetTabId', pendingKeyOf(cap), 'mp_injector_pending:1');
    H.check('route xhs: plan 透传（预览卡用）', !!(slot.plan && slot.plan.tags),
      true);
  }
  {
    // X：没有独立标题字段 → 标题为空、正文是纯文本；开的是**带正文的 Web Intent 页**
    // （2026-11-15 真机返工：程序化写入 DraftJS 不可靠，改由 X 自己的代码预填）
    const { cap, listeners } = mkWhole({ tabs: [EDITOR_TAB] });
    const r = await routeDraft(listeners, {
      version: 2, platform: 'x', id: 'r2', title: '钩子', html: '<p>正文</p>'
    });
    H.check('route x: ok', r && r.ok, true);
    H.check('route x: 开的是 X 的 Web Intent 页（正文由 X 自己预填）',
      createdUrl(cap, 0), 'https://x.com/intent/post?text=' + encodeURIComponent('钩子\n\n正文'));
    const slot = pendingOf(cap);
    H.check('route x: 槽里带 platform', slot.platform, 'x');
    H.check('route x: 平台无标题字段 → 标题为空', slot.title, '');
    H.check('route x: 显式标题折进正文首行', slot.html, '钩子\n\n正文');
  }
  {
    // 别名同样路由（平台归一在适配层）
    const { cap, listeners } = mkWhole({ tabs: [EDITOR_TAB] });
    const r = await routeDraft(listeners, {
      version: 2, platform: 'rednote', id: 'r3', html: '<p>正文</p>'
    });
    H.check('route alias: rednote → 小红书', pendingOf(cap).platform, 'xhs');
    H.check('route alias: ok', r && r.ok, true);
  }
  {
    // 未知平台：仍明确拒绝（reason 不变），不开页、不建槽
    const { cap, listeners } = mkWhole({ tabs: [EDITOR_TAB] });
    const r = await routeDraft(listeners, {
      version: 2, platform: 'douyin', id: 'r4', html: '<p>正文</p>'
    });
    H.check('route unknown: not ok', r && r.ok, false);
    H.check('route unknown: reason 仍是 unsupported_platform', r && r.reason, 'unsupported_platform');
    H.checkContains('route unknown: detail 带上传的值', r && r.detail, 'douyin');
    H.check('route unknown: 不开页', cap.created.length, 0);
    H.check('route unknown: 不建槽', pendingWriteCount(cap), 0);
    H.checkTrue('route unknown: 写失败台账', !!cap.store['mp_injector_failed']);
    H.check('route unknown: badge !', cap.badges[cap.badges.length - 1], '!');
  }
  {
    // 微信链路：平台字段加上了，路由目标一个字没变（还是带 token 的编辑器页）
    const { cap, listeners } = mkWhole({ tabs: [EDITOR_TAB] });
    const r = await routeDraft(listeners, {
      version: 2, platform: 'wechat', id: 'r5', html: '<p>正文</p>'
    });
    H.check('route wechat: ok', r && r.ok, true);
    H.checkContains('route wechat: 仍开 mp 编辑器页', createdUrl(cap, 0), 'appmsg_edit_v2');
    H.checkContains('route wechat: 仍带 token', createdUrl(cap, 0), 'token=111222');
    H.check('route wechat: 槽里带 platform=wechat', pendingOf(cap).platform, 'wechat');
    // mp 别名也走微信（旧的 'mp' 写法不被打破）
    const { cap: cap2, listeners: l2 } = mkWhole({ tabs: [EDITOR_TAB] });
    await routeDraft(l2, { version: 2, platform: 'mp', id: 'r6', html: '<p>正文</p>' });
    H.checkContains('route wechat: mp 别名也开 mp 编辑器页', createdUrl(cap2, 0), 'appmsg_edit_v2');
    H.check('route wechat: mp 别名槽里 platform=wechat', pendingOf(cap2).platform, 'wechat');
  }
  {
    // 启动时两个模块都 importScripts（fill-rules 在前，顺序不变）
    const { cap } = mkWhole({ tabs: [EDITOR_TAB] });
    H.check('startup: importScripts 顺序',
      cap.importScripts.join(','), 'fill-rules.js,platform-adapters.js');
  }

  // ══════════════════════════════════════════════════════
  // 第三方网页调起入口（externally_connectable → onMessageExternal）
  //
  // 这条入口把「任意网页」变成第五个稿件来源（前四个：spool 文件 / native
  // messaging 宿主 / bridge.js 网页按钮 / popup 拖拽）。它的全部安全性压在
  // 一个运行时白名单上，所以这里分三层守：
  //   ① isExternalOriginAllowed 纯函数（白名单匹配，含通配的绕过用例）；
  //   ② normalizeExternalOriginInput 纯函数（popup 输入规范化）；
  //   ③ 整份 SW 的 onMessageExternal 监听（闸门顺序 + 响应契约 + 路由复用）。
  // 真浏览器那一半由 tests/e2e/verify25.js 守（真的从网页发消息）。
  // ══════════════════════════════════════════════════════

  // 两个纯函数从**整份 SW** 的窗口作用域里取（SW 顶层函数声明即全局，
  // 与 importScripts 加载的 fill-rules / platform-adapters 同作用域）。
  // 之所以能单独打：它们不碰 chrome、不碰 DOM、不读时钟。
  const isExternalOriginAllowed = w_isExternalOriginAllowed;
  const normalizeExternalOriginInput = w_normalizeExternalOriginInput;

  // ── ① 白名单匹配：默认拒绝 + 通配的绕过用例 ──
  console.log('--- 外部入口：白名单匹配 ---');
  {
    H.check('allow: 空名单 = 拒绝一切（默认拒绝）',
      isExternalOriginAllowed('https://tool.example.com', []), false);
    H.check('allow: 键不存在（undefined）= 拒绝一切',
      isExternalOriginAllowed('https://tool.example.com', undefined), false);
    H.check('allow: 白名单不是数组 = 拒绝一切',
      isExternalOriginAllowed('https://tool.example.com', 'https://tool.example.com'), false);
    H.check('allow: 精确 origin 命中',
      isExternalOriginAllowed('https://tool.example.com', ['https://tool.example.com']), true);
    H.check('allow: 精确 origin 不命中别的站',
      isExternalOriginAllowed('https://evil.com', ['https://tool.example.com']), false);
    // 端口归一：443/80 是 scheme 的默认端口，与不写端口同一条
    H.check('allow: https 默认端口 443 与不写端口同条',
      isExternalOriginAllowed('https://tool.example.com:443', ['https://tool.example.com']), true);
    H.check('allow: http 默认端口 80 与不写端口同条',
      isExternalOriginAllowed('http://tool.example.com:80', ['http://tool.example.com']), true);
    // 非默认端口**不**被精确条目放过（要放过得显式写端口）
    H.check('allow: 非默认端口不被无端口条目放过',
      isExternalOriginAllowed('https://tool.example.com:8443', ['https://tool.example.com']), false);
    H.check('allow: 显式写了非默认端口就按端口比',
      isExternalOriginAllowed('https://tool.example.com:8443', ['https://tool.example.com:8443']), true);
    // scheme 也要比：同域不同协议是不同 origin
    H.check('allow: scheme 不同不算同一条',
      isExternalOriginAllowed('http://tool.example.com', ['https://tool.example.com']), false);
    // 大小写：host 由 URL 归一成小写，条目也先转小写
    H.check('allow: origin 大写 host 也命中',
      isExternalOriginAllowed('https://TOOL.EXAMPLE.COM', ['https://tool.example.com']), true);
    H.check('allow: 条目大写也命中',
      isExternalOriginAllowed('https://tool.example.com', ['HTTPS://TOOL.EXAMPLE.COM']), true);

    // ── 域名通配 ──
    H.check('wild: 子域命中',
      isExternalOriginAllowed('https://a.example.com', ['*.example.com']), true);
    H.check('wild: 多级子域命中',
      isExternalOriginAllowed('https://a.b.example.com', ['*.example.com']), true);
    H.check('wild: 任意端口命中',
      isExternalOriginAllowed('https://a.example.com:8443', ['*.example.com']), true);
    H.check('wild: http 也命中（通配不分协议）',
      isExternalOriginAllowed('http://a.example.com', ['*.example.com']), true);
    // 裸域不命中：要放开 example.com 本身得再加一条精确 origin。
    // 这是有意的保守默认（宁可让用户多写一条，也不要「以为放开了其实没有」）。
    H.check('wild: 裸域不命中',
      isExternalOriginAllowed('https://example.com', ['*.example.com']), false);

    // ── 通配的绕过用例（规格点名要防的四个 + 顺带的几个）──
    H.check('wild: https://example.com.evil.com 拒绝',
      isExternalOriginAllowed('https://example.com.evil.com', ['*.example.com']), false);
    H.check('wild: https://evil.com/?x=example.com 拒绝',
      isExternalOriginAllowed('https://evil.com/?x=example.com', ['*.example.com']), false);
    H.check('wild: https://evil.com#example.com 拒绝',
      isExternalOriginAllowed('https://evil.com#example.com', ['*.example.com']), false);
    H.check('wild: https://user@example.com.evil.com 拒绝',
      isExternalOriginAllowed('https://user@example.com.evil.com', ['*.example.com']), false);
    H.check('wild: 尾段不同的后缀（example.com.evil.com  vs *.com.evil.com 之外的形状）拒绝',
      isExternalOriginAllowed('https://notexample.com', ['*.example.com']), false);
    H.check('wild: 整段比对——evil.example.com.attacker.net 拒绝',
      isExternalOriginAllowed('https://evil.example.com.attacker.net', ['*.example.com']), false);
    H.check('wild: 解析不成 origin 的串一律拒绝',
      isExternalOriginAllowed('not a url', ['*.example.com']), false);

    // ── 白名单里的脏条目不许变成后门 ──
    const dirty = [
      'javascript:alert(1)', '', '   ', null, 42, {}, '*.com', '*.', '*.*.com',
      'https://a.example.com/path', 'https://a.example.com?x=1', 'https://a.example.com#f',
      'https://user@a.example.com', 'ftp://a.example.com', 'a.example.com'
    ];
    H.check('allow: 白名单里全是脏条目时拒绝',
      isExternalOriginAllowed('https://a.example.com', dirty), false);
    H.check('allow: 脏条目不影响后面的合法条目',
      isExternalOriginAllowed('https://a.example.com',
        dirty.concat(['*.example.com'])), true);
    H.check('allow: 多条里命中第二条',
      isExternalOriginAllowed('https://b.other.org',
        ['*.example.com', 'https://b.other.org']), true);
    H.check('allow: 条目前后空白被吃掉',
      isExternalOriginAllowed('https://tool.example.com', ['  https://tool.example.com  ']), true);
  }

  // ── ② popup 输入规范化 ──
  console.log('--- 外部入口：输入规范化 ---');
  {
    const norm = (raw) => normalizeExternalOriginInput(raw);
    H.check('norm: 精确 origin 原样收',
      norm('https://tool.example.com'), { ok: true, entry: 'https://tool.example.com' });
    H.check('norm: 前后空白被去掉',
      norm('  https://tool.example.com  '), { ok: true, entry: 'https://tool.example.com' });
    H.check('norm: 大写转小写',
      norm('HTTPS://TOOL.EXAMPLE.COM'), { ok: true, entry: 'https://tool.example.com' });
    H.check('norm: 默认端口被归一掉',
      norm('https://tool.example.com:443'), { ok: true, entry: 'https://tool.example.com' });
    H.check('norm: 非默认端口保留',
      norm('https://tool.example.com:8443'), { ok: true, entry: 'https://tool.example.com:8443' });
    H.check('norm: 本地 localhost 带端口可用',
      norm('http://localhost:8080'), { ok: true, entry: 'http://localhost:8080' });
    H.check('norm: 域名通配',
      norm('*.example.com'), { ok: true, entry: '*.example.com' });
    H.check('norm: 域名通配大写转小写',
      norm('*.EXAMPLE.com'), { ok: true, entry: '*.example.com' });
    H.check('norm: 空串拒绝', norm('').ok, false);
    H.check('norm: 全空白拒绝', norm('   ').ok, false);
    H.check('norm: 非字符串拒绝', norm(42).ok, false);
    H.check('norm: undefined 拒绝', norm(undefined).ok, false);
    H.check('norm: javascript: 拒绝', norm('javascript:alert(1)').ok, false);
    H.check('norm: 没带 scheme 拒绝', norm('tool.example.com').ok, false);
    H.check('norm: 带路径拒绝', norm('https://tool.example.com/path').ok, false);
    H.check('norm: 带查询拒绝', norm('https://evil.com/?x=example.com').ok, false);
    H.check('norm: 带锚点拒绝', norm('https://evil.com#example.com').ok, false);
    H.check('norm: 带用户名拒绝', norm('https://user@tool.example.com').ok, false);
    H.check('norm: 单段通配（*.com）拒绝', norm('*.com').ok, false);
    H.check('norm: 空段通配（*..com）拒绝', norm('*..com').ok, false);
    H.check('norm: 非 http(s) 协议拒绝', norm('ftp://tool.example.com').ok, false);
    H.checkTrue('norm: 拒绝时带一句给人看的 detail', norm('').detail.length > 0);

    // 交叉一致性：规范化收下的每一条，必须真的被运行时白名单放行
    // （反之 popup 会加进一条永远不生效的条目，用户以为是插件的 bug）。
    const good = ['https://tool.example.com', '*.example.com', 'http://localhost:8080'];
    for (const raw of good) {
      const r = norm(raw);
      H.check('norm→allow 一致: ' + raw,
        r.ok && isExternalOriginAllowed(
          r.entry === '*.example.com' ? 'https://a.example.com' : r.entry, [r.entry]), true);
    }
    const bads = ['javascript:alert(1)', 'tool.example.com', '*.com', '',
      'https://tool.example.com/path', 'https://evil.com/?x=example.com'];
    for (const raw of bads) {
      H.check('norm 拒绝 ' + JSON.stringify(raw), norm(raw).ok, false);
    }
  }

  // ── ③ onMessageExternal：闸门顺序 + 响应契约 + 路由复用 ──
  console.log('--- 外部入口：onMessageExternal ---');

  // 走外部监听发一条消息（与真机 chrome.runtime.sendMessage(EXT_ID, …) 同一条路）。
  function routeExternal(externalListeners, msg, sender) {
    return new Promise((resolve) => {
      externalListeners[0](msg, sender || {}, (r) => resolve(r));
    });
  }
  // 常见副作用账本：被拒的请求一样都不许有。
  // 不含 badge——SW 顶层启动就调一次 updateBadge()，那是启动行为不是副作用；
  // badge 单独断言「不许出现 !」（失败台账的那个信号）。
  function sideEffects(cap) {
    return {
      created: cap.created.length,
      pendingWrites: pendingWriteCount(cap),
      failed: !!cap.store['mp_injector_failed']
    };
  }
  const NO_EFFECT = { created: 0, pendingWrites: 0, failed: false };
  const X_DRAFT = {
    version: 2, platform: 'x', id: 'ext-x-1', title: '钩子', html: '<p>外部正文</p>',
    cover: null, images: [], tags: []
  };

  {
    // ③-1 白名单为空 → origin_not_allowed，且 storage 里什么都没留下
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    const r = await routeExternal(externalListeners, { type: 'pubkit:deliver', payload: X_DRAFT },
      { origin: 'https://tool.example.com' });
    H.check('ext: 空白名单 → ok=false', r && r.ok, false);
    H.check('ext: 空白名单 → origin_not_allowed', r && r.code, 'origin_not_allowed');
    H.checkTrue('ext: origin_not_allowed 带人话 detail', (r && r.detail || '').length > 0);
    H.check('ext: 空白名单时零副作用',
      JSON.stringify(sideEffects(cap)), JSON.stringify(NO_EFFECT));
    // badge 也不许被打成 '!'（那是失败台账的信号，被拒的请求没有失败台账）
    H.check('ext: 空白名单时不打 ! badge', cap.badges.indexOf('!') < 0, true);
  }
  {
    // ③-2 白名单不匹配 → 同样拒绝、同样零副作用
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['*.example.com'];
    const r = await routeExternal(externalListeners, { type: 'pubkit:deliver', payload: X_DRAFT },
      { origin: 'https://evil.com' });
    H.check('ext: 不在白名单 → origin_not_allowed', r && r.code, 'origin_not_allowed');
    H.check('ext: 不在白名单时零副作用',
      JSON.stringify(sideEffects(cap)), JSON.stringify(NO_EFFECT));
  }
  {
    // ③-3 白名单不是数组（storage 被写坏）→ 按空处理，仍然拒绝
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = 'https://tool.example.com';
    const r = await routeExternal(externalListeners, { type: 'pubkit:deliver', payload: X_DRAFT },
      { origin: 'https://tool.example.com' });
    H.check('ext: 白名单被写坏成字符串 → 仍拒绝', r && r.code, 'origin_not_allowed');
    H.check('ext: 白名单坏掉时零副作用',
      JSON.stringify(sideEffects(cap)), JSON.stringify(NO_EFFECT));
  }
  {
    // ③-4 命中白名单 → 走通，且走的是**宿主那条 handleDraft**：
    //      开 x.com 发布页、分槽写 storage、台账记 routed、badge 让位。
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['*.example.com'];
    const r = await routeExternal(externalListeners, { type: 'pubkit:deliver', payload: X_DRAFT },
      { origin: 'https://a.example.com' });
    H.check('ext: 白名单命中 → ok=true', r && r.ok, true);
    H.check('ext: 成功回执的 id 用 payload.id', r && r.id, 'ext-x-1');
    H.check('ext: 成功回执的 state = queued', r && r.state, 'queued');
    H.checkContains('ext: 开的是 X 的 Web Intent 页（与宿主路径同一个路由结果）',
      createdUrl(cap, 0), 'x.com/intent/post?text=');
    const slot = pendingOf(cap);
    H.check('ext: 产物槽写进去了（与宿主路径同一个分槽队列）', !!slot.html, true);
    H.check('ext: 槽里 platform=x', slot.platform, 'x');
    H.check('ext: 槽里 html 是平台组装后的正文', slot.html.indexOf('外部正文') >= 0, true);
    H.check('ext: 槽里 title 折进正文首行（X 无标题字段）', slot.html, '钩子\n\n外部正文');
    // autoInject 与宿主路径逐字一致：缺省 = 自动填入正文
    H.check('ext: autoInject 缺省 = true（与宿主路径同一解释）', slot.autoInject, true);
    H.check('ext: draft=true（与宿主路径一致）', slot.draft, true);
    H.checkTrue('ext: 台账记了 routed', cap.store['mp_injector_seen']
      && cap.store['mp_injector_seen']['ext-x-1']
      && cap.store['mp_injector_seen']['ext-x-1'].state === 'routed');
    H.check('ext: 成功后 badge 让位给草稿数（不是 !）',
      cap.badges[cap.badges.length - 1] !== '!', true);
  }
  {
    // ③-5 autoInject 显式 false → 'manual'（与宿主路径同一解释，不另设默认值）
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const r = await routeExternal(externalListeners, {
      type: 'pubkit:deliver',
      payload: Object.assign({}, X_DRAFT, { autoInject: false })
    }, { origin: 'https://tool.example.com' });
    H.check('ext: autoInject:false → ok', r && r.ok, true);
    H.check('ext: autoInject:false → 槽里 manual（与宿主路径一致）',
      pendingOf(cap).autoInject, 'manual');
  }
  {
    // ③-6 同一篇重投 → duplicate（宿主路径的去重，外部入口白得）
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const sender = { origin: 'https://tool.example.com' };
    await routeExternal(externalListeners, { type: 'pubkit:deliver', payload: X_DRAFT }, sender);
    const before = cap.created.length;
    const r2 = await routeExternal(externalListeners,
      { type: 'pubkit:deliver', payload: X_DRAFT }, sender);
    H.check('ext: 重投 → ok=true（duplicate 也是成功）', r2 && r2.ok, true);
    H.check('ext: 重投 → state=duplicate', r2 && r2.state, 'duplicate');
    H.check('ext: 重投不重复开页', cap.created.length, before);
  }
  {
    // ③-7 非 deliver 类型 → bad_message，零副作用
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const r = await routeExternal(externalListeners,
      { type: 'pubkit:publish', payload: X_DRAFT }, { origin: 'https://tool.example.com' });
    H.check('ext: 非 deliver → ok=false', r && r.ok, false);
    H.check('ext: 非 deliver → bad_message', r && r.code, 'bad_message');
    H.checkContains('ext: bad_message 的 detail 点名只支持 deliver', r && r.detail, 'pubkit:deliver');
    H.check('ext: 非 deliver 时零副作用',
      JSON.stringify(sideEffects(cap)), JSON.stringify(NO_EFFECT));
  }
  {
    // ③-8 没有 payload / payload 不是对象 → bad_message
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const sender = { origin: 'https://tool.example.com' };
    const r1 = await routeExternal(externalListeners, { type: 'pubkit:deliver' }, sender);
    H.check('ext: 没有 payload → bad_message', r1 && r1.code, 'bad_message');
    const r2 = await routeExternal(externalListeners,
      { type: 'pubkit:deliver', payload: '一段正文' }, sender);
    H.check('ext: payload 是字符串 → bad_message', r2 && r2.code, 'bad_message');
    const r3 = await routeExternal(externalListeners,
      { type: 'pubkit:deliver', payload: [X_DRAFT] }, sender);
    H.check('ext: payload 是数组 → bad_message', r3 && r3.code, 'bad_message');
    const r4 = await routeExternal(externalListeners, null, sender);
    H.check('ext: 消息是 null → bad_message', r4 && r4.code, 'bad_message');
    H.check('ext: 坏消息一律零副作用',
      JSON.stringify(sideEffects(cap)), JSON.stringify(NO_EFFECT));
  }
  {
    // ③-9 未知平台 → unsupported_platform（宿主路径的失败台账照旧，不另造一套）
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const r = await routeExternal(externalListeners, {
      type: 'pubkit:deliver',
      payload: Object.assign({}, X_DRAFT, { platform: 'douyin', id: 'ext-douyin' })
    }, { origin: 'https://tool.example.com' });
    H.check('ext: 未知平台 → ok=false', r && r.ok, false);
    H.check('ext: 未知平台 → unsupported_platform', r && r.code, 'unsupported_platform');
    H.check('ext: 未知平台不开页', cap.created.length, 0);
    H.check('ext: 未知平台不建槽', pendingWriteCount(cap), 0);
    H.checkTrue('ext: 未知平台照宿主路径写失败台账',
      !!cap.store['mp_injector_failed']);
  }
  {
    // ③-10 坏 payload → invalid_payload（逐个必填字段 / 图片条目形态）
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const sender = { origin: 'https://tool.example.com' };
    const cases = [
      ['version 不是 2', Object.assign({}, X_DRAFT, { version: 1 })],
      ['version 是字符串', Object.assign({}, X_DRAFT, { version: '2' })],
      ['缺 id', (() => { const p = Object.assign({}, X_DRAFT); delete p.id; return p; })()],
      ['id 是空串', Object.assign({}, X_DRAFT, { id: '   ' })],
      ['id 不是字符串', Object.assign({}, X_DRAFT, { id: 7 })],
      ['title 不是字符串', Object.assign({}, X_DRAFT, { title: 7 })],
      ['html 不是字符串', Object.assign({}, X_DRAFT, { html: 7 })],
      ['images 不是数组', Object.assign({}, X_DRAFT, { images: 'a.png' })],
      ['tags 不是数组', Object.assign({}, X_DRAFT, { tags: '科技' })],
      ['images[] 缺 path/url', Object.assign({}, X_DRAFT, { images: [{ alt: 'x' }] })],
      ['images[] 不是对象', Object.assign({}, X_DRAFT, { images: ['a.png'] })],
      ['images[].path 是相对路径',
        Object.assign({}, X_DRAFT, { images: [{ path: './a.png' }] })],
      ['images[].path 是 dataURL',
        Object.assign({}, X_DRAFT, { images: [{ path: 'data:image/png;base64,AA==' }] })],
      ['images[].url 不是 http(s)',
        Object.assign({}, X_DRAFT, { images: [{ url: 'ftp://x/a.png' }] })],
      ['images[].url 是 javascript:',
        Object.assign({}, X_DRAFT, { images: [{ url: 'javascript:alert(1)' }] })]
    ];
    for (const [label, payload] of cases) {
      const r = await routeExternal(externalListeners,
        { type: 'pubkit:deliver', payload: payload }, sender);
      H.check('ext: ' + label + ' → invalid_payload', r && r.code, 'invalid_payload');
      H.check('ext: ' + label + ' → 不开页', cap.created.length, 0);
    }
    // 合法形态要放行（正反两面都要在，否则上面的拒绝可能是「全都拒」）。
    // 每条一个**不同的 id**：handleDraft 按稿件 id 去重，同一个 id 投第二次
    // 会被判 duplicate 而不开页——那样「开了页」这条断言会假红。
    const okPayloads = [
      ['images 缺省（不传）', 'ext-ok-1', (() => { const p = Object.assign({}, X_DRAFT); delete p.images; return p; })()],
      ['tags 缺省（不传）', 'ext-ok-2', (() => { const p = Object.assign({}, X_DRAFT); delete p.tags; return p; })()],
      ['title 空串', 'ext-ok-3', Object.assign({}, X_DRAFT, { title: '' })],
      ['images[].path 是 POSIX 绝对路径', 'ext-ok-4',
        Object.assign({}, X_DRAFT, { images: [{ path: '/tmp/a.png' }] })],
      ['images[].path 是 Windows 盘符', 'ext-ok-5',
        Object.assign({}, X_DRAFT, { images: [{ path: 'C:\\Users\\x\\a.png' }] })],
      ['images[].path 是 UNC', 'ext-ok-6',
        Object.assign({}, X_DRAFT, { images: [{ path: '\\\\server\\share\\a.png' }] })],
      ['images[].path 是 file://', 'ext-ok-7',
        Object.assign({}, X_DRAFT, { images: [{ path: 'file:///C:/a.png' }] })],
      ['images[].url 是 https', 'ext-ok-8',
        Object.assign({}, X_DRAFT, { images: [{ url: 'https://mmbiz.qpic.cn/a/640' }] })]
    ];
    for (const [label, id, payload] of okPayloads) {
      const before = cap.created.length;
      const r = await routeExternal(externalListeners,
        { type: 'pubkit:deliver', payload: Object.assign({}, payload, { id: id }) }, sender);
      H.check('ext: ' + label + ' → 放行', r && r.ok, true);
      H.check('ext: ' + label + ' → 开了页', cap.created.length, before + 1);
    }
  }
  {
    // ③-11 html 是空串 → invalid_payload（empty 的取值不对），不开页
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const r = await routeExternal(externalListeners, {
      type: 'pubkit:deliver',
      payload: Object.assign({}, X_DRAFT, { html: '' })
    }, { origin: 'https://tool.example.com' });
    H.check('ext: html 空串 → ok=false', r && r.ok, false);
    H.check('ext: html 空串 → invalid_payload', r && r.code, 'invalid_payload');
    H.checkContains('ext: html 空串的 detail 用 SW 原句', r && r.detail, '正文');
    H.check('ext: html 空串不开页', cap.created.length, 0);
  }
  {
    // ③-12 payload 超过 8MB → payload_too_large（按 UTF-8 字节，不是字符数）
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    // 8MB 上限 = 8388608 字节；'x'.repeat(9000000) 是 900 万字节，稳超。
    const r = await routeExternal(externalListeners, {
      type: 'pubkit:deliver',
      payload: Object.assign({}, X_DRAFT, { html: 'x'.repeat(9000000) })
    }, { origin: 'https://tool.example.com' });
    H.check('ext: 超 8MB → ok=false', r && r.ok, false);
    H.check('ext: 超 8MB → payload_too_large', r && r.code, 'payload_too_large');
    H.checkContains('ext: detail 带实际上限字节数', r && r.detail, '8388608');
    H.check('ext: 超限不开页', cap.created.length, 0);
    H.check('ext: 超限不建槽', pendingWriteCount(cap), 0);
  }
  {
    // ③-13 恰好等于上限 → 放行（判据是 > 上限，不是 >=）
    const { externalListeners, cap } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    // 造一个序列化后**恰好** 8388608 字节的 payload：先量再补。
    const base = JSON.stringify(Object.assign({}, X_DRAFT, { html: '' }));
    const pad = 8388608 - utf8ByteLength(base);
    const r = await routeExternal(externalListeners, {
      type: 'pubkit:deliver',
      payload: Object.assign({}, X_DRAFT, { html: 'x'.repeat(pad) })
    }, { origin: 'https://tool.example.com' });
    H.check('ext: 恰好等于上限 → 放行', r && r.ok, true);
  }
  {
    // ③-14 targetBrowser 一律剥掉：外部网页不知道用户有哪些浏览器
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    const r = await routeExternal(externalListeners, {
      type: 'pubkit:deliver',
      payload: Object.assign({}, X_DRAFT, { targetBrowser: 'zigzag' })
    }, { origin: 'https://tool.example.com' });
    H.check('ext: 带 targetBrowser 也照常路由', r && r.ok, true);
    H.check('ext: 产物槽里没有 targetBrowser',
      JSON.stringify(pendingOf(cap)).indexOf('zigzag') < 0, true);
    H.check('ext: 台账里没有 targetBrowser',
      JSON.stringify(cap.store['mp_injector_seen'] || {}).indexOf('zigzag') < 0, true);
    H.check('ext: 失败台账里也没有 targetBrowser',
      JSON.stringify(cap.store['mp_injector_failed'] || {}).indexOf('zigzag') < 0, true);
  }
  {
    // ③-15 红线：外部入口没有任何「代点发布」的能力。
    // 静态那一半在这里守（**剥掉注释再查**：SW 的注释里刻意写着
    // 「没有 pubkit:publish 之类的消息」，那是给人看的说明，不是代码）；
    // 动态那一半（发布按钮点击计数 = 0）由 verify25 在真浏览器上守。
    const SRC_CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^[ \t]*\/\/.*$/gm, '');
    H.checkNotContains('红线: SW 代码里没有 pubkit:publish 消息', SRC_CODE, 'pubkit:publish');
    H.checkNotContains('红线: SW 代码里没有 pubkit:click 消息', SRC_CODE, 'pubkit:click');
    H.checkNotContains('红线: SW 代码里没有 pubkit:submit 消息', SRC_CODE, 'pubkit:submit');
    H.checkNotContains('红线: SW 代码里没有 pubkit:fill 消息', SRC_CODE, 'pubkit:fill');
    // 外部入口接受的消息 type 只有这一个（代码里 deliver 字样只出现在
    // 常量与注释里，注释已剥掉，所以这里数的是真实代码引用）。
    const deliverHits = (SRC_CODE.match(/pubkit:deliver/g) || []).length;
    H.check('红线: 代码里 deliver 是唯一的外部消息 type', deliverHits >= 1, true);
    // 动态那一半：外部投递全程不往任何页面发消息、不执行脚本
    const { cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    await routeExternal(externalListeners, { type: 'pubkit:deliver', payload: X_DRAFT },
      { origin: 'https://tool.example.com' });
    H.check('红线: 外部投递不往任何页面发消息', cap.sent.length, 0);
    H.check('红线: 外部投递不调用 scripting.executeScript', cap.executed.length, 0);
  }
  {
    // ③-16 路由过程抛异常 → internal_error（不外溢成未捕获 rejection）
    const { w, cap, externalListeners } = mkWhole({ tabs: [EDITOR_TAB] });
    cap.store['pubkitExternalOrigins'] = ['https://tool.example.com'];
    // 让平台适配层的 routeForPlatform 抛错（handleDraft 第一个就调它）。
    // 顶层函数声明在窗口作用域里，重新赋值即替换掉 handleDraft 看到的那一个。
    w.routeForPlatform = function () { throw new Error('适配层炸了'); };
    const r = await routeExternal(externalListeners,
      { type: 'pubkit:deliver', payload: X_DRAFT }, { origin: 'https://tool.example.com' });
    H.check('ext: 路由抛异常 → ok=false', r && r.ok, false);
    H.check('ext: 路由抛异常 → internal_error', r && r.code, 'internal_error');
    H.checkContains('ext: internal_error 的 detail 带异常信息', r && r.detail, '适配层炸了');
    H.check('ext: internal_error 不开页', cap.created.length, 0);
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
