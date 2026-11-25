// 真实微信公众平台后台的验收脚本。
//
// 与 tests/e2e/verify*.js 的分工：
//   verify*.js  起本地 HTTPS 假编辑器，验证 DOM 与消息契约，不需要任何账号
//   本脚本      连**真的** mp.weixin.qq.com，用真的 ProseMirror、真的编辑器规范化、
//               真的 window.wx.data（图片上传 token 源），验证「微信真的收下了我们的内容」
//
// 登录态：需要一个已登录 mp.weixin.qq.com 的浏览器 profile。Arc 与 Kimi 内置浏览器
// 都有登录态，但它们的 cookie 是加密的（os_crypt 密钥不在标准位置），
// 因此**最省事的方式是让用户自己在浏览器里打开编辑器，本脚本接管那个标签页**。
//
// 用法：
//   1. 在已登录公众号平台的浏览器里打开「新建图文」页
//   2. node tools/real-mp-verify.js            # 自动找标签页并验收
//      node tools/real-mp-verify.js --url <url>  # 指定标签页
//
// 边界：只做「注入 + 读回结构」，**不点保存草稿 / 发表 / 预览**。
// 验收后编辑器里会留下一份未保存的内容，刷新页面即消失。
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SKILL = path.join(ROOT, 'skill/mp-wechat-layout');
const CORE_SCRIPT = path.join(__dirname, 'build-core-script.js');
const WB = 'http://127.0.0.1:10086/command';
const SESSION = process.env.MP_WB_SESSION || 'mp-real';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}

// ── WebBridge 调用 ──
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

// ── 找已登录的编辑器标签页 ──
// 先试本会话已持有的标签页（之前借用过的），再试借用用户当前前台的那个。
// active:true 要求用户正看着那个标签页；人切走去别处就会找不到，
// 但已借用的标签页仍可继续操作——真实后台验收不该依赖用户一直盯着。
function findEditorTab(urlHint) {
  const listed = wb('list_tabs', {});
  if (listed.ok && listed.data && Array.isArray(listed.data.tabs)) {
    const mine = listed.data.tabs.find(t => /mp\.weixin\.qq\.com/.test(t.url || ''));
    if (mine) {
      console.log('  复用本会话已持有的标签页：' + mine.url.slice(0, 90));
      return mine;
    }
  }
  const r = wb('find_tab', { url: urlHint || 'mp.weixin.qq.com', active: true });
  if (!r.ok) {
    console.error('WebBridge 找不到标签页：' + JSON.stringify(r.error && r.error.message));
    console.error('请先在已登录公众号平台的浏览器里打开「新建图文」页，并让它处于前台。');
    process.exit(1);
  }
  return r.data;
}

