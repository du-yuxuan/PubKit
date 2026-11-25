// 点击展开 / 收起（reveal）—— 内容用 HTML，SVG 只当动画层。
//
// 微信约束依据（立项调研资料：微信公众号SVG交互实现技术.md）：
//   §五#1 点击展开/收起：用 animate 改 height，fill="freeze" 保持展开；
//         慢速展开用 calcMode="spline" + 贝塞尔缓动。
//         调研给的原生示例正是 height 从 533 涨到 6830。
//   §三  width/height 动画 + repeatCount="indefinite" 在 2022.3 后循环会失效
//         → 本组件一律用有限次数（默认 1 次）+ fill="freeze"，不踩该陷阱
//   §三/§六 画布 1:1（viewBox 宽 = width = 677，2026-10-30 改）；width="100%" 被忽略
//
// ── 结构：为什么是「foreignObject 装内容 + SVG 装遮罩」 ──
//
// 这个组件改过五轮，每次失败的原因都不同。最后一轮靠**像素级证据**才定下来：
//
//   ① 内容放 <foreignObject>，遮盖用 SVG <g>+<rect>。
//      → 真机：点不动、一打开全部显示。
//   ② 内容也改成纯 SVG <text>。
//      → 真机：文字变成一段普通正文（**微信把 SVG <text> 提取出来按正文流渲染**，
//         连字号行距都是正文样式），而且丢了富排版。
//   ③ HTML 内容 + SVG 遮盖 + margin-top 负边距重叠。
//      → 真机：文字正常，但**布局错乱**（负边距在微信里不生效）。
//   ④ 内容改回 HTML，全部改成「HTML 层 + SVG 图层」。
//      → 真机：图片全部不显示。原因是 SVG 图形上的 CSS background-image
//         **连 Chrome 都不渲染**（截图采样中心像素 = (0,0,0) 黑），
//         而 <img> 正常渲染。
//   ⑤（当前）**内容用 HTML 放在 <foreignObject> 里，SVG 只放遮罩矩形与动画**。
//
// 为什么 foreignObject 里的 HTML 是可靠的：
//   仓库既有实测（docs/DOM_ANALYSIS.md §5）明确写着 ——
//   「写进**正文区**后 foreignObject **完整保留**」。早期那次「foreignObject 被拆掉」
//   的观测，根因是内容被写进了**标题区**（第 0 个 .ProseMirror），那才是会被剥掉的。
//
// 关键点：**SVG 原生的 <text> 不可靠**（会被提取成正文文字），
// 所以内容一律用 HTML；SVG 只负责「不承载内容」的动画层。
//
// ── 展开的语义：容器变高，把下方内容推下去 ──
//
// 用户反馈过「展开应该是从上到下展开下面更多的内容，而不是平铺」。
// 那就不能用原地淡出——淡出是平铺的，展开必须是**高度增长**：
// 上方露出更多内容，下方被推走。
//
// 机制（实测有效）：
//   外层 section 只装一个 <svg>，svg 的 height 被 <animate> 从折叠高拉到展开高；
//   section 是普通块级容器，svg 变高 → section 跟着变高 → 下方内容被推下去。
//   svg 内部用 <foreignObject> 装内容（HTML），折叠态靠 **svg 视口裁切**
//   （视口只有折叠高，正文那部分压根不在视口里）。
//
//   ★ svg 不写 viewBox：用户单位 = CSS px，任何渲染模型下缩放比都是 1 ★
//   （2026-10-31 定，此前两轮 viewBox 缩放 bug 的历史见下面 foldedH 处的推导。）
//
// 事件归属（SMIL 硬规则）：
//   <animate> 作用于**自己的父元素**。写在 <svg> 内 → 动画 svg 自身；
//   写在 <g> 内 → 动画这个 g。begin="click" 只对**祖先链**生效，
//   兄弟元素的 animate 不会被触发 —— 所以遮罩矩形与动画必须同处一个 <g>。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 把 props 给的行数组规整成字符串数组。
// 兼容三种写法：coverLines（已是数组）、coverText（一段文字按字数粗切）、
// coverHtml（老写法：剥标签后按字数粗切——保留是为了不破坏已有 spec）。
function resolveLines(props, side) {
  const linesKey = side + 'Lines';
  if (Array.isArray(props[linesKey])) {
    return props[linesKey].map(function (l) { return String(l); });
  }
  const textKey = side + 'Text';
  if (typeof props[textKey] === 'string' && props[textKey]) {
    return P.wrapText(props[textKey], props.charsPerLine);
  }
  const htmlKey = side + 'Html';
  if (typeof props[htmlKey] === 'string' && props[htmlKey]) {
    return P.wrapText(props[htmlKey], props.charsPerLine);
  }
  return [];
}

