// validate.js 12 项检查的正反例回归。
// 每项至少 1 个正例（应通过）+ 1 个反例（应报错且报对 code）。
const H = require('./harness.js');
const v = require('../skill/mp-wechat-layout/lib/validate.js');

function errCodes(r) { return r.errors.map(e => e.code); }
function hasCode(r, code) { return errCodes(r).indexOf(code) !== -1; }

// ① 无 script/style/on*
{
  const good = '<section><p>正文</p><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('① 正例: 无 script 不下 BANNED_ELEMENT', errCodes(v.validate(good)).join(','), 'BANNED_ELEMENT');
  const bad = '<script>alert(1)</script><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('① 反例: script 报 BANNED_ELEMENT', hasCode(v.validate(bad), 'BANNED_ELEMENT'));
  const bad2 = '<div onclick="x()"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('① 反例: on* 报 BANNED_ON_ATTR', hasCode(v.validate(bad2), 'BANNED_ON_ATTR'));
}

// ② SVG 内无 id/class/defs/href/xlink:*
{
  const good = '<svg viewBox="0 0 750 100"><rect width="10" height="10"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('② 正例: 无禁用属性', errCodes(v.validate(good)).join(','), 'BANNED_ATTR_IN_SVG');
  const bad = '<svg viewBox="0 0 750 100"><rect id="x" width="10"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('② 反例: svg 内 id 报 BANNED_ATTR_IN_SVG', hasCode(v.validate(bad), 'BANNED_ATTR_IN_SVG'));
  const bad2 = '<svg viewBox="0 0 750 100"><image href="a.png"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('② 反例: svg 内 href 报 BANNED_ATTR_IN_SVG', hasCode(v.validate(bad2), 'BANNED_ATTR_IN_SVG'));
}

