// 发布前检查器（skill/lib/check.js）与 `cli.js check` 子命令的回归。
// 覆盖四层：
//   1. checkArticle 的每项检查：正例通过、反例报对 code 与 level
//   2. publishable 与 blocking/warnings 的对应关系（publishable 只看 blocking）
//   3. CLI 契约：人类报告、--json、--strict 的 0/2/3、--html 模式、文件级错误退出 1
//   4. 端到端：spec → render → check → publishable true
//   5. 组件 props 改名后的发布门口径：reveal 要 coverLines/bodyLines、
//      card-flip 要 cards/frontLines+backLines，真未知类型仍报 COMPONENT_UNKNOWN，
//      已建成组件一个都不许再被误报「未知组件类型」
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const LIB = path.join(__dirname, '..', 'skill', 'mp-wechat-layout');
const R = require(path.join(LIB, 'lib', 'render.js'));
const C = require(path.join(LIB, 'lib', 'check.js'));
const L = require(path.join(LIB, 'lib', 'limits.js'));

const MP = '<mp-style-type data-value="10000"></mp-style-type>';

function codes(list) { return list.map(function (i) { return i.code; }); }
function has(list, code) { return codes(list).indexOf(code) !== -1; }
function levels(result) {
  return result.blocking.concat(result.warnings).map(function (i) { return i.level; });
}

// 构造一个 payload。html 默认是一段「能正常发布」的最小正文。
//
// 基线的正文必须用 <span leaf=""> 包裹行内内容——微信正文是 ProseMirror，
// 只承认 leaf span 承载行内内容，不包的话样式会大面积丢失
// （见 NO_LEAF_SPAN：validate.js ⑬）。
function payload(over) {
  const base = {
    version: 1,
    title: '一篇可以发布的文章',
    // 基线用「干净的 SVG」——没有 foreignObject、没有 SMIL 动画。
    // 带 foreignObject / SMIL 的产物会触发 SVG_NEEDS_JSAPI_CHANNEL
    // （warning 级：产物本身没问题，但必须走 JSAPI 通道注入）。
    html: '<section data-block="1"><p style="margin:0"><span leaf="">你好</span></p>' +
      '<svg viewBox="0 0 750 100"><rect x="0" y="0" width="750" height="100" fill="#f0f0f0"/></svg>' +
      '</section>\n' + MP,
  };
  return Object.assign(base, over || {});
}

// 每条 issue 的字段形状。缺字段的 issue 在报告里会变成一行空话，CI 也读不到。
function assertIssueShape(label, issue) {
  H.checkTrue(label + '：有 title', typeof issue.title === 'string' && issue.title.length > 0);
  H.checkTrue(label + '：有 fix', typeof issue.fix === 'string' && issue.fix.length > 0);
  H.checkTrue(label + '：有 detail', typeof issue.detail === 'string' && issue.detail.length > 0);
  H.checkTrue(label + '：level 取值合法', issue.level === 'blocking' || issue.level === 'warning');
  H.checkTrue(label + '：where 是字符串', typeof issue.where === 'string');
}

// ── 1. 基线：一篇正常文章 ──
{
  const r = C.checkArticle(payload());
  H.check('基线：publishable', r.publishable, true);
  H.check('基线：blocking 为空', r.blocking, []);
  H.check('基线：warnings 为空', r.warnings, []);
  H.check('基线：summary 是字符串', typeof r.summary, 'string');
  H.checkContains('基线：summary 说可以发布', r.summary, '可以发布');
  H.check('基线：stats.blockCount', r.stats.blockCount, 1);
  H.check('基线：stats.titleLength', r.stats.titleLength, 9);
  H.checkTrue('基线：stats.bodyChars > 0', r.stats.bodyChars > 0);
  H.check('基线：stats.svgCount', r.stats.svgCount, 1);
  H.check('基线：mpStyleTypeCount', r.stats.mpStyleTypeCount, 1);
}

// ── 2. 返回结构契约 ──
{
  const r = C.checkArticle(payload({ title: '' }));
  H.check('契约：五个字段齐全',
    ['publishable', 'blocking', 'warnings', 'stats', 'summary'].every(function (k) { return k in r; }), true);
  H.check('契约：publishable 是布尔', typeof r.publishable, 'boolean');
  H.checkTrue('契约：blocking 是数组', Array.isArray(r.blocking));
  H.checkTrue('契约：warnings 是数组', Array.isArray(r.warnings));
  H.checkTrue('契约：stats 是对象', r.stats && typeof r.stats === 'object');
  assertIssueShape('契约', r.blocking[0]);
  H.check('契约：blocking 里的 level 都是 blocking',
    r.blocking.every(function (i) { return i.level === 'blocking'; }), true);
}

// ── 3. publishable 与 blocking / warnings 的对应关系 ──
{
  const b = C.checkArticle(payload({ title: '' }));
  H.check('关系：有 blocking → publishable false', b.publishable, false);
  H.checkContains('关系：有 blocking → summary 带数量', b.summary, '1 个阻断项');

  const w = C.checkArticle(payload({ title: ' 前后有空格 ' }));
  H.check('关系：只有 warning → publishable true', w.publishable, true);
  H.check('关系：只有 warning → blocking 为空', w.blocking, []);
  H.checkTrue('关系：warning 落在 warnings', has(w.warnings, 'TITLE_WHITESPACE'));
  H.checkContains('关系：只有 warning 时 summary 提示条数', w.summary, '1 条警告');
  H.check('关系：warning 的 level 是 warning',
    w.warnings.every(function (i) { return i.level === 'warning'; }), true);
}

// ── 4. 标题 ──
{
  const empty = C.checkArticle(payload({ title: '' }));
  H.checkTrue('标题：空标题报 TITLE_EMPTY', has(empty.blocking, 'TITLE_EMPTY'));

  const spaces = C.checkArticle(payload({ title: '   \n\t ' }));
  H.checkTrue('标题：只有空白报 TITLE_EMPTY', has(spaces.blocking, 'TITLE_EMPTY'));
  H.check('标题：只有空白不会同时报 TITLE_WHITESPACE', has(spaces.warnings, 'TITLE_WHITESPACE'), false);

  const notStr = C.checkArticle(payload({ title: 123 }));
  H.checkTrue('标题：非字符串报 TITLE_MISSING', has(notStr.blocking, 'TITLE_MISSING'));

  const ws = C.checkArticle(payload({ title: '  标题  ' }));
  H.checkTrue('标题：首尾空白报 TITLE_WHITESPACE', has(ws.warnings, 'TITLE_WHITESPACE'));
  H.check('标题：首尾空白不阻断发布', ws.publishable, true);

  const max = C.publishLimits().titleMaxLength;
  H.check('标题：阈值从共享配置读（64）', max, 64);
  H.check('标题：阈值与 shared/wechat-limits.json 一致', max, L.RAW.publishLimits.titleMaxLength.value);

  const atLimit = C.checkArticle(payload({ title: '题'.repeat(max) }));
  H.check('标题：恰好等于上限不报', has(atLimit.warnings, 'TITLE_TOO_LONG'), false);
  H.check('标题：等于上限仍可发布', atLimit.publishable, true);

  const over = C.checkArticle(payload({ title: '题'.repeat(max + 1) }));
  H.checkTrue('标题：超长报 TITLE_TOO_LONG', has(over.warnings, 'TITLE_TOO_LONG'));
  H.check('标题：超长是 warning 不是 blocking', has(over.blocking, 'TITLE_TOO_LONG'), false);
  H.check('标题：超长不阻断发布', over.publishable, true);
  const longIssue = over.warnings.filter(function (i) { return i.code === 'TITLE_TOO_LONG'; })[0];
  H.checkContains('标题：超长的 detail 标注「约定值，需人工确认」', longIssue && longIssue.detail, '约定值，需人工确认');
  H.checkNotContains('标题：超长的 detail 不冒充「微信规定」', longIssue && longIssue.detail, '微信规定');

  const nl = C.checkArticle(payload({ title: '第一行\n第二行' }));
  H.checkTrue('标题：含换行报 TITLE_MULTILINE', has(nl.warnings, 'TITLE_MULTILINE'));
}