async function main() {
  const args = {};
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--url') args.url = process.argv[++i];
  }

  // ── 1. 准备 skill 产物与核心脚本 ──
  console.log('--- 准备 skill 产物 ---');
  const R = require(path.join(SKILL, 'lib', 'render.js'));
  const C = require(path.join(SKILL, 'lib', 'check.js'));
  const doc = {
    title: 'MP Injector 真实后台验收',
    blocks: [
      { type: 'drag-carousel',
        images: [
          { src: 'https://mmbiz.qpic.cn/sz_mmbiz_jpg/real1/640', alt: '一' },
          { src: 'https://mmbiz.qpic.cn/sz_mmbiz_jpg/real2/640', alt: '二' }
        ], height: 400 },
      // reveal 现在是**纯 SVG**（内容用 <rect>+<text>，不用 foreignObject）——
      // 真机上要确认微信把 SVG 文本渲染成了多行、而不是挤成一行。
      { type: 'reveal',
        coverLines: ['点击展开详情', '容器变高 · 下方被推下去'],
        bodyLines: ['这是展开后的正文', '第二行正文'],
        height: 260 }
    ]
  };
  const rendered = R.render(doc);
  const checked = C.check(doc);
  check('产物可发布', checked.publishable, JSON.stringify(checked.blocking.map(b => b.code)));

  const corePath = '/tmp/mp-core-' + Date.now() + '.js';
  execFileSync('node', [CORE_SCRIPT, corePath], { encoding: 'utf8' });
  const core = fs.readFileSync(corePath, 'utf8');
  fs.unlinkSync(corePath);

  // ── 2. 找标签页 ──
  console.log('--- 连接真实编辑器 ---');
  const tab = findEditorTab(args.url);
  console.log('  ' + tab.url.slice(0, 110));

  const state = evaluate('JSON.stringify({url:location.href,pm:!!document.querySelector(".ProseMirror"),'
    + 'title:!!document.getElementById("title"),wxData:!!(window.wx&&window.wx.data)})');
  check('在真实编辑器页', state.pm, state.url);
  check('有标题输入框', state.title);
  check('页面有 window.wx.data（图片上传 token 源）', state.wxData);

  const before = evaluate('JSON.stringify({pmLen:document.querySelector(".ProseMirror").innerHTML.length})');
  console.log('  注入前正文 ' + before.pmLen + ' 字节');

  // ── 3. 注入并一次性读回全部结果 ──
  // 一次 evaluate 完成「清空 → 注入核心逻辑 → 处理 → 写入 → 读回」，
  // 分多次调用会在中间态之间漂移（微信编辑器是增量规范化的）。
  console.log('--- 注入并读回 ---');
  const r = evaluate('(function(){'
    + 'var pm=document.querySelector(".ProseMirror");'
    + 'pm.innerHTML="<section><span leaf=\\"\\"><br class=\\"ProseMirror-trailingBreak\\"></span></section>";'
    + 'pm.dispatchEvent(new Event("input",{bubbles:true}));'
    + core + ';'
    + 'var out=window.__mpTest.process(' + JSON.stringify(rendered.payload.html) + ');'
    // 走插件真实的注入路径：injectHTML 内部负责选对编辑器（排除标题区）
    // 并建立选区——这两个坑都只有在真实后台才会暴露。
    + 'var injected=window.__mpTest.inject(out.sanitized);'
    + 'var pm2=window.__mpTest.findEditor();'
    + 'var titleOk=window.__mpTest.setTitle(' + JSON.stringify(rendered.payload.title) + ');'
    + 'var t=document.getElementById("title");'
    + 'var h=pm2?pm2.innerHTML:"";'
    + 'var sc=pm2?pm2.querySelector(\'[style*="overflow"]\'):null;'
    + 'return JSON.stringify({'
    + '  injected:injected, titleOk:titleOk, pmLen:h.length,'
    + '  svg:(h.match(/<svg/gi)||[]).length,'
    + '  animate:(h.match(/animate/gi)||[]).length,'
    + '  hasMp:/mp-style-type/i.test(h),'
    // id/class/href 用 querySelector 查**编辑器节点内部**，不要用正则扫 innerHTML：
    // 微信会在正文区外层套自己的节点（带 class），正则扫全文会把它算成我们的残留。
    // 实测：正文区里我们注入的元素 0 个带 class，但外层容器有微信自己的 class。
    + '  hasId:!!(pm2&&pm2.querySelector("[id]")),'
    + '  hasClass:!!(pm2&&pm2.querySelector("[class]")),'
    + '  hasHref:!!(pm2&&pm2.querySelector("[href], [xlink\\\\:href]")),'
    + '  overflow:sc?getComputedStyle(sc).overflowX:null,'
    + '  snap:sc?getComputedStyle(sc).scrollSnapType:null,'
    + '  sw:sc?sc.scrollWidth:null, cw:sc?sc.clientWidth:null,'
    + '  titleVal:(t||{}).value||"",'
    // ── drag-carousel 专项诊断（2026-10 真机：滑动失效、图片竖排）──
    //
    // 直接读出**微信渲染后**每帧的几何与计算样式，不再靠猜：
    //   - 每帧的 x/y/宽高 → 判断是并排（能滑）还是竖排（平铺）
    //   - 外层容器的计算样式 → 判断 width/overflow/scroll-snap 是否被微信改写
    //   - 每帧的 flex 计算值 → 判断 flex 简写是否被丢弃
    //   - 轨道宽 vs 每帧宽 × 帧数 → 判断 scrollWidth 是否真的大于 clientWidth
    + '  car:(function(){'
    + '   var outer=[...pm2.querySelectorAll("section")].filter(function(s){'
    + '     return (getComputedStyle(s).overflowX==="scroll"||getComputedStyle(s).overflowX==="auto");'
    + '   })[0];'
    + '   if(!outer) return {found:false};'
    + '   var track=outer.firstElementChild;'
    + '   var frames=track?[...track.children]:[];'
    + '   var cs=getComputedStyle(outer), ts=track?getComputedStyle(track):null;'
    + '   return {found:true,'
    + '    outerW:cs.width, outerDisplay:cs.display, overflowX:cs.overflowX,'
    + '    scrollSnapType:cs.scrollSnapType, sw:outer.scrollWidth, cw:outer.clientWidth,'
    + '    trackTag:track?track.tagName:null,'
    + '    trackW:ts?ts.width:null, trackDisplay:ts?ts.display:null,'
    + '    trackFlexWrap:ts?ts.flexWrap:null,'
    + '    frameCount:frames.length,'
    + '    frames:frames.map(function(f){'
    + '      var r=f.getBoundingClientRect(); var fs=getComputedStyle(f);'
    + '      return {w:Math.round(r.width), h:Math.round(r.height),'
    + '        x:Math.round(r.left), y:Math.round(r.top),'
    + '        display:fs.display, float:fs.float,'
    + '        flexBasis:fs.flexBasis, flexGrow:fs.flexGrow, flexShrink:fs.flexShrink,'
    + '        width:fs.width};'
    + '    })};'
    + '  })(),'
    // ── reveal 专项诊断（2026-10 真机：文字挤成一行、卡片底色消失）──
    //
    // 微信深色模式会「跳过 SVG 叶子节点」——若属实，<rect> 底色与 <text> 定位都会失效。
    // 这里读出 reveal 那个 svg 的实际结构与几何来判断。
    + '  revealSvg:(function(){'
    + '   var svgs=[...pm2.querySelectorAll("svg")];'
    + '   var s=svgs.find(function(x){return x.querySelector("animate[attributeName=\\"height\\"]");});'
    + '   if(!s) return {found:false};'
    + '   var r=s.getBoundingClientRect();'
    + '   var texts=[...s.querySelectorAll("text")].map(function(t){'
    + '     var b=t.getBoundingClientRect();'
    + '     return {s:(t.textContent||"").trim().slice(0,20),'
    + '       w:Math.round(b.width), h:Math.round(b.height), y:Math.round(b.top)};'
    + '   });'
    + '   var rects=[...s.querySelectorAll("rect")].map(function(q){'
    + '     var b=q.getBoundingClientRect();'
    + '     return {w:Math.round(b.width), h:Math.round(b.height),'
    + '       fill:(q.getAttribute("style")||"").match(/fill:[^;]+/)};'
    + '   });'
    + '   return {found:true, w:Math.round(r.width), h:Math.round(r.height),'
    + '     viewBox:s.getAttribute("viewBox"), attrH:s.getAttribute("height"),'
    + '     preserve:s.getAttribute("preserveAspectRatio"),'
    + '     texts:texts, rects:rects};'
    + '  })(),'
    + '  compliance:{errors:out.compliance.errors.length, warnings:out.compliance.warnings.length}'
    + '});'
    + '})()');

  console.log('  正文 ' + before.pmLen + ' → ' + r.pmLen + ' 字节');
  console.log('  SVG ' + r.svg + ' 个 · animate ' + r.animate + ' · mp-style-type ' + r.hasMp);
  console.log('  滚动容器 overflow=' + r.overflow + ' snap=' + r.snap +
    ' scrollWidth=' + r.sw + ' clientWidth=' + r.cw);
  console.log('  标题 ' + JSON.stringify(r.titleVal));

  // ── drag-carousel 专项诊断输出（2026-10 真机：滑动失效）──
  if (r.car && r.car.found) {
    console.log('');
    console.log('--- drag-carousel 诊断 ---');
    console.log('  外层: width=' + r.car.outerW + ' display=' + r.car.outerDisplay +
      ' overflowX=' + r.car.overflowX + ' snap=' + r.car.scrollSnapType);
    console.log('  外层 scrollWidth=' + r.car.sw + ' clientWidth=' + r.car.cw +
      ' → ' + (r.car.sw > r.car.cw ? '可滚' : '★ 不可滚（平铺）'));
    console.log('  轨道: <' + r.car.trackTag + '> width=' + r.car.trackW +
      ' display=' + r.car.trackDisplay + ' flexWrap=' + r.car.trackFlexWrap);
    (r.car.frames || []).forEach(function (f, i) {
      console.log('  帧' + i + ': ' + f.w + 'x' + f.h + ' @(' + f.x + ',' + f.y + ')' +
        ' display=' + f.display + ' float=' + f.float +
        ' flexBasis=' + f.flexBasis + ' width=' + f.width);
    });
  } else {
    console.log('');
    console.log('--- drag-carousel 诊断 ---');
    console.log('  ★ 没找到 overflow-x:scroll 的容器（滑动失效的直接原因）');
  }

  // ── reveal 专项诊断输出（2026-10 真机：文字挤成一行、底色消失）──
  if (r.revealSvg && r.revealSvg.found) {
    console.log('');
    console.log('--- reveal 诊断 ---');
    console.log('  svg ' + r.revealSvg.w + 'x' + r.revealSvg.h +
      ' viewBox=' + r.revealSvg.viewBox +
      ' height=' + r.revealSvg.attrH +
      ' preserve=' + r.revealSvg.preserve);
    console.log('  rect: ' + JSON.stringify(r.revealSvg.rects));
    console.log('  text: ' + JSON.stringify(r.revealSvg.texts));
  }
  console.log('');

  check('插件的 injectHTML 报告成功', r.injected === true, String(r.injected));
  check('正文真的进了真实 ProseMirror', r.pmLen > before.pmLen + 200, before.pmLen + ' → ' + r.pmLen);
  check('标题写进真实 textarea#title', r.titleVal === rendered.payload.title, r.titleVal);
  // textarea#title 在真实编辑器里是隐藏的，用户看到的是 .title-editor__input 里的
  // 另一个 ProseMirror。两个都要有值，否则「数据层有、界面空」。
  const visibleTitle = evaluate('(function(){var te=document.querySelector(".title-editor__input .ProseMirror");'
    + 'return te?te.innerText.trim():"";})()');
  check('可见标题区也有值（用户看得到）', visibleTitle === rendered.payload.title, JSON.stringify(visibleTitle));
  check('SVG 组件在真实编辑器里', r.svg >= 2, String(r.svg));
  check('SMIL 动画在位', r.animate > 0, String(r.animate));
  check('mp-style-type 在位', r.hasMp);
  check('注入后无 id 残留', r.hasId === false);
  check('注入后无 class 残留', r.hasClass === false);
  check('注入后无 href 残留', r.hasHref === false);
  check('拖拽轮播容器在真实编辑器里可横向滚动',
    r.overflow === 'scroll' && r.sw > r.cw, r.overflow + ' ' + r.sw + '/' + r.cw);
  check('scroll-snap 吸附保留', r.snap === 'x mandatory', r.snap);

  // ── drag-carousel：帧必须**并排**（2026-10 真机：滑动失效、图片竖排）──
  //
  // 之前只断言了「容器可滚」，但真机反馈说滑动失效、图竖着排——
  // 那说明容器本身在、scrollWidth 也够大，可是**每帧没并排**（退化成块级堆叠）。
  // 所以要额外断言帧的几何：同一行（y 相同）、x 递增。
  if (r.car && r.car.found && r.car.frames && r.car.frames.length) {
    const fr = r.car.frames;
    const sameRow = new Set(fr.map(f => f.y)).size === 1;
    const xIncreasing = fr.every((f, i) => i === 0 || f.x > fr[i - 1].x);
    check('轮播各帧**并排**（同一行）而不是竖排', sameRow, JSON.stringify(fr.map(f => f.y)));
    check('轮播各帧 x 递增（横向排列）', xIncreasing, JSON.stringify(fr.map(f => f.x)));
    check('轮播外层真的可滚（scrollWidth > clientWidth）',
      r.car.sw > r.car.cw, r.car.sw + '/' + r.car.cw);
  }

  // ── reveal：SVG 文本要分行、底色要在（2026-10 真机：文字挤成一行、底色消失）──
  if (r.revealSvg && r.revealSvg.found) {
    const ts = r.revealSvg.texts || [];
    const rs = r.revealSvg.rects || [];
    // 每个 <text> 里多个 <tspan> → 微信应该渲染成多行（y 不同）
    const multiLine = ts.filter(t => t.h > 40).length >= 1;
    check('reveal 的 SVG 文本按 tspan 分行渲染（不是挤成一行）',
      multiLine, JSON.stringify(ts));
    check('reveal 的 SVG 矩形有可见尺寸（底色没被跳过）',
      rs.length >= 1 && rs.every(q => q.w > 50 && q.h > 20), JSON.stringify(rs));
  }

  const shot = wb('screenshot', { format: 'png' });
  if (shot.ok && shot.data && shot.data.path) console.log('  截图: ' + shot.data.path);

  console.log('');
  console.log('（本次只注入未保存。刷新编辑器页面即可丢弃这份内容。）');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('FATAL', e.message); process.exit(2); });