// ②b foreignObject 里的 HTML 不按 SVG 图形规则判（2026-11-01 修，controller 裁定）
//
// 插件的 sanitizeSVG 对 fo 里的 HTML **完全不 scrub**
// （plugin/content/content.js:869-884）：
//
//   const nodes = Array.from(svg.querySelectorAll('*')).filter(el => !el.closest('foreignObject'));
//   for (const el of nodes) { scrubBannedAttrs(el); … }
//
// 注释原文：「foreignObject carries ordinary HTML that WeChat renders as body
// content, not as SVG graphics. The outline fix and the attribute scrub below
// target SVG rendering artifacts, so HTML inside a foreignObject is left untouched.」
//
// 旧判据与插件**不对称**：它把 svg 块内任何元素的 href/id/class 都判
// BANNED_ATTR_IN_SVG —— 于是禁掉了 fo 内的 `<a href>`，而那正是外链在编辑器
// 注入链路**唯一可能存活的载体**（ghost-links / linkZone 全靠它；插件侧的
// scrub 本来就放它过去）。这是校验器与插件互相矛盾，校验器错。
//
// 三条钉例分别守住：不误报（①）、不放松（②③）、整条规则的 fo 例外（④）。
{
  const MP = '<mp-style-type data-value="10000"></mp-style-type>';

  // ① fo 内的 <a href> → **不报**。这是本次修正的直接回归：
  //    ghost-links / linkZone 的外链热区就是这个形态。
  const foAnchor = '<svg viewBox="0 0 677 500" width="677">' +
    '<foreignObject x="80" y="380" width="160" height="120">' +
    '<a href="https://weibo.com/DJIChina" target="_blank">' +
    '<section style="width:100%;height:100%"></section></a>' +
    '</foreignObject></svg>' + MP;
  H.checkNotContains('②b ①: fo 内 <a href> 不报 BANNED_ATTR_IN_SVG',
    errCodes(v.validate(foAnchor)).join(','), 'BANNED_ATTR_IN_SVG');

  // ② fo 之外（裸 svg 内）的 href → **仍报**（防修松：SVG <image href> 确实被禁）。
  const bareHref = '<svg viewBox="0 0 677 500" width="677">' +
    '<image href="https://mmbiz.qpic.cn/a.png" width="10" height="10"/></svg>' + MP;
  H.checkTrue('②b ②: 裸 svg 内 <image href> 仍报 BANNED_ATTR_IN_SVG',
    hasCode(v.validate(bareHref), 'BANNED_ATTR_IN_SVG'));

  // ③ 既有 id 用例不回归：裸 svg 内的 id 仍报。
  const bareId = '<svg viewBox="0 0 677 500" width="677">' +
    '<rect id="x" width="10" height="10"/></svg>' + MP;
  H.checkTrue('②b ③: 裸 svg 内 <rect id> 仍报 BANNED_ATTR_IN_SVG',
    hasCode(v.validate(bareId), 'BANNED_ATTR_IN_SVG'));

  // ④ fo 例外覆盖**整条** ③（不只 href）：插件对 fo 内 HTML 零 scrub，
  //    所以 fo 内的 id / class 同样不该按 SVG 图形规则判。
  const foIdClass = '<svg viewBox="0 0 677 500" width="677">' +
    '<foreignObject x="0" y="0" width="160" height="120">' +
    '<section id="s" class="c" style="width:100%;height:100%"></section>' +
    '</foreignObject></svg>' + MP;
  H.checkNotContains('②b ④: fo 内 id/class 不报 BANNED_ATTR_IN_SVG',
    errCodes(v.validate(foIdClass)).join(','), 'BANNED_ATTR_IN_SVG');

  // ⑤ fo 内嵌 svg：它的**子元素**归 fo 管（豁免），但它**自身**是 svg 根，
  //    插件对每个 svg 根无条件 scrubBannedAttrs（content.js:867 的
  //    `scrubBannedAttrs(svg)` 在 filter 之前、没有 fo 判断）→ 照剥。
  //    两条分别钉住。
  const foWrappedSvgChild = '<svg viewBox="0 0 677 500" width="677">' +
    '<foreignObject x="0" y="0" width="160" height="120">' +
    '<svg viewBox="0 0 100 100" width="100" height="100">' +
    '<rect id="deep" width="10" height="10"/></svg>' +
    '</foreignObject></svg>' + MP;
  H.checkNotContains('②b ⑤: fo 内 svg 的子元素不报 BANNED_ATTR_IN_SVG',
    errCodes(v.validate(foWrappedSvgChild)).join(','), 'BANNED_ATTR_IN_SVG');

  const foWrappedSvgRoot = '<svg viewBox="0 0 677 500" width="677">' +
    '<foreignObject x="0" y="0" width="160" height="120">' +
    '<svg id="inner" viewBox="0 0 100 100" width="100" height="100">' +
    '<rect width="10" height="10"/></svg>' +
    '</foreignObject></svg>' + MP;
  H.checkTrue('②b ⑤b: fo 内 svg 根自身的 id 仍报 BANNED_ATTR_IN_SVG',
    hasCode(v.validate(foWrappedSvgRoot), 'BANNED_ATTR_IN_SVG'));

  // ⑥ fo **闭合之后**的 svg 内元素 → 仍报（钉住 fo 的开/闭配平）。
  //    配平写反（闭合时深度 +1 而不是 -1）时，这条会红。
  const afterFo = '<svg viewBox="0 0 677 500" width="677">' +
    '<foreignObject x="0" y="0" width="160" height="120">' +
    '<a href="https://weibo.com/DJIChina"></a></foreignObject>' +
    '<rect id="after" width="10" height="10"/></svg>' + MP;
  H.checkTrue('②b ⑥: fo 闭合后 svg 内的 id 仍报 BANNED_ATTR_IN_SVG',
    hasCode(v.validate(afterFo), 'BANNED_ATTR_IN_SVG'));

  // ⑦ fo 元素**自身**带 id → 也豁免。插件的 `el.closest('foreignObject')`
  //    对 fo 元素自己返回它自己 → fo 自身不过 scrub。这条钉住「closest 含自身」。
  const foSelfId = '<svg viewBox="0 0 677 500" width="677">' +
    '<foreignObject id="f" x="0" y="0" width="160" height="120">' +
    '<section style="width:100%;height:100%"></section></foreignObject></svg>' + MP;
  H.checkNotContains('②b ⑦: fo 元素自身的 id 不报 BANNED_ATTR_IN_SVG',
    errCodes(v.validate(foSelfId)).join(','), 'BANNED_ATTR_IN_SVG');

  // ⑧ fo 开在 svg 之外、闭在 svg 之内 → svg 块内的元素仍算 fo 内。
  //    插件的 closest 一路走到 document root，所以 fo 的范围不限于 svg 块内。
  const foOutside = '<foreignObject x="0" y="0" width="160" height="120">' +
    '<svg viewBox="0 0 677 500" width="677">' +
    '<rect id="q" width="10" height="10"/></svg></foreignObject>' + MP;
  H.checkNotContains('②b ⑧: fo 开在 svg 外时 svg 内元素豁免',
    errCodes(v.validate(foOutside)).join(','), 'BANNED_ATTR_IN_SVG');

  // ⑨ 嵌套 svg 之后的**兄弟元素**仍要判。
  //    旧实现用非贪婪正则 `/<svg\b[\s\S]*?<\/svg>/` 圈块，遇到嵌套 svg 时
  //    它在外层 <svg> 与**内层** </svg> 之间就截断了——「内层 svg 之后、仍在
  //    外层 svg 里」的兄弟元素不在任何块里，压根没被检查（漏报）。
  //    插件真实现状：afterInner 的 id 会被剥。所以这条必须报。
  const nestedSibling = '<svg viewBox="0 0 677 500" width="677">' +
    '<svg viewBox="0 0 100 100" width="100" height="100">' +
    '<rect width="10" height="10"/></svg>' +
    '<rect id="afterInner" width="10" height="10"/></svg>' + MP;
  H.checkTrue('②b ⑨: 嵌套 svg 之后的兄弟元素仍报 BANNED_ATTR_IN_SVG',
    hasCode(v.validate(nestedSibling), 'BANNED_ATTR_IN_SVG'));

  // ⑨b 但**外层 svg 闭合之后**的元素不再算 svg 内 → 不报。
  //    与 ⑨ 构成一对：svg 深度的开/闭必须配平（嵌套 svg 的 </svg> 只减 1，
  //    外层的 </svg> 才把深度归零）。配平写错时这条会红。
  const afterOuterSvg = '<svg viewBox="0 0 677 500" width="677">' +
    '<svg viewBox="0 0 100 100" width="100" height="100">' +
    '<rect width="10" height="10"/></svg></svg>' +
    '<section><a id="outsideSvg"></a></section>' + MP;
  H.checkNotContains('②b ⑨b: 外层 svg 闭合后的元素不报 BANNED_ATTR_IN_SVG',
    errCodes(v.validate(afterOuterSvg)).join(','), 'BANNED_ATTR_IN_SVG');

  // ⑩ svg 根自身的 id → 报（插件对每个 svg 根无条件 scrub，fo 也不例外）。
  const svgRootId = '<svg id="root" viewBox="0 0 677 500" width="677">' +
    '<rect width="10" height="10"/></svg>' + MP;
  H.checkTrue('②b ⑩: svg 根自身的 id 报 BANNED_ATTR_IN_SVG',
    hasCode(v.validate(svgRootId), 'BANNED_ATTR_IN_SVG'));
}