// ── 5. 正文结构 ──
{
  const empty = C.checkArticle(payload({ html: '' }));
  H.checkTrue('正文：空正文报 BODY_EMPTY', has(empty.blocking, 'BODY_EMPTY'));
  H.check('正文：空正文阻断发布', empty.publishable, false);

  const noBlock = C.checkArticle(payload({ html: '<p>一段没有 data-block 的文字</p>\n' + MP }));
  H.checkTrue('正文：无 data-block 报 NO_BLOCKS', has(noBlock.blocking, 'NO_BLOCKS'));

  const noText = C.checkArticle(payload({
    html: '<section data-block="1"><svg viewBox="0 0 750 100"><rect width="10" height="10"/></svg></section>\n' + MP,
  }));
  // 纯图册是**合法**的公众号图文（图形本身就是内容），所以判 warning 而非 blocking。
  // 早期版本判 blocking，会把正常的图册文章挡在门外。
  H.checkTrue('正文：只有图形没有文字报 BODY_TEXT_EMPTY（警告级）', has(noText.warnings, 'BODY_TEXT_EMPTY'));
  H.check('正文：纯图册不判阻断（可发布）', has(noText.blocking, 'BODY_TEXT_EMPTY'), false);
  H.check('正文：纯图册仍可发布', noText.publishable, true);

  const bodyMax = C.publishLimits().bodyMaxLength;
  H.check('正文：阈值从共享配置读（20000）', bodyMax, 20000);
  const longBody = C.checkArticle(payload({
    html: '<section data-block="1"><p>' + '字'.repeat(bodyMax + 10) + '</p></section>\n' + MP,
  }));
  H.checkTrue('正文：超长报 BODY_TOO_LONG', has(longBody.warnings, 'BODY_TOO_LONG'));
  H.check('正文：超长是 warning', has(longBody.blocking, 'BODY_TOO_LONG'), false);
  const longIssue = longBody.warnings.filter(function (i) { return i.code === 'BODY_TOO_LONG'; })[0];
  H.checkContains('正文：超长的 detail 标注「约定值，需人工确认」', longIssue && longIssue.detail, '约定值，需人工确认');
  H.check('正文：stats.bodyChars 按可见字符计',
    C.checkArticle(payload({ html: '<section data-block="1"><p>一二三</p></section>\n' + MP })).stats.bodyChars, 3);
}

// ── 6. 图片 ──
{
  const img = function (src) {
    return '<section data-block="1"><p>图</p><img src="' + src + '"/></section>\n' + MP;
  };
  const local = C.checkArticle(payload({ html: img('./a.png') }));
  H.checkTrue('图片：相对路径报 IMG_LOCAL_SRC', has(local.blocking, 'IMG_LOCAL_SRC'));
  H.check('图片：相对路径阻断发布', local.publishable, false);
  H.check('图片：stats.localImages 计数', local.stats.localImages, 1);
  const localIssue = local.blocking.filter(function (i) { return i.code === 'IMG_LOCAL_SRC'; })[0];
  H.checkContains('图片：where 定位到图片序号', localIssue && localIssue.where, '图片 #1');
  assertIssueShape('图片/本地路径', localIssue);

  H.checkTrue('图片：file: 协议报 IMG_LOCAL_SRC',
    has(C.checkArticle(payload({ html: img('file:///Users/x/a.png') })).blocking, 'IMG_LOCAL_SRC'));
  H.checkTrue('图片：Windows 盘符路径报 IMG_LOCAL_SRC',
    has(C.checkArticle(payload({ html: img('C:\\img\\a.png') })).blocking, 'IMG_LOCAL_SRC'));
  H.checkTrue('图片：空 src 报 IMG_LOCAL_SRC',
    has(C.checkArticle(payload({ html: '<section data-block="1"><p>图</p><img src=""/></section>\n' + MP })).blocking, 'IMG_LOCAL_SRC'));

  H.check('图片：https 外链不报',
    has(C.checkArticle(payload({ html: img('https://example.com/a.png') })).blocking, 'IMG_LOCAL_SRC'), false);
  H.check('图片：协议相对 URL 不报（插件会补 https，content.js classifyImages）',
    has(C.checkArticle(payload({ html: img('//example.com/a.png') })).blocking, 'IMG_LOCAL_SRC'), false);
  H.check('图片：data URL 不报',
    has(C.checkArticle(payload({ html: img('data:image/png;base64,AAAA') })).blocking, 'IMG_LOCAL_SRC'), false);

  const mixed = C.checkArticle(payload({
    html: '<section data-block="1"><p style="margin:0"><span leaf="">三图</span></p>' +
      '<span leaf=""><img src="https://mmbiz.qpic.cn/a.png" style="display:block;max-width:none !important"/></span>' +
      '<span leaf=""><img src="https://cdn.x/b.png" style="display:block;max-width:none !important"/></span>' +
      '<span leaf=""><img src="data:image/png;base64,AA" style="display:block;max-width:none !important"/></span>' +
      '</section>\n' + MP,
  }));
  H.check('图片：mmbiz 计数', mixed.stats.mmbiz, 1);
  H.check('图片：需上传计数', mixed.stats.needsUpload, 1);
  H.check('图片：内嵌计数', mixed.stats.dataURL, 1);
  H.check('图片：总数', mixed.stats.imageCount, 3);
  H.check('图片：三类混合仍可发布', mixed.publishable, true);

  // drag-carousel 把图放在 background-image:url() 里，只统计 <img> 会让报告显示「图片 0」
  const bg = C.checkArticle(payload({
    html: '<section data-block="1"><p>图册</p><div style="background-image:url(https://mmbiz.qpic.cn/a.png)"></div>'
      + '<div style="background-image:url(./local.png)"></div></section>\n' + MP,
  }));
  H.check('图片：background-image 也计入统计', bg.stats.imageCount, 2);
  H.check('图片：background-image 的 mmbiz 计入', bg.stats.mmbiz, 1);
  H.checkTrue('图片：background-image 的本地路径同样报 IMG_LOCAL_SRC', has(bg.blocking, 'IMG_LOCAL_SRC'));

  const bgSame = C.checkArticle(payload({
    html: '<section data-block="1"><p>图</p><img src="https://a/b.png"/><div style="background-image:url(https://a/b.png)"></div></section>\n' + MP,
  }));
  H.check('图片：同一个 src 出现在 img 与 url() 里只算一次', bgSame.stats.imageCount, 1);

  // 渲染出的 drag-carousel 产物必须被统计到（防止组件改实现后统计悄悄归零）
  const drag = C.check({
    title: '拖拽图册',
    blocks: [
      { type: 'drag-carousel', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] },
      { type: 'reveal', coverLines: ['点我'], bodyLines: ['正文'] },
    ],
  });
  H.check('图片：drag-carousel 的图在 stats 里可见', drag.stats.imageCount, 2);
  H.check('图片：drag-carousel 的图归类为 mmbiz', drag.stats.mmbiz, 2);
}

