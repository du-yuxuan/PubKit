const fs = require('fs');
const { JSDOM } = require('jsdom');
const H = require('./harness.js');
const base = '../plugin/popup/';
const html = fs.readFileSync(base + 'popup.html', 'utf8');
const js = fs.readFileSync(base + 'popup.js', 'utf8');

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'chrome-extension://abc/popup/popup.html' });
const w = dom.window;
const doc = w.document;

// 真实扩展里 chrome.runtime.id 一定存在；popup 的「复制接入代码」把它填进片段。
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
let clipboardText = '';
let clipboardFail = false;
Object.defineProperty(w.navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: (text) => {
      if (clipboardFail) return Promise.reject(new Error('clipboard denied'));
      clipboardText = String(text);
      return Promise.resolve();
    }
  }
});

// stub chrome for popup
const store = {};
const created = [];
const updated = [];
const sent = [];
const swMsgs = [];
const hostMsgs = [];
const removedWindows = [];
let swResp = null;
// hostStatus 的独立账本：init 时就发（不等用户操作），混进 swMsgs 会把上面
// 「注入走 mpImport 交给 service worker」那种计数断言全部错位。
let hostStatusResp = { connected: true, build: 'stub-build' };
// normalizeExternalOrigin（外部网页调起白名单的规范化）的回执，逐 case 可编程。
let normResp = { ok: true, entry: 'https://tool.example.com' };
// SW 没回执时的 chrome.runtime.lastError（真机上消息端口没关回来就是这个形状）。
let normLastError = null;
const normMsgs = [];
// importDraftFile（Task 8 拖拽兜底）的回执，逐 case 可编程。
let importResp = null;
let tabsResult = [];
w.chrome = {
  storage: { local: {
    get: (k, cb) => cb(k.reduce ? Object.fromEntries(k.map(x => [x, store[x]]).filter(p => p[1] !== undefined)) : { [k]: store[k] }),
    set: (o, cb) => { Object.assign(store, o); cb && cb(); },
    remove: (k, cb) => { delete store[k]; cb && cb(); }
  } },
  windows: {
    // popup 用 chrome.windows.remove 关自己（而不是 window.close()——后者在
    // jsdom 里会销毁整个 window，连 document 一起）。
    getCurrent: (cb) => cb({ id: 1 }),
    remove: (id) => { removedWindows.push(id); }
  },
  runtime: {
    // 扩展 ID：popup 的「复制接入代码」用它填片段。
    id: EXT_ID,
    lastError: null,
    // popup 把注入交给 service worker 的 mpImport 处理（那边有「自动打开
    // 编辑器 + 等 DOM 就绪 + 轮询重试」的完整实现）。
    // hostStatus（Task 5）与 importDraftFile（Task 8）按 type 分流回执。
    sendMessage: (msg, cb) => {
      if (msg && msg.type === 'hostStatus') {
        hostMsgs.push(msg);
        if (cb) cb(hostStatusResp);
        return;
      }
      // 外部网页调起白名单的规范化：popup 自己不判断「什么串算合法 origin」，
      // 发去 SW 用那一份实现（与运行时闸门同源）。这里按 type 分流回执。
      if (msg && msg.type === 'normalizeExternalOrigin') {
        normMsgs.push(msg);
        // lastError 只在回调期间置上（真机就是这样），否则后面的消息会被误判。
        w.chrome.runtime.lastError = normLastError;
        if (cb) cb(normResp);
        w.chrome.runtime.lastError = null;
        return;
      }
      swMsgs.push(msg);
      if (msg && msg.type === 'importDraftFile') {
        if (cb) cb(importResp);
        return;
      }
      cb && cb(swResp);
    }
  },
  tabs: {
    query: (q, cb) => { if (cb) { cb(tabsResult); return; } return Promise.resolve(tabsResult); },
    create: o => created.push(o),
    update: (id, o) => updated.push({ id, o }),
    sendMessage: (id, m, cb) => { sent.push({ id, m }); cb && cb({ success: true }); }
  }
};
w.confirm = () => true;
w.alert = (m) => { console.log('ALERT:', m); };
// popup 注入成功后会调 window.close() 关掉自己。jsdom 的 window.close()
// 会**销毁整个 window**（连 document 一起），后续断言就没法跑了。
// 这里替换成无害的桩——生产代码不用为了测试环境妥协。
w.close = function () { closedByPopup = true; };
let closedByPopup = false;