// ③ background:url() 无引号
{
  const good = '<section style="background:url(https://x.com/a.png);display:block"><mp-style-type data-value="10000"></mp-style-type></section>';
  H.checkNotContains('③ 正例: url 无引号通过', errCodes(v.validate(good)).join(','), 'URL_QUOTED');
  const bad = '<section style="background:url(\'https://x.com/a.png\')"><mp-style-type data-value="10000"></mp-style-type></section>';
  H.checkTrue('③ 反例: url 带引号报 URL_QUOTED', hasCode(v.validate(bad), 'URL_QUOTED'));
}

// ④ 无 width=100% / max-width / 负 margin-left；position 需 flex
{
  const good = '<div style="position:absolute;display:flex"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('④ 正例: position+flex 通过', errCodes(v.validate(good)).join(','), 'POSITION_NO_FLEX');
  const bad = '<div style="max-width:100px"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('④ 反例: max-width 报 MAX_WIDTH', hasCode(v.validate(bad), 'MAX_WIDTH'));
  const bad2 = '<div style="margin-left:-100px"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('④ 反例: 负 margin-left 报 NEG_MARGIN_LEFT', hasCode(v.validate(bad2), 'NEG_MARGIN_LEFT'));
  const bad3 = '<div style="position:absolute"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('④ 反例: position 无 flex 报 POSITION_NO_FLEX', hasCode(v.validate(bad3), 'POSITION_NO_FLEX'));
  // svg 自身的 width 属性禁百分比（微信忽略它、按 viewBox 尺寸渲染）；
  // HTML 子元素（section/img/foreignObject）的百分比是响应式链的正确写法，不报。
  const bad4 = '<svg viewBox="0 0 750 100" width="100%"><rect width="10" height="10"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('④ 反例: svg width=100% 报 PERCENT_WIDTH', hasCode(v.validate(bad4), 'PERCENT_WIDTH'));
  const ok4 = '<svg viewBox="0 0 677 100" width="677" height="100"><foreignObject x="0" y="0" width="100%" height="100%"><section style="width:100%"><p><span leaf="">x</span></p></section></foreignObject></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('④ 正例: foreignObject/section 的百分比通过（响应式链）',
    errCodes(v.validate(ok4)).join(','), 'PERCENT_WIDTH');
}

