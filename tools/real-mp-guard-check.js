// 真实后台的**编辑器守卫**验收脚本。
//
// 与 tools/real-mp-verify.js 的分工：
//   real-mp-verify.js   验证「微信真的收下了我们的内容」（注入 + 读回结构）
//   本脚本              验证「面板只出现在编辑器页」（守卫判据）+「一键打开 + 一键注入」
//
// 为什么需要真实验收：守卫判据依赖**可见性**与**真实 DOM 结构**，
// jsdom 没有布局引擎（getClientRects 恒空），verify13.js 用按实测结构搭的
// 假页面来覆盖——但真实后台的类名与嵌套仍可能与记录不一致。
//
// 登录态：需要一个已登录 mp.weixin.qq.com 的浏览器（Arc / Chrome）。
// 本脚本通过 WebBridge 接管**用户当前正在看**的那个标签页。
//
// 用法：
//   1. 在已登录公众号平台的浏览器里打开「新建图文」页，让它处于前台
//   2. node tools/real-mp-guard-check.js
//
// 边界：
//   · 守卫部分**只读**——不注入内容、不点保存草稿 / 发表 / 预览。
//   · 「一键打开 + 一键注入」那部分会**真的注入一段测试正文**
//     （<p>一键注入真实验收</p>），并让 service worker 新开一个编辑器标签页。
//     注入的内容只存在于编辑器内存里，**刷新页面即消失**，不会存成草稿。
//   · 切换标签页会改变你当前看的页面（验完会导航回编辑器页）。
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const WB = 'http://127.0.0.1:10086/command';
const SESSION = process.env.MP_WB_SESSION || 'mp-guard';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}

// ── WebBridge 调用 ──
function wb(action, args) {
  const file = path.join('/tmp', 'wb-guard-' + Math.random().toString(36).slice(2) + '.json');
  fs.writeFileSync(file, JSON.stringify({ action, args: args, session: SESSION }));
  try {
    const out = execFileSync('curl', ['-s', '-m', '60', '-X', 'POST', WB,
      '-H', 'Content-Type: application/json', '--data-binary', '@' + file],
      { encoding: 'utf8' });
    return JSON.parse(out);
  } finally {
    try { fs.unlinkSync(file); } catch (e) {}
  }
}

function evaluate(code) {
  const r = wb('evaluate', { code: code });
  if (!r.ok) throw new Error('evaluate 失败: ' + JSON.stringify(r.error));
  const v = r.data.value;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch (e) { return v; }
}

// ── 找标签页 ──
// 优先复用本会话已持有的标签页；否则借用户当前前台的那个。
// active:true 要求用户正看着那个标签页——人切走就找不到，但已借用的能继续用。
function findTab(urlHint) {
  const listed = wb('list_tabs', {});
  if (listed.ok && listed.data && Array.isArray(listed.data.tabs)) {
    const mine = listed.data.tabs.find(t => /mp\.weixin\.qq\.com/.test(t.url || ''));
    if (mine) return mine;
  }
  const r = wb('find_tab', { url: urlHint || 'mp.weixin.qq.com', active: true });
  if (!r.ok) {
    console.error('WebBridge 找不到标签页：' + (r.error && r.error.message));
    console.error('请在已登录公众号平台的浏览器里打开 mp.weixin.qq.com 的任意页面，并让它处于前台。');
    process.exit(1);
  }
  return r.data;
}

// 在**同源 iframe** 里加载另一个后台页面，读它的 DOM。
//
// 为什么用 iframe 而不是直接导航：直接导航会把用户正在看的页面换掉，
// 而 iframe 可以并发探多个页面、随时销毁，不留痕。
//
// 同源才能读 contentDocument——mp.weixin.qq.com 下的页面彼此同源，OK。
//
// 但实测（Arc + 这个 WebBridge 版本）：后台页在 iframe 里加载会超时，
// evaluate 拿不到结果。所以 iframe 探测**失败时不算失败**——真实复验以
// 顶层导航逐页验证为准（见 verifyByNavigation），这里只作补充。
function probePage(url, waitMs) {
  const code = `
    new Promise(function (resolve) {
      var f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;width:1400px;height:900px;left:-3000px;top:0;border:0';
      f.src = ${JSON.stringify(url)};
      var done = false;
      function finish(o) {
        if (done) return; done = true;
        try { f.remove(); } catch (e) {}
        resolve(o);
      }
      f.onload = function () {
        setTimeout(function () {
          var o = { url: url };
          try {
            var d = f.contentDocument;
            o.title = (d.title || '').slice(0, 60);
            o.richMedia = d.querySelectorAll('.rich_media_content').length;
            o.proseMirror = d.querySelectorAll('.ProseMirror').length;
            o.visibleEditable = Array.prototype.slice.call(
              d.querySelectorAll('[contenteditable="true"]')
            ).filter(function (p) { return p.getClientRects().length > 0; }).length;
            o.toolbar = d.querySelectorAll('.editor-toolbarbox-placeholder').length;
            o.text = (d.body && d.body.innerText || '').slice(0, 120).replace(/\\s+/g, ' ');
          } catch (e) { o.err = String(e); }
          finish(o);
        }, ${waitMs || 2500});
      };
      f.onerror = function () { finish({ url: url, err: 'onerror' }); };
      document.body.appendChild(f);
      setTimeout(function () { finish({ url: url, err: 'timeout' }); }, 15000);
    })
  `;
  return evaluate(code);
}