// ── 7. 微信特有机制 ──
{
  const missing = C.checkArticle(payload({ html: '<section data-block="1"><p>文字</p></section>\n' }));
  H.checkTrue('机制：缺 mp-style-type 由 validate 报 RENDER_NO_MP_STYLE_TYPE',
    has(missing.blocking, 'RENDER_NO_MP_STYLE_TYPE'));
  H.check('机制：缺 mp-style-type 阻断发布', missing.publishable, false);

  const dup = C.checkArticle(payload({
    html: '<section data-block="1"><p>文字</p>' + MP + '</section>\n' + MP,
  }));
  H.checkTrue('机制：重复 mp-style-type 报 MP_STYLE_TYPE_DUPLICATE', has(dup.blocking, 'MP_STYLE_TYPE_DUPLICATE'));
  H.check('机制：统计 mp-style-type 份数', dup.stats.mpStyleTypeCount, 2);

  // 画布 1:1 后规则是「viewBox 宽必须等于 width 属性」。这里 viewBox 640
  // 而没写 width（默认不带 width 属性的 svg 不参与 ②b 检查），所以用
  // viewBox 750 + width 677 这个真机踩过的组合来触发。
  const vb = C.checkArticle(payload({
    html: '<section data-block="1"><svg viewBox="0 0 750 100" width="677"><text><tspan leaf="">字</tspan></text></svg></section>\n' + MP,
  }));
  H.checkTrue('机制：viewBox 宽 ≠ width 由 validate 报 RENDER_VIEWBOX_WIDTH', has(vb.blocking, 'RENDER_VIEWBOX_WIDTH'));

  const bad = C.checkArticle(payload({
    html: '<section data-block="1"><script>x()</script><p>文字</p></section>\n' + MP,
  }));
  H.checkTrue('机制：script 报 RENDER_BANNED_ELEMENT', has(bad.blocking, 'RENDER_BANNED_ELEMENT'));
}

// ── 8. validate 的 error 升级为 blocking ──
{
  // 覆盖 validate 的多个类别，确认统一升级规则没有漏项
  const cases = [
    ['BANNED_ON_ATTR', '<section data-block="1"><p onclick="x()">文字</p></section>'],
    ['URL_QUOTED', '<section data-block="1"><p>文字</p><div style="background:url(\'https://x/a.png\')"></div></section>'],
    ['MAX_WIDTH', '<section data-block="1"><p>文字</p><div style="max-width:100px"></div></section>'],
    ['NEG_MARGIN_LEFT', '<section data-block="1"><p>文字</p><div style="margin-left:-10px"></div></section>'],
    ['POSITION_NO_FLEX', '<section data-block="1"><p>文字</p><div style="position:absolute"></div></section>'],
    ['PERCENT_WIDTH', '<section data-block="1"><p>文字</p><svg viewBox="0 0 750 10" width="100%"><rect width="10" height="10"/></svg></section>'],
    ['WH_INDEFINITE', '<section data-block="1"><p>文字</p><svg viewBox="0 0 750 10"><animate attributeName="width" values="1;2" repeatCount="indefinite"/></svg></section>'],
    ['TEXT_NO_TSPAN_LEAF', '<section data-block="1"><svg viewBox="0 0 750 10"><text>裸文本</text></svg></section>'],
    ['MEDIA_QUERY', '<section data-block="1"><p>文字</p><style>@media (max-width:600px){}</style></section>'],
    ['SMIL_ATTR_NOT_ALLOWED', '<section data-block="1"><p>文字</p><svg viewBox="0 0 750 10"><animate attributeName="filter" values="a;b"/></svg></section>'],
  ];
  for (const c of cases) {
    const r = C.checkArticle(payload({ html: c[1] + '\n' + MP }));
    H.checkTrue('升级：' + c[0] + ' 在 blocking 里', has(r.blocking, 'RENDER_' + c[0]));
    H.check('升级：' + c[0] + ' 使 publishable=false', r.publishable, false);
  }
  const r = C.checkArticle(payload({ html: '<section data-block="1"><p onclick="x()">文字</p></section>\n' + MP }));
  const upgraded = r.blocking.filter(function (i) { return i.code === 'RENDER_BANNED_ON_ATTR'; })[0];
  H.check('升级：level 重写为 blocking', upgraded && upgraded.level, 'blocking');
  H.checkTrue('升级：原 why 保留在 detail', String(upgraded && upgraded.detail).length > 0);
  assertIssueShape('升级', upgraded);
}

// ── 9. 自包含性 ──
{
  const ok = C.checkSelfContained('<html><head><style>a{}</style></head><body></body></html>');
  H.check('自包含：纯内联页面无问题', ok, []);

  const link = C.checkSelfContained('<html><head><link rel="stylesheet" href="https://cdn.x/a.css"></head></html>');
  H.check('自包含：外链 stylesheet 报 1 条', link.length, 1);
  H.check('自包含：值是 warning', link[0] && link[0].level, 'warning');
  H.check('code 是 PAGE_NOT_SELF_CONTAINED', link[0] && link[0].code, 'PAGE_NOT_SELF_CONTAINED');

  const script = C.checkSelfContained('<html><body><script src="./x.js"></script></body></html>');
  H.check('自包含：外链 script 报 1 条', script.length, 1);

  // JSON script 里被转义的 <link>（\u003c）不是页面级外链，不应误报。
  // 旧版产物页把正文嵌在 JSON payload script 里；新版正文直嵌预览容器，
  // 但扫描器对「转义 markup 躺在 script 容器里」的豁免行为不变。
  const payloadOnly = C.checkSelfContained('<script type="application/json">{"html":"\\u003clink rel=stylesheet href=x\\u003e"}</script>');
  H.check('自包含：JSON script 内被转义的 <link> 不误报', payloadOnly, []);

  const withPage = C.checkArticle({
    payload: payload(),
    html: '<html><head><link rel="stylesheet" href="https://cdn.x/a.css"></head><body></body></html>',
  });
  H.checkTrue('自包含：产物页外链进入 warnings', has(withPage.warnings, 'PAGE_NOT_SELF_CONTAINED'));
  H.check('自包含：产物页外链不阻断发布', withPage.publishable, true);
}