// ⑤ 无 width/height + repeatCount=indefinite
{
  const good = '<svg viewBox="0 0 750 100"><animate attributeName="opacity" values="1;0" repeatCount="indefinite"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑤ 正例: opacity+indefinite 通过', errCodes(v.validate(good)).join(','), 'WH_INDEFINITE');
  const bad = '<svg viewBox="0 0 750 100"><animate attributeName="width" values="10;20" repeatCount="indefinite"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑤ 反例: width+indefinite 报 WH_INDEFINITE', hasCode(v.validate(bad), 'WH_INDEFINITE'));
}

// ⑥ 顶层 svg viewBox 宽必须等于 width 属性（画布 1:1）
//
// 2026-10-30 改：旧规则要求恒 750，配套「width 677 + height = viewBox高×677/750」
// 锁定 0.9027 缩放比。但**微信对 foreignObject 里的 HTML 不走 viewBox 缩放**，
// 750px 内容落进 677px 容器宽出 10.8%——真机两次反馈「展开时继续变大」。
// 现在画布 = width = 677，规则改为「viewBox 宽必须等于 width」。
{
  const good = '<svg viewBox="0 0 677 1000" width="677"></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑥ 正例: viewBox 宽 = width 通过', errCodes(v.validate(good)).join(','), 'VIEWBOX_WIDTH');
  const bad = '<svg viewBox="0 0 750 1000" width="677"></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑥ 反例: viewBox 宽 ≠ width 报 VIEWBOX_WIDTH', hasCode(v.validate(bad), 'VIEWBOX_WIDTH'));
}

// ⑦ 图片 src 分类统计
{
  const html = '<img src="https://mmbiz.qpic.cn/x.png"/><img src="data:image/png;base64,AAA"/><img src="https://my.cdn/y.jpg"/><mp-style-type data-value="10000"></mp-style-type>';
  const r = v.validate(html);
  H.check('⑦ mmbiz 计数', r.stats.images.mmbiz, 1);
  H.check('⑦ dataURL 计数', r.stats.images.dataURL, 1);
  H.check('⑦ 需上传计数', r.stats.images.needsUpload, 1);
  H.check('⑦ 总数', r.stats.images.total, 3);
}

// ⑧ 文末有 mp-style-type
{
  const good = '<p>正文</p><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑧ 正例: 有 mp-style-type 通过', errCodes(v.validate(good)).join(','), 'NO_MP_STYLE_TYPE');
  const bad = '<p>正文</p>';
  H.checkTrue('⑧ 反例: 缺失报 NO_MP_STYLE_TYPE', hasCode(v.validate(bad), 'NO_MP_STYLE_TYPE'));
}

// ⑨ <text> 内文字都有 <tspan leaf="">
{
  const good = '<svg viewBox="0 0 750 100"><text x="10" y="10"><tspan leaf="">hi</tspan></text></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑨ 正例: tspan leaf 通过', errCodes(v.validate(good)).join(','), 'TEXT_NO_TSPAN_LEAF');
  const bad = '<svg viewBox="0 0 750 100"><text x="10" y="10">裸文本</text></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑨ 反例: 裸文本报 TEXT_NO_TSPAN_LEAF', hasCode(v.validate(bad), 'TEXT_NO_TSPAN_LEAF'));
}