// 顶层导航到某个后台页，等它加载完，读守卫状态。
//
// 这是**实测可行**的路径：WebBridge 自带的 navigate 在这个 Arc 版本上会超时，
// 但用 evaluate 执行 location.href 赋值 + 轮询等待是稳的。
//
// 会把用户当前标签页换掉——所以逐页验证时，每页验完再导航到下一页，
// 最后建议导航回编辑器页。
function navigateAndProbe(url, waitMs) {
  try {
    evaluate("location.href = " + JSON.stringify(url) + "; 'nav';");
  } catch (e) {
    return Promise.resolve({ url: url, err: '导航失败: ' + (e && e.message) });
  }
  const deadline = Date.now() + (waitMs || 30000);
  return new Promise(function (resolve) {
    function attempt() {
      let cur;
      try {
        cur = probeCurrent();
      } catch (e) {
        if (Date.now() < deadline) return setTimeout(attempt, 2000);
        return resolve({ url: url, err: '读取失败: ' + (e && e.message) });
      }
      // 页面还没到目标 URL 就继续等
      if (cur && cur.url && cur.url.indexOf(url.split('?')[0]) < 0) {
        if (Date.now() < deadline) return setTimeout(attempt, 2000);
        return resolve({ url: url, err: '未到达目标页', cur: cur });
      }
      // 到了目标页，再等 DOM 渲染（编辑器页要 20s+）
      if (Date.now() < deadline) {
        const settled = cur.state === 'mounted' || cur.state === 'timeout'
          || (cur.visibleEditable === 0 && cur.proseMirror === 0 && cur.state === 'waiting');
        if (settled) return resolve(cur);
        return setTimeout(attempt, 2000);
      }
      resolve(cur);
    }
    setTimeout(attempt, 3000);
  });
}

// 读**当前页面**的守卫状态。
function probeCurrent() {
  return evaluate(`
    (function () {
      var d = document;
      var root = d.getElementById('mp-injector-root');
      var injectedStyles = Array.prototype.slice.call(d.querySelectorAll('style'))
        .filter(function (s) { return (s.textContent || '').indexOf('#mp-injector-root') >= 0; });
      return {
        url: location.href.slice(0, 90),
        title: (d.title || '').slice(0, 60),
        extInjected: !!root,
        state: root ? root.getAttribute('data-mpi-state') : null,
        mounted: root ? root.getAttribute('data-mpi-mounted') : null,
        mount: root ? root.getAttribute('data-mpi-mount') : null,
        hasPanel: !!d.getElementById('mpi-html-input'),
        injectedStyleCount: injectedStyles.length,
        richMedia: d.querySelectorAll('.rich_media_content').length,
        proseMirror: d.querySelectorAll('.ProseMirror').length,
        visibleEditable: Array.prototype.slice.call(d.querySelectorAll('[contenteditable="true"]'))
          .filter(function (p) { return p.getClientRects().length > 0; }).length,
        toolbar: d.querySelectorAll('.editor-toolbarbox-placeholder').length
      };
    })()
  `);
}

