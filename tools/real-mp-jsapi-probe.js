// 真机探针：官方 JSAPI 注入路径是否可用？SVG 是否能保住？
//
// 背景（2026-10-28 定位）：
//   · content script 跑在**隔离世界**，读不到页面主世界的
//     window.__MP_Editor_JSAPI__ → getEditorJsApi() 永远返回 null
//     → injectViaJsApi() 永远 false → 一直走 execCommand('insertHTML') 回退
//   · 而 execCommand 走 ProseMirror 的 schema 解析，schema 不认 <svg>
//     → 整棵 SVG 子树被丢弃（真机实测：注入前 svg 5 / foreignObject 17 /
//        animate 19，注入后全部归零）
//   · 而官方 JSAPI（mp_editor_insert_html）走的是微信自己的插入逻辑，
//     仓库文档 DOM_ANALYSIS.md §四·一 记着「正文里文本 / SVG / 行内样式
//     全部到位」
//
// 所以关键问题是：**JSAPI 到底能不能拿到、拿到后 SVG 能不能活。**
// 本探针用 MAIN world 注入（绕过隔离世界），实测这两件事。
//
// 用法：
//   1. 在已登录公众号后台的浏览器里打开「新建图文」页
//   2. node tools/real-mp-jsapi-probe.js
//
// 边界：只做「插入 + 读回结构」，**不点保存草稿 / 发表 / 预览**。
// 验收后编辑器里会留下一份未保存的内容，刷新页面即消失。
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WB = 'http://127.0.0.1:10086/command';
const SESSION = process.env.MP_WB_SESSION || 'mp-real';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}

