// 「总是新开一个编辑器标签页」这条新契约的共用工具。
//
// 背景：service worker 的 handleImport 现在**总是** chrome.tabs.create 一个
// 新的编辑器标签页，把产物写进 storage 并带上 targetTabId；只有那个新页的
// content script 会消费它（它先向 SW 问自己的 tabId，再比对 targetTabId）。
// 原先开着的编辑器页**不再**被注入。
//
// 于是断言的对象从「原来那个页」换成了「新开的那个页」，而原来那个页
// 反而要断言「它还是空的」——证明插件没有劫持用户正在写的稿子。
//
// 为什么单独一个文件：四个 suite 要做同一件事（找新页、等注入、读正文），
// 抄四遍必然漂移——抽出来只有一份实现，改契约时只改一处。
'use strict';

// 假编辑器 URL 必须带 token。
//
// 为什么：service worker 从**已打开的** mp 页面里提取登录凭据（token=），
// 再把它拼进新开的编辑器页 URL。真机上少了 token，微信直接跳「请重新登录」，
// 正文区（ProseMirror）永远不渲染，插件也就永远等不到编辑器——表现是
// 「点了导入，编辑器打开了，但里面什么都没有」。
//
// 假服务器本来就会忽略 query 参数，带上 token 只是让测试环境与真机一致，
// 顺带把 service worker 的 token 提取路径覆盖到。
const TOKEN = '522370588';