// ── Task 5 补登记的组件清单（差集推导，不手抄字面）──
//
// Task 5 之前 COMPONENT_REQUIREMENTS 有 14 个 entry：4 个 minImages 图册类 +
// reveal + card-flip + 8 个空 entry。把这 14 个名字当差集基准，用
// listComponents() 一减，得到的就是「本批补登记的那 9 个」。
// 为什么不两处各写一遍字面清单：改一处忘一处就会漂移（fix round 2 抓到的正是这个）。
// 差集式写法让 render.js 将来加组件时，下面两处断言自动跟上——按仓库纪律新组件
// 本就要补 demo 块，届时「demo 覆盖」断言会提醒，不会 silent 少一项。
const PRE_TASK5_ENTRIES = ['drag-carousel', 'swipe-gallery', 'auto-carousel', 'tap-slider',
  'reveal', 'card-flip', 'svg-card', 'image-card', 'ghost-links', 'zone-flip',
  'clip-reveal', 'dismiss-overlay', 'spacer-collapse', 'snap-gallery'];
const NEWLY_REGISTERED = R.listComponents().filter(function (t) {
  return PRE_TASK5_ENTRIES.indexOf(t) === -1;
});

// ── 10. check(doc)：spec 层 ──
{
  const good = {
    title: '端到端文章',
    blocks: [
      { type: 'reveal', coverLines: ['点我展开'], bodyLines: ['展开后的正文'] },
      { type: 'swipe-gallery', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] },
    ],
  };
  const r = C.check(good);
  H.check('check(doc)：好文章 publishable', r.publishable, true);
  H.check('check(doc)：好文章 blocking 为空', r.blocking, []);
  H.check('check(doc)：stats.blockCount = 2', r.stats.blockCount, 2);

  const title = C.check({ title: '  ', blocks: good.blocks });
  H.checkTrue('check(doc)：只有空白的标题报 TITLE_EMPTY', has(title.blocking, 'TITLE_EMPTY'));

  const ws = C.check({ title: ' 前后空白 ', blocks: good.blocks });
  H.checkTrue('check(doc)：能从 spec 原文发现首尾空白', has(ws.warnings, 'TITLE_WHITESPACE'));
  H.check('check(doc)：首尾空白只报一次', codes(ws.warnings).filter(function (c) { return c === 'TITLE_WHITESPACE'; }).length, 1);

  const noBlocks = C.check({ title: 'x' });
  H.checkTrue('check(doc)：缺 blocks 报 SPEC_NO_BLOCKS', has(noBlocks.blocking, 'SPEC_NO_BLOCKS'));

  const emptyBlocks = C.check({ title: 'x', blocks: [] });
  H.checkTrue('check(doc)：空 blocks 报 SPEC_EMPTY_BLOCKS', has(emptyBlocks.blocking, 'SPEC_EMPTY_BLOCKS'));

  const oneImg = C.check({ title: 'x', blocks: [{ type: 'swipe-gallery', images: [{ src: 'https://a/b.png' }] }] });
  H.checkTrue('check(doc)：图册只有 1 张图报 COMPONENT_IMAGES', has(oneImg.blocking, 'COMPONENT_IMAGES'));
  H.checkContains('check(doc)：COMPONENT_IMAGES 定位到组件序号',
    (oneImg.blocking.filter(function (i) { return i.code === 'COMPONENT_IMAGES'; })[0] || {}).where, '第 1 个组件');

  const noSrc = C.check({ title: 'x', blocks: [{ type: 'tap-slider', images: [{}, { src: 'https://a/b.png' }] }] });
  H.checkTrue('check(doc)：图片缺 src 报 COMPONENT_IMAGE_NO_SRC', has(noSrc.blocking, 'COMPONENT_IMAGE_NO_SRC'));

  // reveal / card-flip 的必填 props 按**现行 API 名**登记：reveal 要
  // coverLines + bodyLines（coverText/coverHtml 是老写法，组件层仍兼容），
  // card-flip 要 cards:[{frontLines,backLines}] 或 frontLines + backLines。
  // 「缺必填仍报」这条判据不能删，只是报的对象从旧名换成新名。
  const revealMiss = C.check({ title: 'x', blocks: [{ type: 'reveal', coverLines: ['封面'] }] });
  H.checkTrue('check(doc)：reveal 缺 bodyLines 报 COMPONENT_MISSING_PROP', has(revealMiss.blocking, 'COMPONENT_MISSING_PROP'));

  const revealNoCover = C.check({ title: 'x', blocks: [{ type: 'reveal', bodyLines: ['正文'] }] });
  H.checkTrue('check(doc)：reveal 缺 coverLines 报 COMPONENT_MISSING_PROP', has(revealNoCover.blocking, 'COMPONENT_MISSING_PROP'));

  // htmlPropsExample：报缺字段时给的**值样例**必须是行数组形状。
  // 存在理由（check.js 的 reveal entry）：coverLines/bodyLines 收的是字符串数组，
  // 样例若写成 "<p>内容</p>" 会把人带去向行数组 prop 里塞 HTML 串。
  const noCoverFix = (revealNoCover.blocking.filter(function (i) { return i.code === 'COMPONENT_MISSING_PROP'; })[0] || {}).fix;
  H.checkContains('check(doc)：reveal 缺 coverLines 的 fix 带行数组样例', noCoverFix, '每行一句');
  H.checkNotContains('check(doc)：reveal 缺 coverLines 的 fix 不含 HTML 串样例', noCoverFix, '<p>内容</p>');
  H.checkContains('check(doc)：reveal 缺 coverLines 的 fix 点名该 prop', noCoverFix, 'coverLines');

  // fallback 路径：entry 没给 htmlPropsExample 时，fix 回落到通用 HTML 串样例
  // （留给将来「收 HTML 串」的 prop 用）。用临时 entry 验，验完立刻删——
  // COMPONENT_REQUIREMENTS 是模块级共享表，留着会污染下面的登记表对齐断言。
  const FAKE_HTML_PROPS = 'zz-fake-html-props';
  const entriesBefore = Object.keys(C.COMPONENT_REQUIREMENTS).length;
  C.COMPONENT_REQUIREMENTS[FAKE_HTML_PROPS] = { htmlProps: ['whatever'] };
  const fallbackFix = (C.check({ title: 'x', blocks: [{ type: FAKE_HTML_PROPS }] }).blocking
    .filter(function (i) { return i.code === 'COMPONENT_MISSING_PROP'; })[0] || {}).fix;
  delete C.COMPONENT_REQUIREMENTS[FAKE_HTML_PROPS];
  H.check('check(doc)：临时 entry 用完已删（共享表不被污染）',
    Object.keys(C.COMPONENT_REQUIREMENTS).length, entriesBefore);
  H.checkContains('check(doc)：没给 htmlPropsExample 时 fix 回落通用样例', fallbackFix, '<p>内容</p>');
  H.checkContains('check(doc)：回落样例仍点名缺的 prop', fallbackFix, 'whatever');

  // 单牌写法（不用 cards 数组）：frontLines + backLines 才算齐
  const flipPair = C.check({ title: 'x', blocks: [{ type: 'card-flip', frontLines: ['正面'], backLines: ['背面'] }] });
  H.check('check(doc)：card-flip 有 frontLines + backLines 不报缺字段',
    has(flipPair.blocking, 'COMPONENT_MISSING_PROP'), false);

  const flipMiss = C.check({ title: 'x', blocks: [{ type: 'card-flip', height: 300 }] });
  H.checkTrue('check(doc)：card-flip 缺 cards/frontLines 报 COMPONENT_MISSING_PROP', has(flipMiss.blocking, 'COMPONENT_MISSING_PROP'));

  // 半套单牌 props 也算缺：只有 frontLines 没有 backLines
  const flipHalf = C.check({ title: 'x', blocks: [{ type: 'card-flip', frontLines: ['正面'] }] });
  H.checkTrue('check(doc)：card-flip 只有 frontLines 报 COMPONENT_MISSING_PROP', has(flipHalf.blocking, 'COMPONENT_MISSING_PROP'));

  const unknown = C.check({ title: 'x', blocks: [{ type: 'no-such' }] });
  H.checkTrue('check(doc)：真未知类型报 COMPONENT_UNKNOWN', has(unknown.blocking, 'COMPONENT_UNKNOWN'));

  // 已建成但一度未登记的组件不得再被误报「未知组件类型」——
  // 这正是本任务清掉的存量 bug 类别（16 个阻断项里有 9 个是它）。
  // 清单走差集推导（见上面 NEWLY_REGISTERED），不在这里手抄第二遍。
  H.checkTrue('check(doc)：差集推导出的新登记组件非空（否则 guard 空转）', NEWLY_REGISTERED.length > 0);
  for (const t of NEWLY_REGISTERED) {
    const r = C.check({ title: 'x', blocks: [{ type: t }] });
    H.check('check(doc)：' + t + ' 不再报 COMPONENT_UNKNOWN', has(r.blocking, 'COMPONENT_UNKNOWN'), false);
  }

  // 登记表必须与 render.js 注册表双向对齐：漏登记 → 已建成组件被误报未知；
  // 多登记 → 组件删了检查器还在放行。两者都是发布门与实现漂移。
  const registry = R.listComponents();
  const notRegistered = registry.filter(function (t) { return !(t in C.COMPONENT_REQUIREMENTS); });
  H.check('check(doc)：COMPONENT_REQUIREMENTS 覆盖注册表全部 ' + registry.length + ' 个组件', notRegistered, []);
  const staleEntries = Object.keys(C.COMPONENT_REQUIREMENTS).filter(function (t) { return registry.indexOf(t) === -1; });
  H.check('check(doc)：COMPONENT_REQUIREMENTS 没有已删组件的残留 entry', staleEntries, []);

  const localImg = C.check({ title: 'x', blocks: [{ type: 'swipe-gallery', images: [{ src: './a.png' }, { src: './b.png' }] }] });
  H.checkTrue('check(doc)：本地图在 spec 层就被拦住', has(localImg.blocking, 'IMG_LOCAL_SRC'));

  const notObj = C.check([{ type: 'reveal' }]);
  H.checkTrue('check(doc)：顶层是数组报 SPEC_INVALID', has(notObj.blocking, 'SPEC_INVALID'));

  // 渲染期才暴露的错误（dur 非法）要变成 SPEC_RENDER_FAILED，而不是抛异常。
  // 注意结构层检查会先拦住 reveal 的缺字段，所以这里用一个参数齐全、只有 dur 非法的 spec。
  const renderFail = C.check({ title: 'x', blocks: [{ type: 'reveal', coverLines: ['a'], bodyLines: ['b'], dur: 'abc' }] });
  H.checkTrue('check(doc)：渲染期异常报 SPEC_RENDER_FAILED', has(renderFail.blocking, 'SPEC_RENDER_FAILED'));
  H.check('check(doc)：渲染期异常 publishable=false', renderFail.publishable, false);
}