(async () => {
  w.eval(js);
  await new Promise(r => setTimeout(r, 50));

  H.check('all element ids present', [
    'quickHtml','quickInjectBtn','openEditorBtn','clearCacheBtn','cacheCount'
  ].every(id => !!doc.getElementById(id)), true);

  // 头部版本号必须与 manifest 一致（曾硬编码 v0.1.0，manifest 早已 0.2.1）。
  const manifest = JSON.parse(fs.readFileSync('../plugin/manifest.json', 'utf8'));
  H.checkContains('popup 版本号与 manifest 一致',
    doc.querySelector('.header h1').textContent, 'v' + manifest.version);

  H.check('inject btn starts disabled', doc.getElementById('quickInjectBtn').disabled, true);
  H.check('cache count label', doc.getElementById('cacheCount').textContent, '已缓存 0 张图片');
  // ══════════════════════════════════════════════════════
  // 外部网页调起白名单（externally_connectable 的运行时闸门管理 UI）
  //
  // 安全性全在 SW 的 pubkitExternalOrigins 上（默认空 = 拒绝一切），popup
  // 只是它的管理界面。这里守四件事：
  //   ① 空白名单时那句醒目提示真的在（用户必须知道「现在谁都不许调起」）；
  //   ② 添加走 SW 规范化（不在这份文件里做第二套解析），非法串被拒且
  //      **不写 storage**、已有条目不重复加；
  //   ③ 条目按 textContent 渲染（不拼 HTML）——条目是用户输进去的串，
  //      popup 是扩展页面，权限比普通网页大，拼 HTML 就是开门；
  //   ④ 重开面板时 storage 里已有的/被写坏的白名单怎么显示。
  //
  // **整段都不重派 DOMContentLoaded**：那个事件一重派，popup.js 就把每个
  // 监听器再挂一遍，后面那些数「点一次开了几个标签页」的断言全废。
  // 「重开面板」因此另起一个 window（见 reopenPopup）。
  // ══════════════════════════════════════════════════════
  console.log('--- 外部网页调起白名单 ---');

  // 重开一次 popup（新 window + 新 store）。
  async function reopenPopup(storeInit) {
    const dom2 = new JSDOM(html, {
      runScripts: 'outside-only', url: 'chrome-extension://abc/popup/popup.html'
    });
    const w2 = dom2.window;
    const store2 = Object.assign({}, storeInit || {});
    w2.chrome = {
      storage: { local: {
        get: (k, cb) => cb(k.reduce
          ? Object.fromEntries(k.map(x => [x, store2[x]]).filter(p => p[1] !== undefined))
          : { [k]: store2[k] }),
        set: (o, cb) => { Object.assign(store2, o); cb && cb(); },
        remove: (k, cb) => { delete store2[k]; cb && cb(); }
      } },
      runtime: {
        id: EXT_ID,
        lastError: null,
        sendMessage: (msg, cb) => { if (cb) cb(normResp); }
      },
      tabs: { query: () => Promise.resolve([]), create: () => ({}), update: () => {} },
      windows: { getCurrent: (cb) => cb({ id: 1 }), remove: () => {} }
    };
    w2.confirm = () => true;
    w2.alert = () => {};
    w2.close = () => {};
    w2.eval(js);
    await new Promise(r => setTimeout(r, 50));
    return { doc2: w2.document, store2: store2 };
  }

  {
    const extEmpty = doc.getElementById('mpi-ext-empty');
    const extEmptyDesc = doc.getElementById('mpi-ext-empty-desc');
    const extList = doc.getElementById('mpi-ext-list');
    const extInput = doc.getElementById('mpi-ext-input');
    const extAddBtn = doc.getElementById('mpi-ext-add-btn');
    const extStatus = doc.getElementById('mpi-ext-status');
    H.checkTrue('白名单区块的元素都在', !!(extEmpty && extEmptyDesc && extList
      && extInput && extAddBtn && extStatus));

    // ① 空白名单（store 里没有这个键）→ 提示可见
    H.check('空白名单时醒目提示可见', extEmpty.hidden, false);
    H.check('空白名单时的提示文案', extEmpty.textContent.trim(),
      '当前不允许任何外部网页调起 PubKit');
    H.check('空白名单时说明文字可见', extEmptyDesc.hidden, false);
    H.check('空白名单时条目列表是空的', extList.children.length, 0);

    // ② 添加合法条目 → 发去 SW 规范化、写 storage、重渲染
    normResp = { ok: true, entry: 'https://tool.example.com' };
    extInput.value = ' https://TOOL.example.com ';
    extAddBtn.click();
    await new Promise(r => setTimeout(r, 50));
    H.check('添加时把原始串发给 SW 规范化', normMsgs.length, 1);
    H.check('规范化消息带的是原始输入', normMsgs[0] && normMsgs[0].raw, ' https://TOOL.example.com ');
    H.check('合法条目写进了 storage', store['pubkitExternalOrigins'], ['https://tool.example.com']);
    H.check('添加后输入框清空', extInput.value, '');
    H.check('添加后状态行给正反馈', extStatus.textContent.indexOf('已添加') >= 0, true);
    H.check('有条目后醒目提示藏起来', extEmpty.hidden, true);
    H.check('有条目后说明文字也藏起来', extEmptyDesc.hidden, true);
    H.check('条目渲染出来了', extList.children.length, 1);
    H.check('条目文案是规范化后的值',
      extList.querySelector('.mpi-ext-item-origin').textContent, 'https://tool.example.com');

    // ③ 非法串 → SW 拒绝，popup 显示 detail 且**不写 storage**
    const before = store['pubkitExternalOrigins'];
    normResp = { ok: false, detail: '只支持 http:// 与 https:// 的 origin' };
    extInput.value = 'javascript:alert(1)';
    extAddBtn.click();
    await new Promise(r => setTimeout(r, 50));
    H.check('非法串 → 状态行显示 SW 的 detail',
      extStatus.textContent, '⚠ 只支持 http:// 与 https:// 的 origin');
    H.check('非法串不写 storage', store['pubkitExternalOrigins'], before);
    H.check('非法串不清空输入框（用户要改的是它）', extInput.value, 'javascript:alert(1)');
    H.check('非法串不新增条目', extList.children.length, 1);

    // ④ 重复添加 → 提示已在白名单，不写第二条
    normResp = { ok: true, entry: 'https://tool.example.com' };
    extInput.value = 'https://tool.example.com';
    extAddBtn.click();
    await new Promise(r => setTimeout(r, 50));
    H.check('重复添加不写第二条', store['pubkitExternalOrigins'],
      ['https://tool.example.com']);
    H.check('重复添加有提示', extStatus.textContent.indexOf('已经在白名单里') >= 0, true);

    // ⑤ SW 没回执（旧版 SW / 重启中）→ 说清楚，不静默。
    // 真机上这种情况 chrome.runtime.lastError 会被置上、回调收到 undefined，
    // 桩按同样的形状演。
    normResp = undefined;
    normLastError = { message: 'The message port closed before a response was received.' };
    extInput.value = 'https://other.example.com';
    extAddBtn.click();
    await new Promise(r => setTimeout(r, 50));
    H.check('SW 没回执时有明确提示',
      extStatus.textContent, '无法连接到扩展后台，请重试');
    normLastError = null;

    // ⑥ 通配条目 + 删除
    normResp = { ok: true, entry: '*.example.com' };
    extInput.value = '*.example.com';
    extAddBtn.click();
    await new Promise(r => setTimeout(r, 50));
    H.check('通配条目也能加', store['pubkitExternalOrigins'],
      ['https://tool.example.com', '*.example.com']);
    H.check('两条条目都渲染出来', extList.children.length, 2);
    extList.children[0].querySelector('button').click();
    await new Promise(r => setTimeout(r, 50));
    H.check('删除后 storage 少一条', store['pubkitExternalOrigins'], ['*.example.com']);
    H.check('删除后渲染少一行', extList.children.length, 1);
    H.check('删除后剩下的那条还在',
      extList.querySelector('.mpi-ext-item-origin').textContent, '*.example.com');

    // ⑦ 删到空 → 醒目提示回来
    extList.children[0].querySelector('button').click();
    await new Promise(r => setTimeout(r, 50));
    H.check('删空后 storage 是空数组', store['pubkitExternalOrigins'], []);
    H.check('删空后醒目提示回来', extEmpty.hidden, false);

    // ⑧ 恶意/畸形条目按纯文本渲染，不拼 HTML。
    // 走添加流程塞进去（规范化桩返回一个带标签的 entry）——这正是
    // 「storage 里躺着一条来路不明的串」时打开面板的样子。
    normResp = { ok: true, entry: '<img src=x onerror=alert(1)>' };
    extInput.value = '<img src=x onerror=alert(1)>';
    extAddBtn.click();
    await new Promise(r => setTimeout(r, 50));
    H.check('畸形条目不当成 HTML 解析', extList.querySelectorAll('img').length, 0);
    H.check('畸形条目按纯文本显示',
      extList.querySelector('.mpi-ext-item-origin').textContent,
      '<img src=x onerror=alert(1)>');

    // ⑨ 回车也能加（这是个输入框，用户天然会试回车）
    normResp = { ok: true, entry: 'https://enter.example.com' };
    extInput.value = 'https://enter.example.com';
    extInput.dispatchEvent(new w.KeyboardEvent('keydown',
      { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 50));
    H.check('回车也能添加',
      store['pubkitExternalOrigins'].indexOf('https://enter.example.com') >= 0, true);
  }

  // ⑩ 重开面板：storage 里已有的白名单照常渲染
  {
    const { doc2 } = await reopenPopup({
      pubkitExternalOrigins: ['https://a.example.com', '*.b.com']
    });
    H.check('重开时已有条目都渲染出来',
      doc2.getElementById('mpi-ext-list').children.length, 2);
    H.check('重开时有条目就不显示空白提示',
      doc2.getElementById('mpi-ext-empty').hidden, true);
    H.check('重开时第一条目的文案',
      doc2.querySelector('.mpi-ext-item-origin').textContent, 'https://a.example.com');
  }

  // ⑪ 重开面板：白名单被写坏（不是数组）→ 当空白名单显示，与 SW 闸门口径一致
  {
    const { doc2 } = await reopenPopup({ pubkitExternalOrigins: 'https://a.example.com' });
    H.check('白名单被写坏成字符串 → 当空白名单',
      doc2.getElementById('mpi-ext-empty').hidden, false);
    H.check('白名单被写坏时不渲染条目',
      doc2.getElementById('mpi-ext-list').children.length, 0);
  }


  // ⑫ 扩展 ID 发现：显示 ID + 一键复制「已填好 ID」的接入代码
  //
  // 网页读不了本地文件（~/.pubkit/extension-id 只服务本地软件 / Agent），
  // 所以 popup 必须把 chrome.runtime.id 直接生成进一段可粘贴的 JS。
  {
    const extIdEl = doc.getElementById('mpi-ext-id');
    const copyBtn = doc.getElementById('mpi-ext-copy-btn');
    const copyStatus = doc.getElementById('mpi-ext-copy-status');
    H.checkTrue('扩展 ID 区块元素都在', !!(extIdEl && copyBtn && copyStatus));
    H.check('面板显示 chrome.runtime.id', extIdEl.textContent, EXT_ID);

    clipboardText = '';
    copyBtn.click();
    await new Promise(r => setTimeout(r, 20));
    H.check('复制成功时剪贴板拿到内容', clipboardText.length > 0, true);
    H.checkContains('片段里有扩展 ID', clipboardText, EXT_ID);
    H.checkContains('片段里有 pubkit:deliver', clipboardText, 'pubkit:deliver');
    H.checkContains('片段里有 chrome.runtime.sendMessage',
      clipboardText, 'chrome.runtime.sendMessage');
    H.checkContains('片段里有 v2 稿件示例', clipboardText, 'version: 2');
    H.checkContains('复制成功有状态提示', copyStatus.textContent, '已复制接入代码');
    H.check('片段里不是占位符 ID',
      clipboardText.indexOf('<扩展 ID 不可用>') < 0, true);
  }
  {
    // navigator.clipboard 缺席 / 被拒 → execCommand('copy') 兜底。
    // 真实 Chrome 的扩展 popup 有用户手势，两条路都能用；这里守的是「不静默失败」。
    const savedClipboard = w.navigator.clipboard;
    let execCalls = 0;
    Object.defineProperty(w.navigator, 'clipboard', {
      configurable: true, value: undefined
    });
    const savedExec = w.document.execCommand;
    w.document.execCommand = (cmd) => {
      execCalls++;
      return cmd === 'copy';
    };
    doc.getElementById('mpi-ext-copy-btn').click();
    await new Promise(r => setTimeout(r, 20));
    H.check('剪贴板 API 缺席时走 execCommand 兜底', execCalls, 1);
    H.checkContains('兜底成功也有状态提示',
      doc.getElementById('mpi-ext-copy-status').textContent, '已复制接入代码');
    w.document.execCommand = savedExec;
    Object.defineProperty(w.navigator, 'clipboard', {
      configurable: true, value: savedClipboard
    });
  }

  // typing enables button
  const ta = doc.getElementById('quickHtml');
  ta.value = '  ';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  H.check('whitespace keeps disabled', doc.getElementById('quickInjectBtn').disabled, true);
  ta.value = '<p>hi</p>';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  H.check('text enables button', doc.getElementById('quickInjectBtn').disabled, false);

  // Assigning quickHtml.value directly does NOT fire the "input" event, so
  // quickInjectBtn stays disabled and every click() below is a silent no-op.
  // Mirror real typing so the button re-enables each round.
  const typeHtml = (v) => {
    ta.value = v;
    ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  };

  // 注入交给 service worker：它负责「编辑器没开就自己开、等 DOM 就绪、
  // 轮询重试」这一整套。popup 不再自己找 tab（两份实现必然漂移）。
  swResp = { ok: true, reason: 'injected', detail: '正文已写入公众号编辑器。' };
  tabsResult = [{ id: 9, url: 'https://mp.weixin.qq.com/cgi-bin/home' }];
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('注入走 mpImport 交给 service worker', swMsgs.length, 1);
  H.check('mpImport 的 type', swMsgs[0] && swMsgs[0].type, 'mpImport');
  H.check('mpImport 的 html', swMsgs[0] && swMsgs[0].payload.html, '<p>hi</p>');
  H.check('popup 不再自己给标签页发消息', sent.length, 0);
  H.check('textarea cleared after success', ta.value, '');

  // ── 标题输入框：与 bridge 共用 injectNow 契约的 title 字段 ──
  // 留空必须传空串（不是 undefined），content.js 据此判断「未提供」而不覆盖原标题
  const titleInput = doc.getElementById('quickTitle');
  H.checkTrue('quickTitle input present', !!titleInput);
  titleInput.value = '弹窗标题';
  typeHtml('<p>t</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('title forwarded to service worker', swMsgs[swMsgs.length - 1].payload.title, '弹窗标题');

  // 只有空格 -> trim 后视为未提供，传空串
  titleInput.value = '   ';
  typeHtml('<p>t2</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('whitespace-only title becomes empty string', swMsgs[swMsgs.length - 1].payload.title, '');

  // 空标题 -> 空串，content.js 回退到侧边栏已填的标题
  titleInput.value = '';
  typeHtml('<p>t3</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('empty title is empty string not undefined', swMsgs[swMsgs.length - 1].payload.title, '');
  H.check('empty title still sends html', swMsgs[swMsgs.length - 1].payload.html, '<p>t3</p>');

  // 注入成功后标题框也要清掉，避免下一篇残留
  titleInput.value = '会被清掉';
  typeHtml('<p>t4</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('title cleared after success', titleInput.value, '');

  // ── response contract: service worker 的 reason 决定 popup 的文案 ──
  const alerts = [];
  w.alert = (m) => alerts.push(m);

  // 1) injected：正文已写进编辑器
  swResp = { ok: true, reason: 'injected', detail: '正文已写入公众号编辑器。' };
  typeHtml('<p>a</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('注入请求走 mpImport', swMsgs[swMsgs.length - 1].type, 'mpImport');
  H.checkContains('injected alert says 已注入编辑器正文', alerts[alerts.length - 1], '已注入编辑器正文');
  H.check('textarea cleared after real inject', ta.value, '');

  // 2) queued：编辑器没开，SW 会自己打开并自动注入
  swResp = { ok: true, reason: 'queued', detail: '已排队并打开编辑器页面，打开后会自动注入。' };
  typeHtml('<p>b</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.checkContains('queued alert says 自动注入', alerts[alerts.length - 1], '自动注入');
  H.check('textarea cleared after queued', ta.value, '');

  // 3) sidebar_only：只填了面板，没注入正文
  swResp = { ok: true, reason: 'sidebar_only', detail: '已填入编辑器面板，请在编辑器中点「注入到正文」完成注入。' };
  typeHtml('<p>c</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.checkContains('fallback alert mentions 注入到正文', alerts[alerts.length - 1], '注入到正文');
  H.check('textarea cleared after fallback', ta.value, '');

  // 4) 硬失败 -> textarea 不能被清掉
  swResp = { ok: false, reason: 'no_editor_area', detail: '编辑器未找到正文编辑区。' };
  typeHtml('<p>keepme</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('failed response keeps textarea', ta.value, '<p>keepme</p>');
  H.checkContains('failure alert shows detail', alerts[alerts.length - 1], '编辑器未找到正文编辑区');

  // 5) lastError（连不上扩展后台）-> 提示并保留输入
  swResp = null;
  w.chrome.runtime.lastError = { message: 'Could not establish connection.' };
  typeHtml('<p>d</p>');
  doc.getElementById('quickInjectBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.checkContains('lastError alert mentions 无法连接', alerts[alerts.length - 1], '无法连接');
  H.check('lastError keeps textarea', ta.value, '<p>d</p>');
  w.chrome.runtime.lastError = null;

  // open editor when absent
  //
  // URL **必须带 token**：微信的编辑器页少了 token 会跳「请重新登录」，
  // 正文区永远不渲染（真机实测 ProseMirror 数量为 0）。
  // token 从任意已打开的 mp 页面 URL 里取——这里用后台主页当来源。
  tabsResult = [{ id: 4, url: 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=TOK123' }];
  doc.getElementById('openEditorBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('creates editor tab', created.length, 1);
  H.checkContains('created url is appmsg_edit_v2', created[0].url, 'appmsg_edit_v2');
  H.checkContains('created url uses type=10（77 会报 200004）', created[0].url, 'type=10');
  H.checkContains('created url carries token（否则微信跳「请重新登录」）',
    created[0].url, 'token=TOK123');
  H.checkContains('created url carries lang', created[0].url, 'lang=zh_CN');

  // open editor when present -> focus
  tabsResult = [{ id: 3, url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2' }];
  doc.getElementById('openEditorBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('focuses existing editor', updated.length, 1);

  // 「改已有文章」的编辑器形态是 appmsg_edit&type=77&appmsgid=...，
  // 旧代码只匹配 appmsg_edit_v2，会漏掉这种 → 多开一个标签页。
  tabsResult = [{ id: 5, url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&appmsgid=100000584&token=T9' }];
  const createdBefore = created.length;
  const updatedBefore = updated.length;
  doc.getElementById('openEditorBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.checkTrue('appmsg_edit 变体也被认成编辑器（聚焦它）',
    updated.length === updatedBefore + 1 && updated[updated.length - 1].id === 5);
  H.check('appmsg_edit 变体：没有新建标签页', created.length, createdBefore);

  // 后台主页不算编辑器
  tabsResult = [{ id: 6, url: 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=T10' }];
  const createdBefore2 = created.length;
  const updatedBefore2 = updated.length;
  doc.getElementById('openEditorBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('后台主页不算编辑器（会开新的编辑器页）', created.length, createdBefore2 + 1);
  H.check('后台主页不算编辑器（没有去聚焦它）', updated.length, updatedBefore2);
  H.check('focus id', updated[0].id, 3);

  // ── 拖拽兜底：稿件文件（v2 JSON / 裸 HTML）→ importDraftFile（Task 8）──
  //
  // popup 的兜底通道：把稿件文件拖进 popup，走与 native messaging 完全相同的 SW
  // 路由（importDraftFile → handleDraft）。两条边界：v2 JSON 原样转发（字段一个
  // 都不能改，规则引擎要用 platform/title/images），其余一律包成 wechat v2 稿件。
  //
  // 位置说明：本组必须在下面「cache count reflects storage」那次 DOMContentLoaded
  // 重派发**之前**跑——重派发会再注册一份 drop/change 监听（本文件既有约定：
  // 之后的断言都是幂等的所以无害），而拖拽断言数的是消息条数，双监听会让一次
  // drop 发两条 importDraftFile。
  const importMsgs = () => swMsgs.filter((m) => m.type === 'importDraftFile');
  const dropZone = doc.getElementById('mpi-drop-zone');
  const fileInput = doc.getElementById('mpi-file-input');
  const dropStatus = doc.getElementById('mpi-drop-status');
  const hostStatus = doc.getElementById('mpi-host-status');
  const failedRow = doc.getElementById('mpi-failed-row');
  const failedStatus = doc.getElementById('mpi-failed-status');

  H.checkTrue('drop zone present', !!dropZone);
  H.checkTrue('file input present', !!fileInput);
  H.check('file input accept', fileInput.getAttribute('accept'), '.json,.html');
  H.checkContains('drop zone mentions 点击选择文件', dropZone.textContent, '或点击选择文件');
  H.checkTrue('host status element present', !!hostStatus);
  H.checkTrue('failed ledger element present', !!failedStatus);

  // 拖放/选择文件的辅助：构造 File 派发 drop / change。FileReader 读文本是异步的，
  // 派发后等一个宏任务再断言（与既有测试的 50ms 节拍一致）。
  const dropFile = async (name, text) => {
    const ev = new w.Event('drop', { bubbles: true, cancelable: true });
    ev.dataTransfer = { files: [new w.File([text], name)] };
    dropZone.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 50));
  };
  const pickFile = async (name, text) => {
    Object.defineProperty(fileInput, 'files', {
      value: [new w.File([text], name)], configurable: true
    });
    fileInput.dispatchEvent(new w.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
  };

  // ① 拖入 v2 JSON：payload 原样转发（id/title/html 一个字段都不能改）
  const v2Payload = {
    version: 2, platform: 'wechat', id: 'drag-json-1',
    title: '稿件标题', html: '<h1>题目</h1><p>正文</p>'
  };
  importResp = { ok: true, reason: 'queued' };
  await dropFile('draft.json', JSON.stringify(v2Payload));
  H.check('json forwarded', importMsgs()[0].type, 'importDraftFile');
  H.check('payload intact', importMsgs()[0].payload.id, v2Payload.id);
  H.check('json payload html intact', importMsgs()[0].payload.html, v2Payload.html);
  H.check('json payload title intact', importMsgs()[0].payload.title, v2Payload.title);
  H.checkContains('queued receipt', dropStatus.textContent, '已打开编辑器，内容会自动填入');

  // ② 拖入裸 HTML：包成 wechat v2 稿件（version/platform/title 缺省值）
  await dropFile('a.html', '<h1>t</h1><p>b</p>');
  H.check('html wrapped', importMsgs()[1].payload.html, '<h1>t</h1><p>b</p>');
  H.check('html platform default', importMsgs()[1].payload.platform, 'wechat');
  H.check('html version default', importMsgs()[1].payload.version, 2);
  H.check('html title default', importMsgs()[1].payload.title, '');

  // ②b 非 v2 的 JSON（旧版/缺 version）与坏 JSON 都按裸 HTML 包装——规则引擎只认
  //     v2，把旧结构原样发过去只会拿到看不懂的失败。
  await dropFile('old.json', JSON.stringify({ version: 1, html: '<p>旧</p>' }));
  H.check('non-v2 json wrapped', importMsgs()[2].payload.html,
    JSON.stringify({ version: 1, html: '<p>旧</p>' }));
  await dropFile('broken.json', '{oops');
  H.checkContains('broken json wrapped as html', importMsgs()[3].payload.html, '{oops');

  // ③ 「点击选择文件」走同一条路（change 事件，隐藏 input 承接）
  await pickFile('c.html', '<p>change</p>');
  H.check('change event also forwards',
    importMsgs()[importMsgs().length - 1].payload.html, '<p>change</p>');
  // 选中后必须重置 value：不重置的话，浏览器只在 value **变化**时派发
  // change，同一个文件第二次选不会触发（用户以为点了没反应）。
  H.check('file input value reset after pick (same file re-pickable)',
    fileInput.value, '');

  // ③b 拖放区高亮不抖：在拖放区与子元素之间移动时，dragenter/dragleave
  //     会**交替**触发（子元素的事件冒泡到拖放区）。旧实现「一 dragleave
  //     就撤高亮」会让指针每越过一个子元素边界就闪一下。现在用进入计数器：
  //     只有计数归零（真正离开拖放区）才撤。
  {
    const kid1 = dropZone.firstElementChild;
    const kid2 = dropZone.lastElementChild;
    const fire = (el, type) => el.dispatchEvent(new w.Event(type, { bubbles: true, cancelable: true }));
    fire(dropZone, 'dragenter');
    H.check('dragenter highlights zone', dropZone.classList.contains('is-dragover'), true);
    // 真实浏览器的顺序：进入子元素先 dragenter(子，冒泡)、再 dragleave(区)。
    fire(kid1, 'dragenter');
    fire(dropZone, 'dragleave');
    H.check('dragleave onto a child keeps highlight (no flicker)',
      dropZone.classList.contains('is-dragover'), true);
    fire(kid2, 'dragenter');
    fire(kid1, 'dragleave');
    H.check('dragleave between children keeps highlight',
      dropZone.classList.contains('is-dragover'), true);
    // 最后一次 dragleave（真正离开拖放区）才撤高亮。
    fire(kid2, 'dragleave');
    H.check('final dragleave clears highlight',
      dropZone.classList.contains('is-dragover'), false);
    // drop 之后计数器归零：「拖出去又拖回来」时计数不错半拍，
    // 高亮不会提前消失。
    fire(dropZone, 'dragenter');
    fire(kid1, 'dragenter');
    await dropFile('reset.html', '<p>reset</p>');
    H.check('drop clears highlight and resets the counter',
      dropZone.classList.contains('is-dragover'), false);
    fire(dropZone, 'dragenter');
    H.check('re-enter after drop highlights again',
      dropZone.classList.contains('is-dragover'), true);
    fire(dropZone, 'dragleave');
  }

  // ④ 回执渲染：queued / no_token / unsupported_platform / empty / 其他
  importResp = { ok: false, reason: 'no_token', detail: '没有找到公众号后台的登录凭据，无法打开编辑器。请先登录。' };
  await dropFile('d.json', JSON.stringify(v2Payload));
  H.checkContains('no_token receipt', dropStatus.textContent, '登录');
  importResp = { ok: false, reason: 'unsupported_platform', detail: '小红书发布链路尚未接入' };
  await dropFile('e.json', JSON.stringify({ version: 2, platform: 'xhs', id: 'x', html: '<p>甲</p>' }));
  H.checkContains('unsupported_platform receipt', dropStatus.textContent, '小红书发布链路尚未接入');
  importResp = { ok: false, reason: 'empty', detail: '稿件没有正文内容' };
  await dropFile('f.json', JSON.stringify({ version: 2, platform: 'wechat', id: 'y' }));
  H.checkContains('empty receipt', dropStatus.textContent, '文件里没有可注入的内容');
  importResp = { ok: false, reason: 'queue_failed', detail: '无法打开编辑器或写入排队数据：boom' };
  await dropFile('g.json', JSON.stringify(v2Payload));
  H.checkContains('other failure receipt', dropStatus.textContent, '送入失败');
  H.checkContains('other failure detail', dropStatus.textContent, 'boom');

  // ⑤ lastError（连不上扩展后台）→ 明确提示，不挂断
  w.chrome.runtime.lastError = { message: 'Could not establish connection.' };
  await dropFile('h.json', JSON.stringify(v2Payload));
  H.checkContains('lastError receipt', dropStatus.textContent, '无法连接');
  w.chrome.runtime.lastError = null;

  // ⑥ 宿主连接状态：hostStatus 回执渲染（未连接 / 已连接两态）
  hostStatusResp = { connected: false, build: 'stub' };
  doc.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 50));
  H.checkContains('status shows unconnected', hostStatus.textContent, '未连接');
  hostStatusResp = { connected: true, build: '0.3.0-draft-routing' };
  doc.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 50));
  H.checkContains('status shows connected', hostStatus.textContent, '已连接');
  H.check('hostStatus message sent', hostMsgs.length >= 1, true);
  H.check('hostStatus asks the right type', hostMsgs[hostMsgs.length - 1].type, 'hostStatus');

  // ⑦ 失败台账：mp_injector_failed 非空 → 状态区显示 detail + reason（Task 5 裁决的
  //    xhs/失败可见性落点）。只读不写：清理由是 SW 在成功路径做的，popup 成功后
  //    重读一次即可，不能留着过期的「上篇失败」吓唬用户。
  store['mp_injector_failed'] = {
    id: 'f1', reason: 'unsupported_platform',
    detail: '小红书发布链路尚未接入', at: 1
  };
  doc.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 50));
  H.checkContains('failed ledger shows detail', failedStatus.textContent, '小红书发布链路尚未接入');
  H.checkContains('failed ledger shows reason', failedStatus.textContent, 'unsupported_platform');
  H.check('failed ledger row visible', failedRow.hidden, false);
  delete store['mp_injector_failed'];
  importResp = { ok: true, reason: 'queued' };
  await dropFile('i.json', JSON.stringify(v2Payload));
  H.check('failed ledger refreshed after success', failedStatus.textContent, '');
  H.check('failed ledger row hidden after success', failedRow.hidden, true);
  doc.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 50));
  H.check('failed ledger empty when no record', failedStatus.textContent, '');
  H.check('failed ledger row hidden when empty', failedRow.hidden, true);

  // ⑧ 拖到拖放区之外：浏览器默认会把文件**导航进 popup**（面板变成文件查看器），
  //    必须拦掉；且不当作一次导入（不往 SW 发消息）。
  const importsBefore = importMsgs().length;
  const outsideOver = new w.Event('dragover', { bubbles: true, cancelable: true });
  doc.body.dispatchEvent(outsideOver);
  H.check('dragover outside zone prevented', outsideOver.defaultPrevented, true);
  const outsideDrop = new w.Event('drop', { bubbles: true, cancelable: true });
  outsideDrop.dataTransfer = { files: [new w.File(['<p>x</p>'], 'outside.html')] };
  doc.body.dispatchEvent(outsideDrop);
  await new Promise((r) => setTimeout(r, 50));
  H.check('drop outside zone prevented', outsideDrop.defaultPrevented, true);
  H.check('drop outside zone sends nothing', importMsgs().length, importsBefore);

  // cache count reflects storage. Re-dispatch DOMContentLoaded only: calling
  // w.eval(js) again would register a SECOND copy of every listener, so each
  // later click would fire twice. The assertions after this point are
  // idempotent, so the duplicated init listener is harmless.
  store['mp_injector_uploaded_images'] = { a: 1, b: 2, c: 3 };
  doc.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise(r => setTimeout(r, 50));
  H.check('cache count 3', doc.getElementById('cacheCount').textContent, '已缓存 3 张图片');

  // clear cache
  doc.getElementById('clearCacheBtn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('cache cleared', store['mp_injector_uploaded_images'], undefined);
  H.check('cache label reset', doc.getElementById('cacheCount').textContent, '已缓存 0 张图片');

  // ── popup 注入成功后**不**自动关闭 ──
  //
  // 想过「注入完自动关掉 popup」（它正好挡在编辑器前面），但关闭的时机很难
  // 做对：window.close() 会立刻销毁 target，调用方可能拿不到结果；
  // chrome.windows.remove 在某些环境下会把整个浏览器窗口关掉。而且用户
  // 需要看一眼「✅ 已注入」的提示。所以保留 popup，由用户点 ×。
  H.check('popup 注入成功后不自动关闭（closedByPopup 应为 false）', closedByPopup, false);

  // ══════════════════════════════════════════════════════
  // weui 视觉语言：弹窗的令牌 + 用法
  // ══════════════════════════════════════════════════════
  //
  // 弹窗是**另一处**内联样式的实现（plugin/popup/popup.html），所以它的
  // 配色得单独守一遍。跨两处的**字值一致性**由 tests/t_weui_tokens.js 守
  // （parity），这里守的是「弹窗真的把令牌用上了」。
  //
  // 为什么自己解析而不是用 getComputedStyle：jsdom **不解析 var()**——
  // getComputedStyle 会把 "var(--mpi-accent)" 原样吐回来。所以这里从
  // 样式表文本里读声明，再按 :root 的令牌表把 var() 替换掉——等价于
  // 浏览器做完变量替换后的结果。
  console.log('--- weui 令牌与用法 ---');
  {
    const styleText = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';

    // :root 里的自定义属性 = 令牌表。
    const tokenMap = {};
    const rootBlock = (styleText.match(/:root\s*\{([\s\S]*?)\}/) || [])[1] || '';
    const tokRe = /(--mpi-[a-z0-9-]+)\s*:\s*([^;]+);/gi;
    let m;
    while ((m = tokRe.exec(rootBlock))) tokenMap[m[1]] = m[2].trim();

    // 找到某条规则的声明体（按选择器文本匹配第一处）。
    function ruleBody(selector) {
      const i = styleText.indexOf(selector + ' {');
      if (i < 0) return null;
      let depth = 0, j = styleText.indexOf('{', i);
      const start = j + 1;
      for (; j < styleText.length; j++) {
        if (styleText[j] === '{') depth++;
        else if (styleText[j] === '}') { depth--; if (!depth) break; }
      }
      return styleText.slice(start, j);
    }

    // 把一条声明里的 var() 替换成令牌值（最多递归 5 层）。
    function resolve(value) {
      let v = String(value == null ? '' : value).trim();
      for (let i = 0; i < 5 && v.indexOf('var(') !== -1; i++) {
        v = v.replace(/var\(\s*(--mpi-[a-z0-9-]+)\s*\)/gi, (all, name) =>
          tokenMap[name] !== undefined ? tokenMap[name] : all);
      }
      return v;
    }

    // 读某条规则里某个属性的**解析后**值。
    function prop(selector, name) {
      const body = ruleBody(selector);
      if (body == null) return null;
      // 先去掉注释：注释里也可能有分号/冒号，留着会干扰声明的切分。
      const clean = body.replace(/\/\*[\s\S]*?\*\//g, '');
      const re = new RegExp('(?:^|;)\\s*' + name.replace(/[-]/g, '\\-') +
        '\\s*:\\s*([^;]+)', 'i');
      const hit = re.exec(clean);
      return hit ? resolve(hit[1]) : null;
    }

    // ── 令牌表本身 ──
    H.check('brand token = weui BRAND #07C160', tokenMap['--mpi-accent'], '#07C160');
    H.check('page token = weui 页面底 #EDEDED', tokenMap['--mpi-page'], '#EDEDED');
    H.check('surface token = 输入底 #F7F7F7', tokenMap['--mpi-surface'], '#F7F7F7');
    H.check('line token = weui SEPARATOR-0', tokenMap['--mpi-line'], 'rgba(0, 0, 0, 0.1)');
    H.check('ink token = weui FG-0', tokenMap['--mpi-ink'], 'rgba(0, 0, 0, 0.9)');
    H.check('radius token = 8px', tokenMap['--mpi-radius'], '8px');

    // ── 用法：主按钮绿、输入框浅灰、圆角 8px、底色 14px ──
    H.check('主按钮底色 = 品牌绿', prop('.quick-inject .btn-primary', 'background'), '#07C160');
    H.check('主按钮字色 = 白', prop('.quick-inject .btn-primary', 'color'), '#FFFFFF');
    H.check('主按钮圆角 = 8px', prop('.quick-inject .btn-primary', 'border-radius'), '8px');
    H.check('禁用态主按钮底色 = accent-dim', prop('.quick-inject .btn-primary:disabled', 'background'), 'rgba(7, 193, 96, 0.1)');
    H.check('输入框底色 = 浅灰 #F7F7F7', prop('.quick-inject input', 'background'), '#F7F7F7');
    H.check('输入框圆角 = 8px', prop('.quick-inject input', 'border-radius'), '8px');
    H.check('输入框字号 = 14px', prop('.quick-inject input', 'font-size'), '14px');
    H.check('代码输入框底色 = 浅灰 #F7F7F7', prop('.quick-inject textarea', 'background'), '#F7F7F7');
    H.check('代码输入框圆角 = 8px', prop('.quick-inject textarea', 'border-radius'), '8px');
    H.check('页面底色 = weui 页面灰 #EDEDED', prop('body', 'background'), '#EDEDED');
    H.check('页面基准字号 = 14px', prop('body', 'font-size'), '14px');
    H.check('标题字号 = 17px', prop('.header h1', 'font-size'), '17px');
    H.check('标题栏底色 = 白', prop('.header', 'background'), '#FFFFFF');
    H.check('标题栏分隔线 = 1px solid rgba(0,0,0,0.1)',
      prop('.header', 'border-bottom'), '1px solid rgba(0, 0, 0, 0.1)');
    H.check('cell 行分隔线 = 1px solid rgba(0,0,0,0.1)',
      prop('.row', 'border-bottom'), '1px solid rgba(0, 0, 0, 0.1)');
    H.check('拖放区底色 = 浅灰 #F7F7F7', prop('.mpi-drop-zone', 'background'), '#F7F7F7');
    H.check('拖放区圆角 = 8px', prop('.mpi-drop-zone', 'border-radius'), '8px');
    H.check('页脚字号 = 12px', prop('.footer', 'font-size'), '12px');
    H.check('页脚不再用等宽字体（去掉深色主题的等宽元信息）',
      /font-family/.test(prop('.footer', 'font-family') || '') ? false : true, true);

    // ── 深色主题残留 ──
    ['0C0D10', '6E9BFF', 'A9C4FF', 'ECEDEF', '9C9DA6', '83848E', '131418',
      'FF8A7A', 'F5C344', 'Songti SC', 'linear-gradient(150deg'].forEach(n => {
      H.checkNotContains('popup 样式里没有「' + n + '」', styleText, n);
    });

    // ── 不出横向滚动条（真机验收发现的坑）──
    //
    // 真实扩展弹窗窗口 = **内容宽 360px**，而 Windows 上**纵向滚动条还要
    // 再占掉 ~15px**。之前 body 写死 `width: 360px`，于是内容区只剩 345px，
    // body 溢出 15px → 底部多出一条**横向滚动条**（截图里看得见）。
    //
    // 修法是「按可用宽度收敛」，不是拿固定高度硬裁内容：
    //   body { width: 360px; max-width: 100% }  ← 窗口再窄就跟着收
    //   html { overflow-x: hidden }              ← 兜底，任何情况都不出横滚
    H.check('body 期望宽度 = 360px', prop('body', 'width'), '360px');
    H.check('body 按可用宽度收缩（max-width: 100%）', prop('body', 'max-width'), '100%');
    H.check('html 横向不滚动（兜底 overflow-x: hidden）', prop('html', 'overflow-x'), 'hidden');
    H.check('body 没有固定高度硬裁内容',
      /^\s*\d+px\s*$/.test(prop('body', 'height') || '') ? false : true, true);
    H.check('body 高度用 min-height（内容多高就多高）',
      /min-height/.test(ruleBody('body') || '') ? true : false, true);

    // ── 主按钮图标是**单色** SVG，不是彩色 emoji ──
    //
    // 之前按钮里写的是 '✉️'（U+2709 + U+FE0F）——那是**系统彩色字形**，
    // 在微信绿实心按钮上是个粉红/蓝色的小信封，跟 weui 的单色语言打架，
    // 而且各平台长相还不一样。改成内联 SVG（stroke=currentColor）：
    // 图标颜色 = 文字颜色 = 白。
    const btnHtml = (html.match(/<button id="quickInjectBtn"[\s\S]*?<\/button>/) || [''])[0];
    H.checkContains('主按钮里是内联 SVG 图标', btnHtml, '<svg');
    H.checkContains('主按钮图标走 currentColor（跟文字同色）', btnHtml, 'stroke="currentColor"');
    H.checkNotContains('主按钮没有 \u2709 彩色 emoji', btnHtml, '\u2709');
    const btnText = (doc.getElementById('quickInjectBtn').textContent || '').trim();
    H.check('主按钮文字 = 注入到编辑器', btnText, '注入到编辑器');
    H.check('主按钮文字里没有彩色 emoji',
      /[\u2709\u2705\uFE0F]/.test(btnText) ? false : true, true);
    H.check('主按钮是 inline-flex（图标与文字同行居中）',
      prop('.quick-inject .btn-primary', 'display'), 'inline-flex');
    // 整个 popup（HTML + JS）都不该再有彩色 emoji（注释里的不算）。
    const jsNoComment = js.replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    H.check('popup.html 里没有彩色 emoji（✉ / ✅ / VS16）',
      /[\u2709\u2705\uFE0F]/.test(html) ? false : true, true);
    H.check('popup.js 里没有彩色 emoji（✉ / ✅ / VS16）',
      /[\u2709\u2705\uFE0F]/.test(jsNoComment) ? false : true, true);

    // ── 可访问性：focus 圈用品牌绿 ──
    H.checkContains('输入框 focus 用品牌绿边框',
      ruleBody('.quick-inject input:focus') || '', 'var(--mpi-accent)');
    H.checkContains('主按钮 focus 有可见 focus 圈',
      ruleBody('.quick-inject .btn-primary:focus-visible') || '', 'var(--mpi-ring)');
    H.checkContains('有 reduced-motion 降级',
      styleText, 'prefers-reduced-motion');
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