function editorUrl() {
  return 'https://mp.weixin.qq.com/cgi-bin/appmsg'
    + '?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77'
    + '&token=' + TOKEN + '&lang=zh_CN';
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 假编辑器的**官方 JSAPI 桩**，拼进假编辑器 HTML 的 </body> 前。
//
// 为什么必须有它：插件的注入顺序是「先走官方 mp_editor_insert_html，
// 不可用再回退 execCommand('insertHTML')」。而回退路径对含 SVG 交互的
// 产物是**致命的**——execCommand 走 ProseMirror 的 schema 解析，schema 不认
// <svg>，整棵子树被丢弃（真机实测 svg 5→0 / foreignObject 17→0 / animate 19→0）。
// 所以 content.js 在回退前会主动抛错，不再静默写出坏内容。
//
// 没有这个桩时，假编辑器只能走回退 → 被拦 → 正文永远不落地，
// 于是所有「编辑器收到文章」的断言全红。桩让 E2E 继续验证**真机真正走的
// 那条官方通道**，而不是验证一条已知会毁内容的路径。
//
// 桩必须写在页面自己的 <script> 里：service worker 是用
// chrome.scripting.executeScript({world:'MAIN'}) 调它的，只有 MAIN world
// 的页面脚本才算数（content script 的隔离世界读不到它）。
function jsApiStub() {
  return [
    '<script>',
    '(function () {',
    '  function body() {',
    '    return document.querySelector(".rich_media_content .ProseMirror")',
    '      || document.querySelector(".ProseMirror");',
    '  }',
    '  window.__MP_Editor_JSAPI__ = {',
    '    invoke: function (o) {',
    '      var name = o && o.apiName;',
    '      var p = (o && o.apiParam) || {};',
    '      var ok = function (res) { if (o && o.sucCb) o.sucCb(res || {}); };',
    '      var bad = function (err) { if (o && o.errCb) o.errCb(err || {}); };',
    '      try {',
    '        if (name === "mp_editor_get_isready") { ok({ isNew: true, isReady: true }); return; }',
    '        if (name === "mp_editor_insert_html") {',
    '          var el = body();',
    '          if (!el) { bad({ err_msg: "no-editor" }); return; }',
    '          // 官方语义是**追加**（不覆盖已有正文），桩照抄这个语义。',
    '          var d = document.createElement("div");',
    '          d.innerHTML = p.html || "";',
    '          while (d.firstChild) el.appendChild(d.firstChild);',
    '          el.dispatchEvent(new Event("input", { bubbles: true }));',
    '          ok({});',
    '          return;',
    '        }',
    '        if (name === "mp_editor_get_content") { var e2 = body(); ok({ content: e2 ? e2.innerHTML : "" }); return; }',
    '        if (name === "mp_editor_set_content") { var e3 = body(); if (e3) e3.innerHTML = p.html || ""; ok({}); return; }',
    '        bad({ err_msg: "unsupported:" + name });',
    '      } catch (err) { bad({ err_msg: String(err && err.message) }); }',
    '    }',
    '  };',
    '})();',
    '</script>'
  ].join('\n');
}

// 假编辑器底部的「操作条」按钮 + 点击计数器。
//
// 为什么必须有：自动存草稿（saveDraft）要在正文注入成功后替用户点一下微信
// 编辑器底部的「保存为草稿」。真机上那个按钮是 pageAction，**没有已知选择器**，
// 只能按可见文案找——于是 E2E 必须有一个真的可点按钮，才能证明
// 「按文案找 → 点下去」这条路是通的，而不是只在 node 里对字符串做断言。
//
// 三个按钮对应三种结局，缺一个就测不出排除规则：
//   · #fake-save-draft「保存为草稿」——**应该**被点，点完自增 __savedDraftClicks；
//   · #fake-preview「预览」——不能被动；
//   · #fake-publish「发表」——更不能被动（那等于真发布）。
// 后两个各计一次数，断言「0 次」才算真的验到了排除规则。
//
// 容器用 .page_action：真机上这三个按钮就在这样一个容器里
// （docs/DOM_ANALYSIS.md §三「保存草稿 / 预览 / 发表 | pageAction」），
// 而 content.js 的 SAVE_DRAFT_SCOPES 第一层就是拿类名收敛范围的——
// 桩里放同一个类名，这一层才真的被测到（否则只测到全文兜底那条）。
//
// 为什么「保存为草稿」点了会把自己置灰：content.js 点完会观察 1.5 秒的页面
// 反馈（按钮置灰 / 移除 / 出现「已保存」字样）。真机微信会置灰，桩照抄这个
// 行为，否则 E2E 只能测到「点了」，测不到「点完页面有反应」。
function bottomActionStub() {
  return [
    '<div class=page_action id=fake-bottom-action>',
    '  <button id=fake-save-draft type=button>保存为草稿</button>',
    '  <button id=fake-preview type=button>预览</button>',
    '  <button id=fake-publish type=button>发表</button>',
    '</div>',
    '<script>',
    '(function () {',
    '  window.__savedDraftClicks = 0;',
    '  window.__previewClicks = 0;',
    '  window.__publishClicks = 0;',
    '  function bind(id, key, disable) {',
    '    var b = document.getElementById(id);',
    '    if (!b) return;',
    '    b.addEventListener("click", function () {',
    '      window[key] = (window[key] || 0) + 1;',
    '      if (disable) b.disabled = true;',
    '    });',
    '  }',
    '  bind("fake-save-draft", "__savedDraftClicks", true);',
    '  bind("fake-preview", "__previewClicks", false);',
    '  bind("fake-publish", "__publishClicks", false);',
    '})();',
    '</script>'
  ].join('\n');
}

function isEditorPage(page) {
  try { return (page.url() || '').indexOf('appmsg_edit') >= 0; } catch (e) { return false; }
}

function pageId(page) {
  try { return page.target()._targetId; } catch (e) { return null; }
}

// browser.pages() 在 puppeteer 25 里是异步的（返回 Promise），
// 所以这几个取页面的函数一律 async。
async function editorPages(browser) {
  const pages = await browser.pages();
  return pages.filter(isEditorPage);
}

// 点击之前记下当前所有编辑器页的 id 集合。
// 之后用差集找出「新开的那一个」。
async function snapshotEditorIds(browser) {
  const ids = new Set();
  for (const p of await editorPages(browser)) ids.add(pageId(p));
  return ids;
}

// 等新开的那个编辑器页出现：差集 = 新开的那个。
//
// 为什么不用「最后一个」：browser.pages() 的顺序不保证是打开顺序；而且
// 新页在导航提交之前 url() 还是 about:blank，只有导航完成它才会被
// 认成编辑器页——这正是我们要等的时刻。
async function waitForFreshEditorPage(browser, beforeIds, timeoutMs) {
  const t0 = Date.now();
  const limit = timeoutMs || 30000;
  while (Date.now() - t0 < limit) {
    await sleep(400);
    const pages = await browser.pages();
    const fresh = pages.filter(p => isEditorPage(p) && !beforeIds.has(pageId(p)));
    if (fresh.length) return fresh[fresh.length - 1];
  }
  return null;
}

// 读一个编辑器页的正文区状态。
//
// 正文区的定位跟 content.js 的 findEditor() 保持一致：优先
// .rich_media_content .ProseMirror（真实后台的确定特征），退回裸
// .ProseMirror（假编辑器只有一个正文区 ProseMirror）。
async function readEditor(page) {
  return page.evaluate(() => {
    const pm = document.querySelector('.rich_media_content .ProseMirror')
      || document.querySelector('.ProseMirror');
    const t = document.getElementById('title');
    const te = document.querySelector('.title-editor__input .ProseMirror');
    return {
      pmLen: pm ? pm.innerHTML.length : 0,
      html: pm ? pm.innerHTML : '',
      title: t ? t.value : '',
      visibleTitle: te ? te.innerText.trim() : ''
    };
  }).catch(() => null);
}

// 轮询等正文区被注入完。
//
// 为什么轮询而不是死等固定时长：新开的页要等正文区渲染（真机约 7.7s）
// 再自动注入，固定时长不是太快就是太慢。
//
// 判据：
//   · 给了 contains（内容标记）→ 以标记为准，minLen 只是可选的下限。
//     短载荷（例如 popup 里的一个 <p>）撑不到 200 字节，用长度卡会误判。
//   · 没给 contains → 以长度为准，默认 200 字节（真实渲染出来的正文都在
//     几千字节以上，200 足够区分「注入成功」与「还是空的占位符」）。
async function waitForEditor(page, opts) {
  const o = opts || {};
  const contains = o.contains || '';
  const minLen = o.minLen == null ? (contains ? 0 : 200) : o.minLen;
  const limit = o.timeoutMs || 30000;
  const t0 = Date.now();
  let state = null;
  while (Date.now() - t0 < limit) {
    await sleep(800);
    state = await readEditor(page);
    if (!state) continue;
    if (state.pmLen > minLen && (!contains || state.html.indexOf(contains) >= 0)) {
      return state;
    }
  }
  return state;
}

// ── 假编辑器页面 ───────────────────────────────────────────────

// 假编辑器的页面 HTML。
//
// 为什么默认带官方 JSAPI 桩：真机上微信后台一定有官方通道，插件的注入
// 优先走它。没有桩的假编辑器等于逼插件走「官方通道不可用 → execCommand
// 回退」那条降级路径，而那条路径对含 SVG 的产物是致命的（见 jsApiStub
// 的注释）。只有专门要覆盖回退分支的 suite（verify2）才传 { stub:false }，
// 其余 suite 都要验真机真正走的那条官方通道。
//
// 为什么 markup 必须跟各 suite 里的本地 editorHtml() 一致：假编辑器要长成
// 「微信后台正文区」的样子（textarea#title、占位 div、ProseMirror 正文区 +
// trailingBreak 空段），插件的 findEditor() 与所有断言都靠这些特征认它。
//
// 底部还会追加一条操作条（bottomActionStub：保存为草稿/预览/发表 + 点击计数），
// 供 saveDraft 链路用。**纯追加**：加在正文区之后、JSAPI 桩之前，
// 不改上面任何一行的结构与选择器，既有 suite 的断言一个都不受影响。
function editorHtml(opts) {
  const o = opts || {};
  const lines = [
    '<!DOCTYPE html><html><head><meta charset=utf-8><title>editor</title></head><body>',
    '<textarea id=title></textarea>',
    '<div class=editor_content_placeholder>ph</div>',
    '<div class=ProseMirror contenteditable=true><section><span leaf><br class=ProseMirror-trailingBreak></span></section></div>',
    bottomActionStub()
  ];
  if (o.stub !== false) lines.push(jsApiStub());
  lines.push('</body></html>');
  return lines.join('\n');
}

// 页内探针：一次读出「按钮文案」和「正文区 HTML」。
//
// 为什么下面每个 page.evaluate 里都要**各写一遍**这段探针，而不是在 Node
// 侧定义一个函数传进去：puppeteer 是把函数源码序列化后在页面里执行的，
// 闭包里的外部函数**带不过去**（页内拿不到 Node 侧的作用域）。
//
// 为什么按钮文案要单独读：content.js 只改 .mpi-btn-label 那一个 span
// （直接写 button.textContent 会把旁边的 inline SVG 图标一起抹掉），所以
// 按钮自己的 textContent 里混着图标文本，不能当文案用。
//
// 为什么正文区要按 .rich_media_content .ProseMirror → .ProseMirror 的顺序找：
// 跟 content.js 的 findEditor() 以及 readEditor() 保持一致，读到的必须是
// **同一个元素**，否则断言的是另一块 DOM。

// 把内容写进侧栏输入框并触发冒泡的 input 事件。
//
// 为什么必须冒泡：content script 监听的是 input 事件，事件不冒泡它就收不到。
async function typeHtml(page, html) {
  return page.evaluate((h) => {
    const ta = document.getElementById('mpi-html-input');
    if (!ta) throw new Error('no #mpi-html-input');
    ta.value = h;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, html);
}

// 注入并等它落进正文区。
//
// 为什么判据是「按钮文案变成清空」而不是「正文长度够了」：文案由产品自己
// 在 await injectHTML() 兑现后才改（injected=true → 重渲染），所以它就是
// 产品给的「注入完成」信号，比任何外部猜测都准。
//
// 为什么永不抛错：E2E 里超时也是**结论**（红），不是崩溃（进程挂掉）。
// 抛异常会让 suite 停在第一个失败点，看不到后面还有没有别的问题。
async function injectAndWait(page, html, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs == null ? 30000 : o.timeoutMs;
  const marker = o.marker == null ? '' : o.marker;
  const t0 = Date.now();
  const res = { html: '', label: '', ok: false, elapsed: 0 };

  // ① 写输入框 + 触发 input
  try {
    await typeHtml(page, html);
  } catch (e) {
    res.error = 'input failed: ' + (e && e.message);
    res.elapsed = Date.now() - t0;
    return res;
  }

  // ② 等防抖（content script 收到 input 后防抖 300ms 才处理 HTML），
  //    再等按钮变回可点。
  //
  //    为什么还要等「图片处理中」消失：那张文案只在远程图还在传时挂着，
  //    此时按钮是 disabled 的，点下去什么也不会发生。
  await sleep(600);
  let ready;
  try {
    ready = await page.evaluate(async (limit) => {
      const btn = document.getElementById('mpi-inject-btn');
      if (!btn) return { ok: false, reason: 'no #mpi-inject-btn', label: '' };
      const probe = () => {
        const s = btn.querySelector('.mpi-btn-label');
        return ((s ? s.textContent : btn.textContent) || '').trim();
      };
      const t = Date.now();
      let lbl = '';
      while (Date.now() - t < limit) {
        lbl = probe();
        if (!btn.disabled && lbl.indexOf('图片处理中') < 0) {
          return { ok: true, label: lbl };
        }
        await new Promise(r => setTimeout(r, 100));
      }
      return {
        ok: false,
        reason: 'inject button never became ready',
        label: lbl,
        disabled: !!btn.disabled
      };
    }, timeoutMs);
  } catch (e) {
    res.error = 'ready wait failed: ' + (e && e.message);
    res.elapsed = Date.now() - t0;
    return res;
  }
  if (!ready.ok) {
    res.label = ready.label || '';
    res.error = ready.reason + (ready.disabled ? ' (button disabled)' : '');
    res.elapsed = Date.now() - t0;
    return res;
  }

  // ③ 点注入 + ④ 等文案变成「清空内容」
  let done;
  try {
    done = await page.evaluate(async (limit) => {
      const btn = document.getElementById('mpi-inject-btn');
      if (!btn) return { ok: false, reason: 'no #mpi-inject-btn', label: '', html: '' };
      const probe = () => {
        const s = btn.querySelector('.mpi-btn-label');
        const pm = document.querySelector('.rich_media_content .ProseMirror')
          || document.querySelector('.ProseMirror');
        return {
          label: ((s ? s.textContent : btn.textContent) || '').trim(),
          html: pm ? pm.innerHTML : ''
        };
      };
      btn.click();
      const t = Date.now();
      let st = probe();
      while (Date.now() - t < limit) {
        st = probe();
        if (st.label.indexOf('清空') >= 0) {
          return { ok: true, label: st.label, html: st.html };
        }
        await new Promise(r => setTimeout(r, 100));
      }
      return {
        ok: false,
        reason: 'label never reached 清空内容',
        label: st.label,
        html: st.html
      };
    }, timeoutMs);
  } catch (e) {
    res.error = 'inject wait failed: ' + (e && e.message);
    res.elapsed = Date.now() - t0;
    return res;
  }

  res.html = done.html || '';
  res.label = done.label || '';
  res.elapsed = Date.now() - t0;
  if (!done.ok) {
    res.error = done.reason;
    return res;
  }
  // ⑤ 给了 marker 就以 marker 为准：正文里没有它就是没注入成功，
  //    但要**把正文原样带回去**，调用方才知道到底落了什么进去。
  //
  //    为什么不在这里重试：重试会把「内容没落地」这个真问题掩盖成
  //    「多试几次就成功了」，绿了但没测到东西。
  if (marker && res.html.indexOf(marker) < 0) {
    res.ok = false;
    res.error = 'marker not found in editor: ' + marker;
    return res;
  }
  res.ok = true;
  return res;
}

// 点「清空内容」并等正文区回到空占位。
//
// 为什么点的是同一个按钮：按钮文案就是「下一个动作」——注入了就是清空，
// 没注入就是注入。所以清空走的是同一个按钮，不是另找一条路径。
//
// 为什么占位符要按「去掉所有空白」来比：源码里写的是 <span leaf>（无引号），
// 浏览器解析后变成 <span leaf="">，产品的清空路径写的也是 <span leaf="">；
// 直接字符串比会因为引号/空白差异误判成「没清干净」。
async function clearAndWait(page, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs == null ? 30000 : o.timeoutMs;
  try {
    return await page.evaluate(async (limit) => {
      const PLACEHOLDER = '<section><span leaf=""><br class="ProseMirror-trailingBreak"></span></section>';
      const norm = (s) => (s || '').replace(/\s+/g, '');
      const btn = document.getElementById('mpi-inject-btn');
      if (!btn) return { html: '', label: '', ok: false, error: 'no #mpi-inject-btn' };
      const probe = () => {
        const s = btn.querySelector('.mpi-btn-label');
        const pm = document.querySelector('.rich_media_content .ProseMirror')
          || document.querySelector('.ProseMirror');
        return {
          label: ((s ? s.textContent : btn.textContent) || '').trim(),
          html: pm ? pm.innerHTML : ''
        };
      };
      btn.click();
      const t = Date.now();
      let st = probe();
      while (Date.now() - t < limit) {
        st = probe();
        if (st.label.indexOf('注入到正文') >= 0 && norm(st.html) === norm(PLACEHOLDER)) {
          return { html: st.html, label: st.label, ok: true };
        }
        await new Promise(r => setTimeout(r, 100));
      }
      return {
        html: st.html,
        label: st.label,
        ok: false,
        error: 'editor not back to empty placeholder / label not back to 注入到正文'
      };
    }, timeoutMs);
  } catch (e) {
    return { html: '', label: '', ok: false, error: 'clear failed: ' + (e && e.message) };
  }
}

// 等某个元素出现某段文字。
//
// 为什么轮询放在**页内**一次 evaluate 里：每轮一次 evaluate 就是一个
// 往返，真机上每次几十毫秒，30 秒的等待能磨掉几千次往返。页内轮询只花
// 一次往返。
async function waitForText(page, selector, text, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs == null ? 30000 : o.timeoutMs;
  try {
    return await page.evaluate(async (sel, want, limit) => {
      const read = () => {
        const el = document.querySelector(sel);
        return el ? (el.textContent || '').trim() : '';
      };
      let seen = read();
      const t = Date.now();
      while (Date.now() - t < limit) {
        seen = read();
        if (seen.indexOf(want) >= 0) return { text: seen, ok: true };
        await new Promise(r => setTimeout(r, 100));
      }
      return { text: seen, ok: false };
    }, selector, text, timeoutMs);
  } catch (e) {
    return { text: '', ok: false, error: 'waitForText failed: ' + (e && e.message) };
  }
}

// 等图片列表里出现某个徽标文案。
//
// 为什么单独包一层：图片状态徽标的 class 是 .mpi-image-item .mpi-badge，
// 多个 suite 用的是同一对选择器，别处再写一遍迟早抄歪。
function waitForBadge(page, badgeText, opts) {
  return waitForText(page, '.mpi-image-item .mpi-badge', badgeText, opts);
}

// 等正文区出现某个标记。
//
// 为什么单独包一层：正文区的定位规则（.rich_media_content .ProseMirror →
// .ProseMirror）跟 readEditor() 一样，套一层就只维护一份。
async function waitForEditorMarker(page, marker, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs == null ? 30000 : o.timeoutMs;
  try {
    return await page.evaluate(async (want, limit) => {
      const read = () => {
        const pm = document.querySelector('.rich_media_content .ProseMirror')
          || document.querySelector('.ProseMirror');
        return pm ? pm.innerHTML : '';
      };
      let h = read();
      const t = Date.now();
      while (Date.now() - t < limit) {
        h = read();
        if (h.indexOf(want) >= 0) return { html: h, ok: true };
        await new Promise(r => setTimeout(r, 100));
      }
      return { html: h, ok: false };
    }, marker, timeoutMs);
  } catch (e) {
    return { html: '', ok: false, error: 'waitForEditorMarker failed: ' + (e && e.message) };
  }
}

// 读假编辑器底部操作条的点击计数。
//
// 为什么三个一起读：只读「保存为草稿」被点几次，等于没验排除规则——
// 必须同时证明「预览」「发表」是 0 次，「不点错按钮」才算真的测到了。
// saveDisabled 是「点了之后页面有没有反应」的判据（content.js 点完会观察
// 1.5 秒，真机微信会置灰，桩照抄）。
async function readSaveDraftClicks(page) {
  return page.evaluate(() => {
    const b = document.getElementById('fake-save-draft');
    return {
      hasBar: !!document.querySelector('.page_action'),
      saved: window.__savedDraftClicks || 0,
      preview: window.__previewClicks || 0,
      publish: window.__publishClicks || 0,
      saveDisabled: b ? !!b.disabled : null
    };
  }).catch(() => null);
}

// 等「保存为草稿」被点够 want 次（或超时）。
async function waitForSaveDraftClicks(page, want, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs == null ? 20000 : o.timeoutMs;
  const t0 = Date.now();
  let seen = null;
  while (Date.now() - t0 < timeoutMs) {
    await sleep(300);
    seen = await readSaveDraftClicks(page);
    if (seen && seen.saved >= want) return seen;
  }
  return seen;
}

module.exports = {
  editorUrl,
  jsApiStub,
  bottomActionStub,
  editorHtml,
  sleep,
  isEditorPage,
  pageId,
  editorPages,
  snapshotEditorIds,
  waitForFreshEditorPage,
  readEditor,
  waitForEditor,
  injectAndWait,
  clearAndWait,
  waitForText,
  waitForBadge,
  waitForEditorMarker,
  readSaveDraftClicks,
  waitForSaveDraftClicks
};