function wb(action, args) {
  const file = path.join('/tmp', 'wb-req-' + Math.random().toString(36).slice(2) + '.json');
  fs.writeFileSync(file, JSON.stringify({ action: action, args: args, session: SESSION }));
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

// ── 测试用的 HTML：一个带 SVG（foreignObject + SMIL）+ 纯 HTML 段的最小样本 ──
//
// 这三段分别检验三件事：
//   ① <svg> 本身能否存活
//   ② <foreignObject> 能否存活
//   ③ SMIL <animate> 能否存活
const PROBE_HTML = [
  '<section data-probe="1">',
  '<svg viewBox="0 0 750 200" width="750" height="200">',
  '<rect x="0" y="0" width="750" height="200" style="fill:#12212b"></rect>',
  '<animate attributeName="opacity" values="1;0" dur="1s" begin="click" fill="freeze"/>',
  '<foreignObject x="0" y="0" width="750" height="200">',
  '<section style="width:750px;height:200px;background-color:#12212b">',
  '<p style="margin:0;font-size:30px;color:#f2f7f9"><span leaf="">探针文字</span></p>',
  '</section>',
  '</foreignObject>',
  '</svg>',
  '</section>',
].join('');

(async () => {
  console.log('--- 定位已登录的公众号编辑器标签页 ---');
  let found = null;
  const listed = wb('list_tabs', {});
  if (listed.ok && listed.data && listed.data.tabs) {
    found = listed.data.tabs.find(t => /mp\.weixin\.qq\.com/.test(t.url || ''));
    if (found) console.log('  找到标签页:', found.title || found.url);
  }
  if (!found) {
    const r = wb('find_tab', { url: 'mp.weixin.qq.com', active: true });
    if (r.ok) {
      found = r.data;
      console.log('  借用了前台标签页');
    }
  }
  if (!found) {
    console.log('  FAIL 找不到 mp.weixin.qq.com 标签页');
    console.log('');
    console.log('RESULT: 0 passed, 1 failed');
    process.exit(1);
  }

  console.log('');
  console.log('--- 探测 1：MAIN world 里能否拿到 __MP_Editor_JSAPI__ ---');

  // WebBridge 的 evaluate 跑在页面主世界（相当于 MAIN world），
  // 所以这里能直接看到页面挂的 window 对象。
  const apiProbe = evaluate(`JSON.stringify({
    hasApi: typeof window.__MP_Editor_JSAPI__ !== 'undefined',
    apiType: typeof window.__MP_Editor_JSAPI__,
    hasInvoke: !!(window.__MP_Editor_JSAPI__ && window.__MP_Editor_JSAPI__.invoke),
    hasOn: !!(window.__MP_Editor_JSAPI__ && window.__MP_Editor_JSAPI__.on),
    url: location.href,
    pmCount: document.querySelectorAll('.ProseMirror').length,
    hasRichMedia: !!document.querySelector('.rich_media_content .ProseMirror'),
    titlePm: !!document.querySelector('.title-editor__input .ProseMirror')
  })`);
  console.log('  ' + JSON.stringify(apiProbe));

  check('页面上存在 __MP_Editor_JSAPI__', apiProbe.hasApi, JSON.stringify(apiProbe));
  check('它有 invoke 方法', apiProbe.hasInvoke, JSON.stringify(apiProbe));
  check('编辑器正文区存在', apiProbe.hasRichMedia, JSON.stringify(apiProbe));

  console.log('');
  console.log('--- 探测 2：JSAPI 插入后，SVG 是否存活 ---');

  // 用官方 JSAPI 插入探针 HTML，然后读回正文区结构。
  //
  // WebBridge 的 evaluate 跑在页面主世界（等价于 MAIN world），
  // 所以这里能直接拿到 window.__MP_Editor_JSAPI__ —— 与插件里
  // service worker 用 chrome.scripting.executeScript({world:'MAIN'})
  // 走的是同一个世界。
  const injectResult = evaluate(`(function(){
    var api = window.__MP_Editor_JSAPI__;
    if (!api || typeof api.invoke !== 'function') return JSON.stringify({ ok: false, why: 'no api' });

    var pm = document.querySelector('.rich_media_content .ProseMirror');
    if (!pm) return JSON.stringify({ ok: false, why: 'no editor' });

    var html = ${JSON.stringify(PROBE_HTML)};
    return new Promise(function (resolve) {
      var settled = false;
      var done = function (v) { if (settled) return; settled = true; resolve(JSON.stringify(v)); };
      try {
        api.invoke({
          apiName: 'mp_editor_insert_html',
          apiParam: { html: html },
          sucCb: function (res) { done({ ok: true, res: res }); },
          errCb: function (err) { done({ ok: false, why: 'err', err: err }); }
        });
      } catch (e) {
        done({ ok: false, why: 'throw', msg: String(e && e.message) });
        return;
      }
      setTimeout(function () { done({ ok: false, why: 'timeout' }); }, 8000);
    });
  })()`);
  console.log('  插入返回: ' + JSON.stringify(injectResult));

  // 读回正文区结构
  await new Promise(r => setTimeout(r, 1500));
  const after = evaluate(`(function(){
    var pm = document.querySelector('.rich_media_content .ProseMirror');
    if (!pm) return JSON.stringify({ found: false });
    var h = pm.innerHTML;
    return JSON.stringify({
      found: true,
      len: h.length,
      svg: (h.match(/<svg[\\s>]/gi)||[]).length,
      foreignObject: (h.match(/<foreignObject/gi)||[]).length,
      animate: (h.match(/<animate[\\s>]/gi)||[]).length,
      rect: (h.match(/<rect[\\s>]/gi)||[]).length,
      leaf: (h.match(/<span leaf/gi)||[]).length,
      probeText: h.indexOf('探针文字') >= 0,
      // 抽一段出来看结构
      snippet: h.slice(0, 600)
    });
  })()`);
  console.log('  插入后正文区:');
  console.log('    ' + JSON.stringify({ ...after, snippet: undefined }));
  console.log('    snippet: ' + String(after.snippet || '').slice(0, 400));

  check('JSAPI 插入返回成功', injectResult && injectResult.ok, JSON.stringify(injectResult));
  check('插入后 <svg> 存活', after.svg >= 1, after.svg);
  check('插入后 <foreignObject> 存活', after.foreignObject >= 1, after.foreignObject);
  check('插入后 SMIL <animate> 存活', after.animate >= 1, after.animate);
  check('插入后探针文字在位', after.probeText === true, after.probeText);
  check('leaf 包裹保留', after.leaf >= 1, after.leaf);

  console.log('');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) {
  console.error('FATAL', e && e.message);
  process.exit(2);
});