// ⑬ HTML 侧行内内容包在 <span leaf=""> 里
//
// 微信正文是 ProseMirror，只承认 leaf span 承载行内内容。
// 不包的话文字退回默认正文样式、图片被踢出容器竖排。
{
  const good = '<section><p style="margin:0"><span leaf="">你好</span></p>' +
    '<span leaf=""><img src="https://mmbiz.qpic.cn/a.png"/></span></section>' +
    '<mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑬ 正例: span leaf 通过', errCodes(v.validate(good)).join(','), 'NO_LEAF_SPAN');

  const bad = '<section><p style="margin:0">你好</p><img src="https://mmbiz.qpic.cn/a.png"/></section>' +
    '<mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑬ 反例: 无 leaf 包裹报 NO_LEAF_SPAN', hasCode(v.validate(bad), 'NO_LEAF_SPAN'));

  // 纯图无文的产物不强制要求 leaf（没有文字可包）。
  const noText = '<section><span leaf=""><img src="https://mmbiz.qpic.cn/a.png"/></span></section>' +
    '<mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑬ 边界: 纯图不报 NO_LEAF_SPAN', errCodes(v.validate(noText)).join(','), 'NO_LEAF_SPAN');
}

// ⑬b 属性值里的中文不算「中文正文」——NO_LEAF_SPAN 不得误报（2026-11-01 修）
//
// 误报机制：⑬ 的判据原来是「抠掉 <text>…</text> 段后直接测 CJK」，
// **不剥属性值**。于是 `aria-label="插图"`（image-card / svgBgCard 的无障碍
// 标签，a4 参考文章 76/76 全带）里的中文被当成正文，纯图产物被报
// NO_LEAF_SPAN。实验坐实四态：中文 aria 无 span → 误报；英文 aria 无 span
// → 不报；无 aria 无 span → 不报；中文 aria 有 span → 不报。
// 修法：抠完 <text> 段再剥掉全部标签（连属性）才测 CJK。
// 三条钉例分别守住：不误报（①）、不放松（②）、既有放行不变（③）。
{
  // ① 仅属性含中文、无 span leaf → 不报（image-card 两个 carrier 的形态：
  //    裸 svg + role/aria-label，无 leaf 壳）。这条是本次修正的直接回归。
  const attrOnly = '<svg viewBox="0 0 677 786" width="677" role="img" aria-label="插图">' +
    '<foreignObject x="0" y="0" width="677" height="786">' +
    '<section style="width:677px;height:786px;background-image:url(https://mmbiz.qpic.cn/a/640)">' +
    '</section></foreignObject></svg>' +
    '<mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑬b ①: 属性含中文无 span 不误报',
    errCodes(v.validate(attrOnly)).join(','), 'NO_LEAF_SPAN');

  // ② HTML 正文有中文、无 span leaf → 仍报（防修松：剥标签不能把真正文也剥没）。
  const htmlText = '<section><p style="margin:0">这是正文</p></section>' +
    '<mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑬b ②: HTML 正文中文无 span 仍报', hasCode(v.validate(htmlText), 'NO_LEAF_SPAN'));

  // ③ 既有放行用例不变：中文全在 SVG <text> 里（带 tspan leaf）→ 不报。
  //    与上面 ⑬ 小节的「纯图不报」共同构成回归网：<text> 段照旧整段抠掉。
  const svgTextOnly = '<svg viewBox="0 0 677 300" width="677">' +
    '<text x="338" y="150" text-anchor="middle">' +
    '<tspan leaf="">图解文字</tspan></text></svg>' +
    '<mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑬b ③: SVG <text> 中文仍放行',
    errCodes(v.validate(svgTextOnly)).join(','), 'NO_LEAF_SPAN');
}