// ── 10b. demo spec：本批自己的 demo 要过本批自己的发布门 ──
// 这条是 Task 5 的立案现场：补登记之前 demo 常驻 16 个阻断项
// （9 个组件未登记 + 2 个 reveal + 3 张 card-flip 牌），发布门形同虚设。
{
  const demoPath = path.join(__dirname, '..', 'demo', 'style-demo.spec.json');
  H.checkTrue('demo：style-demo.spec.json 存在', fs.existsSync(demoPath));
  const demoDoc = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
  const r = C.check(demoDoc);
  H.check('demo：publishable', r.publishable, true);
  H.check('demo：blocking 为空（存量 16 阻断清零）', r.blocking, []);
  H.checkContains('demo：summary 说可以发布', r.summary, '可以发布');
  H.check('demo：块数与 spec 一致', r.stats.blockCount, demoDoc.blocks.length);
  H.checkTrue('demo：有可见文字（不是纯图册）', r.stats.bodyChars > 0);
  H.checkTrue('demo：有 SVG', r.stats.svgCount > 0);
  H.checkTrue('demo：有图片', r.stats.imageCount > 0);
  H.check('demo：图片全是外链/内嵌，没有本地路径', r.stats.localImages, 0);
  // 图片警告单独钉住：demo 的 50 张占位图全是 picsum 外链，
  // IMG_ALL_NEED_UPLOAD 说的「导入时插件要下载上传 50 张」对 demo 是真话，
  // 不是发布门放水换来的，也不阻断发布。这条此前被 16 个阻断项挡着看不见
  // （结构层有阻断就跳过渲染，警告压根不生成）。
  // 若哪天它消失了（占位图换成 mmbiz/内嵌），说明 demo 图片来源口径变了，
  // 那是有意的决定——届时改这里，别顺手把断言删掉。
  H.check('demo：唯一警告是 IMG_ALL_NEED_UPLOAD（占位图全走外链）',
    r.warnings.map(function (w) { return w.code; }), ['IMG_ALL_NEED_UPLOAD']);
  // demo 必须真的覆盖本批补登记的组件，否则「0 阻断」可能只是因为 demo 里
  // 没有它们——登记表对不对就验不到了。清单与 §10 共用 NEWLY_REGISTERED，
  // 不在这里手抄第二遍。
  //
  // 2026-11-13：door-reveal / layout-box 的 demo 块由**集成 agent** 统一补
  // （demo/style-demo.spec.json 是它的交付面，本批 owner 不改 demo）。在它
  // 补块前把这两个从覆盖断言里排除；补块后从 PENDING_DEMO 删掉即可恢复严格覆盖。
  const PENDING_DEMO = ['door-reveal', 'layout-box'];
  const usedTypes = demoDoc.blocks.map(function (b) { return b.type; });
  const uncovered = NEWLY_REGISTERED.filter(function (t) {
    return PENDING_DEMO.indexOf(t) === -1 && usedTypes.indexOf(t) === -1;
  });
  H.check('demo：覆盖本批补登记的 ' + NEWLY_REGISTERED.length + ' 个组件（待集成 agent 补 demo 的除外）',
    uncovered, []);
}