// 一组行 → 遮罩层上的一段 HTML 文字。
//
// 每行的文字必须包在 <span leaf=""> 里：微信正文是 ProseMirror，
// 只承认 leaf span 承载行内内容。不包的话文字会退回**默认正文样式**
// （字号、行距、颜色全丢），看起来就是「一段普通段落」——
// 真机截图里 reveal 的封面文案与正文就是这么糊成一片的。
function coverHtml(lines, opts) {
  return lines.map(function (line, i) {
    return P.leafLine({
      text: line,
      style: 'margin:0;font-size:' + opts.size + 'px;line-height:' +
        Math.round(opts.size * 1.7) + 'px;color:' + opts.color +
        (i === 0 ? '' : ';margin-top:6px'),
    });
  }).join('');
}

// 一组行 → 内容区的一段 HTML 文字（同样要 leaf 包裹，理由同 coverHtml）。
//
// ★ bodyRaw：原样透穿的 HTML ★
//
// 为什么需要它：`bodyHtml` 是**老写法**——它会把标签剥掉、按字数粗切成
// 纯文字行（`P.wrapText`）。所以想往正文区里嵌**另一个组件**（展开套展开）
// 时，内层那个 <svg> 会在生成期就被剥成文字， silently 丢掉。
//
// `bodyRaw` 不走 wrapText，调用方给的 HTML 一个字符都不改地进正文区。
// 责任也相应转移：调用方要自己保证 leaf 包裹、写死像素、不用禁用属性
// （组件自己产出的 HTML 都满足这些）。
function bodyHtml(lines, opts) {
  return lines.map(function (line, i) {
    return P.leafLine({
      text: line,
      style: 'margin:0;font-size:' + opts.size + 'px;line-height:' +
        Math.round(opts.size * 1.7) + 'px;color:' + opts.color +
        (i === 0 ? '' : ';margin-top:' + T.space.sm + 'px'),
    });
  }).join('');
}