// ⑭ margin 简写里的负 margin-left 也要查（2026-10-28 真机：微信报「溢出问题」）
//
// 微信把 `margin` 简写拆成四个 longhand，负的 margin-left 同样被抹去。
// 之前只查显式的 `margin-left:`，漏了简写 —— 于是 reveal 的封面块
// （用负 margin 抵消父级 padding）在微信里比容器宽出 2×20px。
{
  const MP = '<mp-style-type data-value="10000"></mp-style-type>';
  const shorthand = '<section style="margin:-28px -20px 10px -20px">x</section>' + MP;
  H.checkTrue('⑭ 反例: margin 简写负值报 NEG_MARGIN_LEFT',
    hasCode(v.validate(shorthand), 'NEG_MARGIN_LEFT'));
  const threeVal = '<section style="margin:-10px 20px -10px">x</section>' + MP;
  H.checkTrue('⑭ 反例: margin 三值简写负值也报 NEG_MARGIN_LEFT',
    hasCode(v.validate(threeVal), 'NEG_MARGIN_LEFT'));
  const okMargin = '<section style="margin:0 20px">x</section>' + MP;
  H.checkNotContains('⑭ 正例: 正常 margin 通过',
    errCodes(v.validate(okMargin)).join(','), 'NEG_MARGIN_LEFT');
}

// ⑮ SVG 元素的 width 必须是 677（微信正文容器宽），不是 750
//
// 微信「内容结构检测」是编辑器侧的**静态分析**，它看的是 width 属性值：
// 写 750 会被判「存在溢出问题 / 居中布局不一致」——尽管 viewBox 是矢量
// 坐标系、本不该用 CSS px 去填。
//
// viewBox 保持 750 不变（那是矢量坐标系），只有 width 属性写 677。
{
  const MP = '<mp-style-type data-value="10000"></mp-style-type>';
  const good = '<svg viewBox="0 0 750 300" width="677" height="300" ' +
    'preserveAspectRatio="xMidYMin slice"><rect x="0" y="0" width="750" height="300"/></svg>' + MP;
  H.checkNotContains('⑮ 正例: width=677 通过',
    errCodes(v.validate(good)).join(','), 'SVG_WIDTH_NOT_BODY');
  const bad = '<svg viewBox="0 0 750 300" width="750" height="300">' +
    '<rect x="0" y="0" width="750" height="300"/></svg>' + MP;
  H.checkTrue('⑮ 反例: width=750 报 SVG_WIDTH_NOT_BODY',
    hasCode(v.validate(bad), 'SVG_WIDTH_NOT_BODY'));
}

// ⑮b slice 的 SVG，height 不能超过 viewBox 高
//
// 2026-10-29 真机截图：图片比正文文字列宽出 10%，顶到屏幕两侧。
// 用户原话「图片在手机端都太大了，应该是以图片左右为最大才对啊」。
//
// 根因（旧版画布 750 + width 677）：height 直接写了 viewBox 高 →
// slice 缩放比 = max(677/750, 1.0) = 1.0 → 750 坐标系的内容 1:1 渲染，
// 比 677 的正文容器宽出 73px。
// 修法（2026-10-30）：画布改成 677（viewBox 宽 = width），缩放比恒 1，
// height 直接写坐标系数值。
{
  const MP = '<mp-style-type data-value="10000"></mp-style-type>';
  // 正例：画布 1:1，height = viewBox 高（都 677 宽）
  const good = '<svg viewBox="0 0 677 300" width="677" height="300" ' +
    'preserveAspectRatio="xMidYMin slice"><rect x="0" y="0" width="677" height="300"/></svg>' + MP;
  H.checkNotContains('⑮b 正例: height=viewBox 高通过（画布 1:1）',
    errCodes(v.validate(good)).join(','), 'SVG_HEIGHT_TOO_TALL');
  // 反例：height 超过 viewBox 高 → 装不下，内容被裁
  const bad = '<svg viewBox="0 0 677 300" width="677" height="400" ' +
    'preserveAspectRatio="xMidYMin slice"><rect x="0" y="0" width="677" height="300"/></svg>' + MP;
  H.checkTrue('⑮b 反例: height>viewBox高 报 SVG_HEIGHT_TOO_TALL',
    hasCode(v.validate(bad), 'SVG_HEIGHT_TOO_TALL'));
  // meet（默认）不受此限：取小，height 大一点只是留白
  const meet = '<svg viewBox="0 0 750 300" width="677" height="300">' +
    '<rect x="0" y="0" width="750" height="300"/></svg>' + MP;
  H.checkNotContains('⑮b meet 不受此限',
    errCodes(v.validate(meet)).join(','), 'SVG_HEIGHT_TOO_TALL');
}