// ── 11. render 产物里已有 path 层带组件文字的情况（提示误报边界） ──
{
  // drag-carousel 本身没有文字，只有一张图 —— 应该被 BODY_TEXT_EMPTY 拦住，
  // 这不是误报：微信正文里它就是一块图，作者必须另配文字。
  const r = C.check({
    title: '光图册',
    blocks: [{ type: 'drag-carousel', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] }],
  });
  H.checkTrue('边界：纯图册文章报 BODY_TEXT_EMPTY（警告级）', has(r.warnings, 'BODY_TEXT_EMPTY'));
  H.check('边界：纯图册文章仍可发布', r.publishable, true);
}

// ── 12. issue 的 fix 必须可操作 ──
{
  const r = C.checkArticle(payload({ title: '', html: '<section data-block="1"><p>字</p><img src="./x.png"/></section>\n' + MP }));
  const all = r.blocking.concat(r.warnings);
  H.checkTrue('fix：每条 issue 都有非空 fix', all.length > 0 && all.every(function (i) {
    return typeof i.fix === 'string' && i.fix.length > 0 && i.fix !== 'undefined';
  }));
  H.checkTrue('fix：中文内容', all.every(function (i) { return /[\u4e00-\u9fa5]/.test(i.fix); }));
}

// ── 13. CLI ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-check-'));
  const runCli = function (args) {
    try {
      const out = execFileSync('node', [path.join(LIB, 'cli.js')].concat(args),
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
      return { code: 0, out: out };
    } catch (e) {
      return { code: e.status, out: (e.stdout || '') + (e.stderr || '') };
    }
  };
  const write = function (name, doc) {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, typeof doc === 'string' ? doc : JSON.stringify(doc), 'utf8');
    return p;
  };

  const good = write('good.json', {
    title: '发布检查测试文章',
    blocks: [
      { type: 'reveal', coverLines: ['点击展开'], bodyLines: ['展开后的正文内容'] },
      { type: 'tap-slider', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], height: 700 },
    ],
  });
  const warnOnly = write('warn.json', {
    title: ' 首尾带空格 ',
    blocks: [{ type: 'reveal', coverLines: ['点击'], bodyLines: ['正文'] }],
  });
  const bad = write('bad.json', {
    title: '',
    blocks: [{ type: 'swipe-gallery', images: [{ src: './a.png' }, { src: './b.png' }] }],
  });

  // 好文章：人类报告 + 退出码
  const ok = runCli(['check', good]);
  H.check('cli：好文章退出码 0', ok.code, 0);
  H.checkContains('cli：好文章打印 ✅ 可以发布', ok.out, '✅ 可以发布');
  H.checkNotContains('cli：好文章不出现阻断标题', ok.out, '❌');

  const okStrict = runCli(['check', good, '--strict']);
  //
  // good.json 用 reveal（含 foreignObject + SMIL）。
  //
  // 2026-10-28：这里曾期望退出 3 —— 那时有一条 SVG_NEEDS_JSAPI_CHANNEL
  // 警告（提醒「必须走 JSAPI 通道」）。但那条检查把**插件的运行时状态**
  // 报成了「产物有问题」，产物本身完全没问题，作者也无法自行处理，
  // 挂在面板上只是噪音。那条检查已移到插件运行时（content.js 的
  // injectHTML 在回退路径上主动拦下含 SVG 交互的产物并报错）。
  //
  // 现在产物侧没有这条警告 → --strict 全过。
  H.check('cli：--strict 全过退出码 0', okStrict.code, 0);
  H.checkNotContains('cli：报告里不再有 JSAPI 通道警告', okStrict.out, 'JSAPI');

  // 不含 SVG 的产物（纯 HTML）→ 没有通道警告 → --strict 退出 0。
  // 用 reveal 之外的方式给正文加可见文字，避免 BODY_TEXT_EMPTY 警告。
  const noSvg = write('nosvg.json', {
    title: '纯 HTML 文章',
    blocks: [
      { type: 'drag-carousel', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] },
    ],
  });
  const noSvgReport = runCli(['check', noSvg, '--strict']);
  H.checkNotContains('cli：纯 HTML 产物不报 JSAPI 通道警告', noSvgReport.out, 'JSAPI');
  H.check('cli：纯 HTML 产物 --strict 因内容警告退 3', noSvgReport.code, 3);

  // 只有警告：--strict 退出 3，非 strict 退出 0
  const warn = runCli(['check', warnOnly]);
  H.check('cli：只有警告非 strict 退出码 0', warn.code, 0);
  H.checkContains('cli：只有警告仍打印 ✅', warn.out, '✅ 可以发布');
  H.checkContains('cli：警告项以小标题列出', warn.out, '警告项');
  H.check('cli：只有警告 --strict 退出码 3', runCli(['check', warnOnly, '--strict']).code, 3);

  // 有阻断：非 strict 退出 0，strict 退出 2
  const b = runCli(['check', bad]);
  H.check('cli：有阻断非 strict 退出码 0', b.code, 0);
  H.checkContains('cli：阻断报告结尾带数量', b.out, '❌ 有 ');
  H.checkContains('cli：阻断报告结尾提示修完才能发布', b.out, '修完才能发布');
  H.checkContains('cli：报告带修复建议', b.out, '修复：');
  H.checkContains('cli：报告带定位', b.out, '位置：');
  H.check('cli：有阻断 --strict 退出码 2', runCli(['check', bad, '--strict']).code, 2);

  // 坏 spec 也先尝试渲染：组件图册缺图 → 结构阻断
  const fewImgs = write('few.json', { title: 'x', blocks: [{ type: 'swipe-gallery', images: [{ src: 'https://a/b.png' }] }] });
  const fewOut = runCli(['check', fewImgs, '--json']);
  let fewJson = null;
  try { fewJson = JSON.parse(fewOut.out); } catch (e) { fewJson = null; }
  H.check('cli：结构阻断下 --json 仍可解析', fewJson !== null, true);
  H.check('cli：结构阻断下 publishable=false', fewJson && fewJson.publishable, false);
  H.checkTrue('cli：结构阻断下含 COMPONENT_IMAGES',
    !!fewJson && fewJson.blocking.some(function (i) { return i.code === 'COMPONENT_IMAGES'; }));

  // --json
  const j = runCli(['check', bad, '--json']);
  let parsed = null;
  let parseErr = null;
  try { parsed = JSON.parse(j.out); } catch (e) { parseErr = e; }
  H.check('cli：--json 可解析', parseErr, null);
  H.check('cli：--json 带 publishable', parsed && parsed.publishable, false);
  H.checkTrue('cli：--json 的 blocking 非空', parsed && parsed.blocking.length > 0);
  H.checkTrue('cli：--json 带 summary', parsed && typeof parsed.summary === 'string' && parsed.summary.length > 0);
  H.checkTrue('cli：--json 带 stats', parsed && parsed.stats && typeof parsed.stats === 'object');
  H.checkTrue('cli：--json 每条含 code/level/title/detail/fix/where',
    parsed && parsed.blocking.every(function (i) {
      return ['code', 'level', 'title', 'detail', 'fix', 'where'].every(function (k) { return k in i; });
    }));
  H.check('cli：--json 不带 ANSI 转义', /\x1b\[/.test(j.out), false);

  const jOk = runCli(['check', good, '--json']);
  const parsedOk = JSON.parse(jOk.out);
  H.check('cli：--json 好文章 publishable=true', parsedOk.publishable, true);
  H.check('cli：--json 好文章 blocking 为空', parsedOk.blocking, []);
  H.check('cli：--json 输出 exitCode 字段', parsedOk.exitCode, 0);
  H.check('cli：--json --strict 的 exitCode 与进程码一致', JSON.parse(runCli(['check', warnOnly, '--strict', '--json']).out).exitCode, 3);

  // --html 模式：先在内存里渲染，再落盘成文章页
  const rendered = R.render({
    title: '已渲染文章检查',
    blocks: [{ type: 'reveal', coverLines: ['点我'], bodyLines: ['隐藏的正文'] }],
  });
  const htmlPath = path.join(tmp, 'article.html');
  fs.writeFileSync(htmlPath, rendered.html, 'utf8');
  const h = runCli(['check', '--html', htmlPath]);
  H.check('cli：--html 模式退出码 0', h.code, 0);
  H.checkContains('cli：--html 模式识别出标题字数', h.out, '标题 7 字');
  const hJson = JSON.parse(runCli(['check', '--html', htmlPath, '--json']).out);
  H.check('cli：--html --json publishable', hJson.publishable, true);
  H.check('cli：--html 读到标题长度', hJson.stats.titleLength, 7);

  // --html 指向一个没有文章内容的页面：这是文件级错误（不是文章的发布阻断），所以 1
  const npPath = write('nopayload.html', '<html><body><p>hi</p></body></html>');
  const np = runCli(['check', '--html', npPath]);
  H.check('cli：--html 无文章内容退出码 1', np.code, 1);
  H.checkContains('cli：--html 无文章内容有中文提示', np.out, '找不到文章内容');
  H.check('cli：--html 无文章内容 --strict 仍是 1', runCli(['check', '--html', npPath, '--strict']).code, 1);

  // 文件级错误：退出码 1
  const missing = runCli(['check', path.join(tmp, 'nope.json')]);
  H.check('cli：spec 不存在退出码 1', missing.code, 1);
  H.checkContains('cli：spec 不存在有中文提示', missing.out, '读不到规格文件');

  const badJson = runCli(['check', write('broken.json', '{ not json')]);
  H.check('cli：坏 JSON 退出码 1', badJson.code, 1);
  H.checkContains('cli：坏 JSON 说明原因', badJson.out, '不是合法 JSON');

  const missingHtml = runCli(['check', '--html', path.join(tmp, 'nope.html')]);
  H.check('cli：--html 文件不存在退出码 1', missingHtml.code, 1);

  const noArgs = runCli(['check']);
  H.check('cli：check 无参数退出码 1', noArgs.code, 1);
  H.checkContains('cli：check 无参数打印用法', noArgs.out, '用法');

  // --help 要提到 check
  const help = runCli(['--help']);
  H.check('cli：--help 提到 check 子命令', help.code, 0);
  H.checkContains('cli：--help 说明 --strict 退出码', help.out, '2 有阻断项');

  // 端到端：spec → build → 落盘 → check --html → publishable
  const outHtml = path.join(tmp, 'built.html');
  const built = runCli(['build', good, '-o', outHtml]);
  H.check('e2e：build 退出码 0', built.code, 0);
  const e2e = JSON.parse(runCli(['check', '--html', outHtml, '--json']).out);
  H.check('e2e：spec → build → check 可发布', e2e.publishable, true);
  H.check('e2e：构建产物含 2 个块', e2e.stats.blockCount, 2);

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 结构层遮蔽问题：本地图片必须与结构问题同时报出 ──
// spec 存在结构问题时渲染会被跳过（结构错误优先，读者先修结构）。
// 若本地图片只在渲染后的 HTML 里查，这类问题会被结构问题遮蔽，
// 作者要修完结构再回来一轮才发现缺图。组件层必须独立报出来。
{
  const C = require(path.join(LIB, 'lib', 'check.js'));
  const r = C.check({
    title: '有结构问题也有本地图',
    blocks: [
      { type: 'drag-carousel', images: [{ src: './local/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] },
      { type: 'swipe-gallery', images: [{ src: 'https://mmbiz.qpic.cn/c.png' }] }  // 只有 1 张 → 结构阻断
    ]
  });
  const codes = r.blocking.map(function (b) { return b.code; });
  H.check('遮蔽：结构问题被报出', codes.indexOf('COMPONENT_IMAGES') !== -1, true);
  H.check('遮蔽：本地图片同时被报出（不被结构问题遮蔽）',
    codes.indexOf('IMG_LOCAL_SRC') !== -1, true);
  H.check('遮蔽：不可发布', r.publishable, false);

  // 反例：全是 https 图片时不应误报本地
  const ok = C.check({
    title: '正常文章',
    blocks: [{ type: 'drag-carousel', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] }]
  });
  H.check('遮蔽：https 图片不报本地路径',
    ok.blocking.map(function (b) { return b.code; }).indexOf('IMG_LOCAL_SRC'), -1);
  H.check('遮蔽：https 图片不报本地路径（确认无该 code）',
    ok.blocking.map(function (b) { return b.code; }).indexOf('IMG_LOCAL_SRC'), -1);

  // data: 与协议相对 URL 都应视为可用
  const dataUrl = C.check({
    title: '内嵌图',
    blocks: [{ type: 'drag-carousel', images: [{ src: 'data:image/png;base64,iVBOR' }, { src: '//cdn.example.com/a.png' }] }]
  });
  H.check('遮蔽：data: 与 // 不判本地',
    dataUrl.blocking.map(function (b) { return b.code; }).indexOf('IMG_LOCAL_SRC'), -1);

  // 本地图片的 issue 必须带可操作修复建议与定位
  const one = C.check({
    title: 'x',
    blocks: [{ type: 'drag-carousel', images: [{ src: './a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] }]
  });
  const localIssue = one.blocking.filter(function (b) { return b.code === 'IMG_LOCAL_SRC'; })[0];
  H.checkTrue('遮蔽：本地图片 issue 存在', !!localIssue);
  H.checkContains('遮蔽：本地图片 issue 有修复建议', localIssue && localIssue.fix, 'https');
  H.checkContains('遮蔽：本地图片 issue 有定位', localIssue && localIssue.where, '第 1 个组件');
}

// ── 图片空 src 按标签直接计数（不拿「标签数 - 去重列表长度」做减法）──
//
// 回归：classifyImages 按地址去重，还会把 background-image:url(...) 并进列表。
// 旧实现用「img 标签数 - 列表长度」算空 src，重复 URL 的图册会凭空多出
// 一条 where="图片 #N"、detail 含 "(空 src)" 的 IMG_LOCAL_SRC。
{
  // ① spec 层复现：drag-carousel 两张图同 URL → 渲染出两个 <img>，一个唯一地址
  const dupSpec = C.check({
    title: '重复图',
    blocks: [{
      type: 'drag-carousel',
      images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/a.png' }],
    }],
  });
  H.check('空图计数：重复 URL 的 drag-carousel 不报 IMG_LOCAL_SRC', has(dupSpec.blocking, 'IMG_LOCAL_SRC'), false);
  H.check('空图计数：重复 URL 的 drag-carousel 可发布', dupSpec.publishable, true);
  H.check('空图计数：重复 URL 去重后 stats.imageCount = 1', dupSpec.stats.imageCount, 1);
  H.check('空图计数：重复 URL 去重后 stats.mmbiz = 1', dupSpec.stats.mmbiz, 1);

  // ② 直接 HTML 复现：两个相同 <img src> 同样不产生幻影空图
  const dupHtml = C.checkArticle(payload({
    html: '<section data-block="1"><p style="margin:0"><span leaf="">重复图</span></p>'
      + '<span leaf=""><img src="https://mmbiz.qpic.cn/a.png" style="display:block;max-width:none !important"/></span>'
      + '<span leaf=""><img src="https://mmbiz.qpic.cn/a.png" style="display:block;max-width:none !important"/></span>'
      + '</section>\n' + MP,
  }));
  H.check('空图计数：两个相同 <img src> 不报 IMG_LOCAL_SRC', has(dupHtml.blocking, 'IMG_LOCAL_SRC'), false);
  H.check('空图计数：两个相同 <img src> 可发布', dupHtml.publishable, true);
  H.check('空图计数：两个相同 <img src> stats.imageCount = 1', dupHtml.stats.imageCount, 1);
  H.check('空图计数：两个相同 <img src> stats.mmbiz = 1', dupHtml.stats.mmbiz, 1);

  // ③ 真空 src 仍然阻断，where 定位不变
  const blankSrc = C.checkArticle(payload({
    html: '<section data-block="1"><p style="margin:0"><span leaf="">空图</span></p>'
      + '<span leaf=""><img src="" style="display:block;max-width:none !important"/></span>'
      + '</section>\n' + MP,
  }));
  const blankSrcIssues = blankSrc.blocking.filter(function (i) { return i.code === 'IMG_LOCAL_SRC'; });
  H.check('空图计数：src="" 恰好 1 条 IMG_LOCAL_SRC', blankSrcIssues.length, 1);
  H.check('空图计数：src="" 的 where 是 图片 #1', blankSrcIssues[0] && blankSrcIssues[0].where, '图片 #1');
  H.checkContains('空图计数：src="" 的 detail 标注 (空 src)', blankSrcIssues[0] && blankSrcIssues[0].detail, '(空 src)');
  H.check('空图计数：src="" 阻断发布', blankSrc.publishable, false);

  // ④ 完全缺 src 属性同样按空 src 计
  const noSrcAttr = C.checkArticle(payload({
    html: '<section data-block="1"><p style="margin:0"><span leaf="">缺图</span></p>'
      + '<span leaf=""><img style="display:block;max-width:none !important"/></span>'
      + '</section>\n' + MP,
  }));
  const noSrcIssues = noSrcAttr.blocking.filter(function (i) { return i.code === 'IMG_LOCAL_SRC'; });
  H.check('空图计数：缺 src 属性恰好 1 条 IMG_LOCAL_SRC', noSrcIssues.length, 1);
  H.check('空图计数：缺 src 属性的 where 是 图片 #1', noSrcIssues[0] && noSrcIssues[0].where, '图片 #1');
  H.check('空图计数：缺 src 属性阻断发布', noSrcAttr.publishable, false);

  // ⑤ 纯空白 src 只报一次（classifyImages 会把它当 needsUpload，需先剔除）
  const wsSrc = C.checkArticle(payload({
    html: '<section data-block="1"><p style="margin:0"><span leaf="">空白图</span></p>'
      + '<span leaf=""><img src="   " style="display:block;max-width:none !important"/></span>'
      + '</section>\n' + MP,
  }));
  const wsSrcIssues = wsSrc.blocking.filter(function (i) { return i.code === 'IMG_LOCAL_SRC'; });
  H.check('空图计数：纯空白 src 恰好 1 条 IMG_LOCAL_SRC', wsSrcIssues.length, 1);
  H.check('空图计数：纯空白 src 的 where 是 图片 #1', wsSrcIssues[0] && wsSrcIssues[0].where, '图片 #1');
  H.checkContains('空图计数：纯空白 src 的 detail 标注 (空 src)', wsSrcIssues[0] && wsSrcIssues[0].detail, '(空 src)');

  // ⑥ 重复 background-image:url(...) 不产生幻影空图（去重语义保留）
  const bgDup = C.checkArticle(payload({
    html: '<section data-block="1"><p style="margin:0"><span leaf="">图册</span></p>'
      + '<span leaf=""><img src="https://mmbiz.qpic.cn/a.png" style="display:block;max-width:none !important"/></span>'
      + '<div style="background-image:url(https://mmbiz.qpic.cn/b.png)"></div>'
      + '<div style="background-image:url(https://mmbiz.qpic.cn/b.png)"></div>'
      + '</section>\n' + MP,
  }));
  H.check('空图计数：重复 background-image 不报 IMG_LOCAL_SRC', has(bgDup.blocking, 'IMG_LOCAL_SRC'), false);
  H.check('空图计数：重复 background-image 去重后 imageCount = 2', bgDup.stats.imageCount, 2);

  // ⑦ 混合：两张相同有效图 + 一张真空图 → 空图追加在去重图片之后（图片 #2）
  const mixedBlank = C.checkArticle(payload({
    html: '<section data-block="1"><p style="margin:0"><span leaf="">混合</span></p>'
      + '<span leaf=""><img src="https://mmbiz.qpic.cn/a.png" style="display:block;max-width:none !important"/></span>'
      + '<span leaf=""><img src="https://mmbiz.qpic.cn/a.png" style="display:block;max-width:none !important"/></span>'
      + '<span leaf=""><img src="" style="display:block;max-width:none !important"/></span>'
      + '</section>\n' + MP,
  }));
  const mixedBlankIssues = mixedBlank.blocking.filter(function (i) { return i.code === 'IMG_LOCAL_SRC'; });
  H.check('空图计数：重复图 + 一张空 src 恰好 1 条 IMG_LOCAL_SRC', mixedBlankIssues.length, 1);
  H.check('空图计数：空 src 排在去重图片之后（图片 #2）', mixedBlankIssues[0] && mixedBlankIssues[0].where, '图片 #2');
  H.checkContains('空图计数：混合场景 detail 标注 (空 src)', mixedBlankIssues[0] && mixedBlankIssues[0].detail, '(空 src)');
  H.check('空图计数：混合场景阻断发布', mixedBlank.publishable, false);
}

H.summary();