function reveal(props) {
  props = props || {};
  const coverLines = resolveLines(props, 'cover');
  const bodyLines = resolveLines(props, 'body');
  // bodyRaw：原样透穿的 HTML（展开套展开用）。给了它就不看 bodyLines。
  const bodyRaw = (typeof props.bodyRaw === 'string' && props.bodyRaw) ? props.bodyRaw : null;
  if (!coverLines.length) {
    throw new Error('reveal: 封面内容不能为空（封面层是点击热区）。' +
      '请给 coverLines（每行一句）或 coverText');
  }
  if (!bodyLines.length && !bodyRaw) {
    throw new Error('reveal: 正文内容不能为空（展开后要露出的内容）。' +
      '请给 bodyLines（每行一句）/ bodyText / bodyRaw');
  }

  const dur = P.fmtSec(props.dur === undefined ? T.motion.dur.expand : props.dur);
  const easing = props.easing !== false;

  const coverBg = props.coverBg === undefined ? T.color.night.bg : props.coverBg;
  const bodyBg = props.bodyBg === undefined ? T.color.paper.bg : props.bodyBg;
  const coverColor = props.coverColor === undefined ? T.color.night.ink : props.coverColor;
  const bodyColor = props.bodyColor === undefined ? T.color.paper.ink : props.bodyColor;
  // ★ 无 viewBox → 内容 1:1 渲染，这里的字号就是**最终视觉字号** ★
  // （2026-10-31 真机反馈「展开的卡片太大了」）
  //
  // 字号变迁史（同一个组件，四轮真机反馈）：
  //   ① 画布 750 + 缩放 0.9027：26px 显示成 23.5px，微信正文默认 15-16px，
  //      大一截——「打开之后的字有点太大了」→ 调到 20。
  //   ② 画布 677 + viewBox：20px 被缩放 0.638 → 12.8px，又偏小。
  //   ③ 去掉 viewBox（现制）：1:1 渲染，20px 就是 20px——比微信正文的
  //      15-16px 大一截，整张卡跟着大了一圈——「本身就那么大，有点过大了」。
  //   ④ 现行：按 1:1 直接定终值——正文 16（贴近原生正文），封面 24
  //      （比正文大、有层级，仍是明确的点击目标）。调默认值时按 1:1 算，
  //      不要再套任何缩放系数。
  //
  // 字号来自 design token：封面 = type.lead（交互项/触发行一档），
  // 正文 = type.para（段落正文一档，**冻结**：四轮真机反馈的调校史，
  // 恰好等于 token 的 para.size，映射后不变）。
  const coverSize = props.coverSize === undefined ? T.type.lead.size : props.coverSize;
  const bodySize = props.bodySize === undefined ? T.type.para.size : props.bodySize;
  const pad = props.pad === undefined ? T.space.xl : props.pad;

  // 行距倍数。封面段用组件既有的 1.7 倍（真机调校史 + nested-reveal 的
  // 高度契约钉死了这个值：1 行封面 24px → 41px 行高 + 上下各 20px 内边距
  // = 81px 折叠高）；正文段落用 token 的 type.para.leading。
  const coverLineHeight = Math.round(coverSize * 1.7);
  const bodyLineHeight = Math.round(bodySize * T.type.para.leading);

  // 折叠高度：只露出封面那一段。展开高度：封面 + 正文全部。
  const coverH = props.collapsedHeight || (coverLines.length * coverLineHeight + pad * 2);
  const bodyH = props.expandedHeight || (bodyLines.length * bodyLineHeight + pad * 2);
  const fullH = coverH + bodyH;

  // 贝塞尔缓动：慢速展开的观感关键（§五#1）。
  //
  // 段数必须三者对齐：values / keyTimes / keySplines 各 3 段。
  // SMIL 要求 values.length === keyTimes.length；段数不符时浏览器会
  // **整条动画静默失效**——不报错、不降级，就是不动。keySplines 少一条同样如此。
  //
  // 曲线取 design token 的 motion.curve.inOut；多段用 P.splines 复制
  // （段数 = values 段数 − 1），不再手写 'a;b' 串。
  const easingAttrs = easing ? {
    calcMode: 'spline',
    keySplines: P.splines(T.motion.curve.inOut, 2),
    keyTimes: '0;0.0025;1',
  } : {};

  // ★ 无 viewBox，height 直接用坐标系数值 ★（2026-10-31；2026-10-30 的叫「画布 1:1」）
  //
  // 旧版画布宽 750、svg width 677，自带 0.9027 缩放，所以 height 属性要写
  // 「显示高」（coverH×677/750）才能让视口恰好等于封面——否则视口比封面高出一截，
  // 把正文第一行露出来（真机反馈「展开之前有文本露出来」）。
  //
  // 现在连 viewBox 都没有了：用户单位 = CSS px，视口高度就是 height 属性值，
  // 直接写 coverH / fullH 即可。那个 0.9027 的补偿与整个缩放问题一起消失。
  const foldedH = coverH;
  const expandedH = fullH;

  // 回弹（bounce）：展开到位后再往前冲一截、落回终点。
  //
  // 平台对照：E2「点击-回弹-伸长」。做法是给 values 加一段过冲：
  //   values   = folded;folded;fullH×1.05;fullH     （4 段）
  //   keyTimes = 0;0.0025;0.82;1                    （4 段）
  //   keySplines 3 段（= 段数 - 1）
  const bounce = props.bounce === true;
  const peakH = bounce ? fullH * 1.05 : fullH;
  const growValues = bounce
    ? [foldedH, foldedH, Math.round(peakH), expandedH]
    : [foldedH, foldedH, expandedH];
  const growAttrs = bounce ? {
    calcMode: 'spline',
    // 4 段 values → 3 段 keySplines（P.splines 复制，段数不会写错）。
    keySplines: P.splines(T.motion.curve.inOut, 3),
    keyTimes: '0;0.0025;0.82;1',
  } : easingAttrs;

  // ① svg 自身的 height：折叠高 → 展开高。撑开外层 section → 下方被推下去。
  //    bounce 时多一段过冲（见 growAttrs / growValues）。
  const growAnim = P.smilAnimate(Object.assign({
    attributeName: 'height',
    values: growValues.join(';'),
    dur: dur,
    begin: P.beginOf(props),
    fill: 'freeze',
    restart: 'never',
  }, growAttrs));

  // ── 内容区：HTML，放在 <foreignObject> 里 ──
  //
  // 两层：外层只负责高度与底色（不设 padding），内层（正文）自己设 padding。
  // 这样封面块可以满宽铺开，不需要用负 margin 去「抵消」外层 padding。
  //
  // 为什么不用负 margin（2026-10-28 真机：微信报「溢出问题 / 居中不一致」）：
  // 微信会把 `margin` 简写拆成四个 longhand，**负的 margin-left 被抹去**
  // （白名单明列的禁令），于是封面块比容器宽出 2×20px → 溢出。
  // 我们自己的校验器此前只查显式的 `margin-left:`，漏了 `margin:` 简写。
  //
  // ★ 封面文字直接放在内容里，不再用遮罩盖 ★
  //
  // 原因（实测，真实 Chrome）：SMIL 的 `begin="click"` 只对**祖先链**生效 ——
  // `<animate>` 写在遮罩 rect 内部时，只有**点击 rect 或它的后代**才会触发。
  // 而封面文字是独立的 foreignObject（在 rect 之外），点它命中的是
  // `foreignObject → <g>` 这条链，**不是 rect 的后代** → 遮罩动画不触发。
  //
  // 去掉遮罩后：折叠态由 **svg 视口裁切**实现（视口只有折叠高，
  // 正文那部分压根不在视口里），展开态由 svg 变高实现 ——
  // 正文自上而下依次露出，天然就是「展开」而不是「平铺」。
  //
  // ★ 这个 svg **不写 viewBox**（2026-10-31 真机反馈「初始太小，展开后变大」）★
  //
  // 三轮缩放 bug 的完整历史（同一处，症状各不相同，根因都是 viewBox 缩放）：
  //   ① 2026-10-28「放大的动效」：viewBox 750×478 + width 677，缩放比随
  //      height 从 0.9027 涨到 1.0 → 展开瞬间内容放大 11%。
  //   ② 2026-10-30「展开时继续变大」：改成画布 1:1（viewBox 宽 = width = 677），
  //      指望缩放比恒为 1。Chrome 里确实如此（slice 取 max），但**微信不认
  //      slice**——按默认的 meet（取 min）算：折叠态缩放比 = 折叠高/viewBox高
  //      = 158/418 ≈ 0.38（内容缩到三分之一，「初始太小」），展开态才回到 1.0
  //      （「展开之后会变大」）。实测数值与真机反馈逐位吻合。
  //   ③ 2026-10-31（现行）：**去掉 viewBox**。没有 viewBox 就没有
  //      preserveAspectRatio、就没有任何缩放路径——用户单位直接等于 CSS px，
  //      meet / slice / 微信特有的「foreignObject HTML 按 CSS px 渲染」
  //      三种模型下结果完全一致，都是 1:1。视口 = width×height 属性，
  //      height 动画拉高视口 → 自上而下揭开。调研 §五#2 引用的博客园真实
  //      案例（svg 只写 width/height、无 viewBox）证明这个结构在微信里活得下来。
  //
  // 代价：内部坐标不能再按 750 画布写——本来就已经是 677 了，无额外代价。
  //
  // ★ 宽度方向：foreignObject 与内容 section 一律 100%/auto，不写死 677 ★
  // （2026-10-31 真机反馈「展开的文字被裁断」）：微信的正文框只有 ~432px
  // （设备相关），而 677px 的 HTML 内容**不会**被钳到框宽——原样渲染后被
  // 设备右缘裁掉（真机截图：「容器变高 · 下方内」后半段没了）。
  // svg 元素本身会被微信钳到框宽（max-width:100%，Chrome 实验证实：
  // svgBox=432×110，宽度钳掉、高度保持属性值），所以让 foreignObject 取
  // 100%（= svg 盒）、内容 section 宽度 auto（块级元素回填包含块），
  // 文字就跟着框宽重排——任何设备都不裁。高度方向照旧由 height 属性
  // （折叠高→展开高，CSS px）驱动，折叠/展开语义不变。
  const content =
    '<foreignObject x="0" y="0" width="100%" height="100%">' +
    '<section style="height:100%;overflow:hidden;' +
    'background-color:' + bodyBg + ';box-sizing:border-box;text-align:center">' +
    // 封面区：自带深色底 + 封面文字（高度 = 折叠高）
    '<section style="background-color:' + coverBg + ';height:' + coverH +
    'px;box-sizing:border-box;padding:' + pad + 'px 20px">' +
    coverHtml(coverLines, { size: coverSize, color: coverColor }) +
    '</section>' +
    // 正文区：自带 padding，与封面区左边对齐。
    // bodyRaw 时原样放行（内层组件自己管排版），否则用 bodyLines 生成文字段。
    '<section style="padding:0 20px">' +
    (bodyRaw !== null ? bodyRaw : bodyHtml(bodyLines, { size: bodySize, color: bodyColor })) +
    '</section>' +
    '</section>' +
    '</foreignObject>';

  // ── 唯一那个 svg：撑开 + 内容 ──
  //
  // ★ 不写 viewBox、不写 preserveAspectRatio ★（2026-10-31，见上面内容区的历史）
  //
  // 没有 viewBox → 用户单位 = CSS px → 没有任何缩放路径：
  //   · meet（微信实际行为）：缩放比 = min(宽比, 高比)，无 viewBox 时两项都是 1
  //   · slice（Chrome 行为）：max(1, 高比) = 1
  //   · 微信「foreignObject HTML 按 CSS px 渲染」：本来就是 1
  // 三种模型下都是 1:1，折叠态与展开态之间**零跳变**。
  //
  // 视口 = width 677 × height（属性值，初始为折叠高）。height 动画把视口
  // 从折叠高拉到展开高 → 外层 section 跟着变高 → 下方内容被推下去；
  // 视口长高的过程中，foreignObject 里的正文自上而下依次露出。
  //
  // bounce 的过冲峰值（peakH）只进动画 values，不进任何 viewBox——
  // 没有 viewBox 就不存在「viewBox 装不下峰值」的问题。
  const svg = P.svg({
    width: P.WECHAT_BODY_WIDTH,
    // height 就是折叠高（无 viewBox，视口高度即属性值）。
    height: foldedH,
    style: 'display:block',
    children: growAnim + content,
  });

  // 外层 section：overflow:hidden 裁掉超出折叠高的部分。
  //
  // svg 撑高 → section 变高 → 下方内容被推下去；
  // 画布 1:1 → 缩放比恒 1 → 展开时零跳变（没有「放大的动效」）。
  return '<section style="overflow:hidden;background-color:' + bodyBg + '">' +
    svg + '</section>' + P.mpStyleType();
}

module.exports = reveal;