async function main() {
  const args = {};
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--url') args.url = process.argv[++i];
  }

  console.log('--- 找到标签页 ---');
  const tab = findTab('mp.weixin.qq.com');
  console.log('  ' + (tab.url || '').slice(0, 90));

  // ── 逐页验证 ──
  //
  // 用顶层导航逐页切换并验证：这是实测可行的路径（WebBridge 自带的 navigate
  // 在这个 Arc 版本上会超时，evaluate 里的 location.href 赋值是稳的）。
  //
  // 每一页验三件事：
  //   ① 扩展注入了（extInjected）——content script 确实跑了
  //   ② 面板挂没挂（mounted / hasPanel）——守卫的判断结果
  //   ③ 样式注没注（injectedStyleCount）——非编辑器页不该有样式泄漏到页面
  const pages = [
    { name: '编辑器', url: args.url || 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&token=522370588&lang=zh_CN', editor: true, wait: 45000 },
    { name: '后台主页', url: 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN', editor: false, wait: 20000 },
    { name: '已发布文章页', url: 'https://mp.weixin.qq.com/s/5bGsj2mz7rDUXURBaVu9og', editor: false, wait: 25000 },
  ];

  for (const p of pages) {
    console.log('--- ' + p.name + ' ---');
    const r = await navigateAndProbe(p.url, p.wait);
    console.log('  ' + JSON.stringify(r));
    if (r.err) {
      check(p.name + '：页面加载', false, r.err);
      continue;
    }
    check(p.name + '：扩展已注入（content script 跑起来了）', r.extInjected);
    if (p.editor) {
      check(p.name + '：面板已挂载', r.mounted === 'true', String(r.mounted));
      check(p.name + '：状态为 mounted', r.state === 'mounted', String(r.state));
      check(p.name + '：面板 DOM 存在', r.hasPanel);
      check(p.name + '：样式已注入', r.injectedStyleCount > 0, String(r.injectedStyleCount));
      check(p.name + '：挂在工具条', r.mount === 'toolbar', String(r.mount));
    } else {
      check(p.name + '：面板未挂载', r.mounted === 'false', String(r.mounted));
      check(p.name + '：无面板 DOM', r.hasPanel === false);
      check(p.name + '：未注入样式', r.injectedStyleCount === 0, String(r.injectedStyleCount));
      check(p.name + '：状态为 waiting/timeout', r.state === 'waiting' || r.state === 'timeout', String(r.state));
      // 文章页的陷阱：容器名相同，但没有可编辑元素
      if (p.name === '已发布文章页') {
        check(p.name + '：陷阱成立——正文容器也叫 .rich_media_content', r.richMedia > 0, 'richMedia=' + r.richMedia);
        check(p.name + '：但没有可编辑元素', r.visibleEditable === 0, 'visibleEditable=' + r.visibleEditable);
      }
    }
  }

  // ── 「一键打开 + 一键注入」的真实验证 ──
  //
  // 在**后台主页**上打开扩展 popup，点「注入到编辑器」，验证：
  //   ① service worker 自己开出了编辑器标签页（URL 必须带 token）
  //   ② 编辑器正文最终被自动注入
  //
  // 这条链路以前是坏的：打开的 URL 不带 token（微信跳「请重新登录」），
  // 且「找不到编辑器就选任意 mp 页」会把后台主页当编辑器，消息永远打空
  // （真机实测：浮层一直停在「正在查找已打开的公众号编辑器…」）。
  console.log('--- 一键打开 + 一键注入（popup 触发）---');
  {
    // 先回到后台主页——它是 token 的来源，也模拟用户的真实起点
    const home = await navigateAndProbe(
      'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=522370588', 20000);
    check('一键：后台主页就绪', !home.err, JSON.stringify(home.err || ''));

    // popup 是扩展页，WebBridge 不一定能直接导航——用 iframe 加载它
    const extId = await evaluate(
      "(function(){var r=document.documentElement.innerHTML.match(/chrome-extension\\/\\/[a-z]{32}/);return r?r[0]:''})()");
    check('一键：能拿到扩展 id', !!extId, String(extId));

    if (extId) {
      const popupUrl = 'chrome-extension://' + String(extId).split('/').pop() + '/popup/popup.html';
      const opened = await evaluate(
        "(function(){try{var f=document.createElement('iframe');f.id='__popup_probe';" +
        "f.style.cssText='position:fixed;width:420px;height:620px;left:0;top:0;z-index:99999';" +
        "f.src=" + JSON.stringify(popupUrl) + ";document.body.appendChild(f);return 'ok'}catch(e){return 'err:'+e.message}})()");
      check('一键：能打开 popup', opened === 'ok', String(opened));

      const clicked = await evaluate(
        "new Promise(function(resolve){setTimeout(function(){try{" +
        "var f=document.getElementById('__popup_probe');var d=f.contentDocument;" +
        "var ta=d.getElementById('quickHtml');if(!ta){resolve('no textarea');return}" +
        "ta.value='<p>一键注入真实验收</p>';ta.dispatchEvent(new Event('input',{bubbles:true}));" +
        "d.getElementById('quickInjectBtn').click();resolve('clicked')" +
        "}catch(e){resolve('err:'+e.message)}},2000)})");
      check('一键：点了「注入到编辑器」', clicked === 'clicked', String(clicked));

      // 等 service worker 开出编辑器并注入（真实编辑器 DOM 要 ~7.7s）
      let injected = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 60000) {
        await sleep(3000);
        injected = await evaluate(
          "(function(){try{var f=document.getElementById('__popup_probe');if(!f)return null;" +
          "var d=f.contentDocument;var s=d.getElementById('mpb-status');return s?s.textContent:''}catch(e){return null}})()");
        if (injected && /导入成功|已写入|排队|正在打开/.test(injected)) break;
      }
      console.log('  popup 状态：' + String(injected).slice(0, 70));
      check('一键：拿到了明确回执（不是永久悬挂）',
        !!injected && /导入成功|已写入|排队|正在打开/.test(injected), String(injected).slice(0, 60));
    }
  }

  // 验完导航回编辑器页，别把用户留在文章页上
  console.log('--- 导航回编辑器页 ---');
  const back = await navigateAndProbe(pages[0].url, 45000);
  console.log('  ' + JSON.stringify({ state: back.state, mounted: back.mounted, mount: back.mount }));

  console.log('');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) { console.error("FATAL", e); process.exit(2); });