//
// 曾经这里有一条 SVG_NEEDS_JSAPI_CHANNEL 警告（warning 级），提醒作者
// 「产物含 SVG 交互，必须走 JSAPI 通道注入」。
//
// 2026-10-28 移除：那条检查把「插件的注入路径是否正确」这个**运行时状态**
// 报成了「产物有问题」——但产物完全没问题，JSAPI 通道也已修好
// （service worker 用 chrome.scripting.executeScript({world:'MAIN'})）。
// 它挂在面板上，作者无法自行处理，只是噪音（真机反馈：「这个是这样的」）。
//
// 通道检查已移到插件运行时：content.js 的 injectHTML() 在回退到 execCommand
// 时会主动拦下含 SVG 交互的产物并报错，不让它静默产出被展平的内容。
{
  const MP = '<mp-style-type data-value="10000"></mp-style-type>';
  const withSvg = '<svg viewBox="0 0 750 300" width="677" height="300">' +
    '<foreignObject x="0" y="0" width="750" height="300"><p>x</p></foreignObject></svg>' + MP;
  const r = v.validate(withSvg);
  H.checkNotContains('⑯ 含 SVG 交互不报通道警告',
    errCodes(r).join(','), 'SVG_NEEDS_JSAPI_CHANNEL');
  H.check('⑯ 含 SVG 交互不产生任何警告',
    (r.warnings || []).length, 0);
}

// ⑰ 内联 style 总字节 ≤ 50000
{
  const small = '<div style="color:red"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑩ 正例: 小 style 通过', errCodes(v.validate(small)).join(','), 'STYLE_BUDGET');
  const big = '<div style="' + 'x'.repeat(50001) + '"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑩ 反例: 超预算报 STYLE_BUDGET', hasCode(v.validate(big), 'STYLE_BUDGET'));
}

// ⑰b 所有 <img> 必须带 max-width:none !important
//
// 2026-10-31 真机反馈「图片没有占满阅读框」：微信的图片组件按变换后的容器
// 宽度解析 max-width:100%，foreignObject 里的图被缩两次，真机只剩 64% 宽。
{
  const MP = '<mp-style-type data-value="10000"></mp-style-type>';
  const good = '<svg viewBox="0 0 677 300" width="677" height="300">' +
    '<foreignObject x="0" y="0" width="677" height="300">' +
    '<span leaf=""><img src="a.png" style="display:block;max-width:none !important;width:677px;height:300px"/></span>' +
    '</foreignObject></svg>' + MP;
  H.checkNotContains('⑰b 正例: img 带 max-width:none 通过',
    errCodes(v.validate(good)).join(','), 'IMG_MAX_WIDTH');
  const bad = '<svg viewBox="0 0 677 300" width="677" height="300">' +
    '<foreignObject x="0" y="0" width="677" height="300">' +
    '<span leaf=""><img src="a.png" style="display:block;width:677px;height:300px"/></span>' +
    '</foreignObject></svg>' + MP;
  H.checkTrue('⑰b 反例: img 缺 max-width:none 报 IMG_MAX_WIDTH',
    hasCode(v.validate(bad), 'IMG_MAX_WIDTH'));
}

// ⑪ 不依赖 @media 断点
{
  const good = '<div style="color:red"></div><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑪ 正例: 无 @media 通过', errCodes(v.validate(good)).join(','), 'MEDIA_QUERY');
  const bad = '<style>@media (max-width:600px){}</style><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑪ 反例: @media 报 MEDIA_QUERY', hasCode(v.validate(bad), 'MEDIA_QUERY'));
}

// ⑫ SMIL attributeName 在白名单内
{
  const good = '<svg viewBox="0 0 750 100"><animate attributeName="opacity" values="1;0"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkNotContains('⑫ 正例: opacity 在白名单通过', errCodes(v.validate(good)).join(','), 'SMIL_ATTR_NOT_ALLOWED');
  const bad = '<svg viewBox="0 0 750 100"><animate attributeName="filter" values="a;b"/></svg><mp-style-type data-value="10000"></mp-style-type>';
  H.checkTrue('⑫ 反例: filter 不在白名单报 SMIL_ATTR_NOT_ALLOWED', hasCode(v.validate(bad), 'SMIL_ATTR_NOT_ALLOWED'));
}

H.summary();
