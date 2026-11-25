// 翻牌 / 点击显示答案（card-flip）—— 内容用 HTML，SVG 只当动画层。
//
// 微信约束依据（立项调研资料：微信公众号SVG交互实现技术.md）：
//   §五#2 点击显示答案/翻牌：答案上方盖一层不透明 <rect>，点击让 opacity 1→0
//   §五#3 点击弹窗海报：多张图按「底层最终内容、顶层最先显示」堆叠；
//         封面图设多个触发热区（透明 rect 承载 begin="click"），核心约束是
//         **热区不重叠、编号严格对应、图片尺寸一致**
//   §三/§六 画布 1:1（viewBox 宽 = width = 677，2026-10-30 改）；width="100%" 被忽略
//
// ── 动效：渐隐（2026-10-29 起）──
//
// 答案层铺在底下，正面层（不透明矩形 + 正面文字）盖在上面；点击后正面层
// 整体 opacity 1 → 0，答案自然透出来。旧实现是 scaleX 1 → 0 → -1 的翻面，
// 侧立帧整张卡消失、且微信里负 scaleX 会让 foreignObject 的文字镜像抖动，
// 用户反馈「想要更美观的，比如只是渐隐」，于是换成单条 opacity 动画。
//
// ── 结构：与 reveal 同一套模型 ──
//
// 内容（答案、封面文字）一律用 **HTML**，放在 <foreignObject> 里；
// SVG 只负责「不承载内容」的动画层（遮罩矩形 + 翻转变换）。
//
// 依据（都是这轮真机/像素级验证出来的）：
//   · SVG 原生 <text> 不可靠 —— 微信会把它**提取出来按正文流渲染**
//     （真机截图里文字的字号行距全是正文样式，内容也脱离了 SVG 定位）；
//   · SVG 图形上的 CSS background-image 不可靠 —— **连 Chrome 都不渲染**
//     （截图采样中心像素 = (0,0,0) 黑），真机表现是图整块消失；
//   · <foreignObject> 里的 HTML 是可靠的 —— 仓库既有实测（docs/DOM_ANALYSIS.md §5）
//     写着「写进正文区后 foreignObject 完整保留」。
//
// 翻面的实现：正面层的 <g> 做 scaleX 翻转（1 → 0 → -1）+ 淡出一点再回来。
// 翻转作用在 <g> 上（<animateTransform> 作用于自己的父元素），
// 里面的 HTML 只是被带着走。
//
// 事件归属：SMIL 的 begin="click" 只对**祖先链**生效，兄弟元素的动画不会被触发
// ——所以热区矩形与动画必须同处一个 <g>。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 规整成「每行一句」的数组。
// 兼容多种写法（按优先级）：
//   frontLines / backLines  已是数组，每行一句 —— 推荐的写法
//   frontText / backText    一段文字，按字数粗切
//   frontHtml / backHtml    老写法：剥标签后按字数粗切（保留以兼容已有 spec）
function resolveLines(card, side, charsPerLine) {
  const linesKey = side + 'Lines';
  if (Array.isArray(card[linesKey])) {
    return card[linesKey].map(function (l) { return String(l); });
  }
  const textKey = side + 'Text';
  if (typeof card[textKey] === 'string' && card[textKey]) {
    return P.wrapText(card[textKey], charsPerLine);
  }
  const htmlKey = side + 'Html';
  if (typeof card[htmlKey] === 'string' && card[htmlKey]) {
    return P.wrapText(card[htmlKey], charsPerLine);
  }
  return [];
}

// 一组行 → 一段 HTML 文字。
//
// 每行的文字必须包在 <span leaf=""> 里：微信正文是 ProseMirror，
// 只承认 leaf span 承载行内内容。不包的话文字会退回**默认正文样式**
// （字号、行距、颜色全丢），看起来就是「一段普通段落」——
// 真机截图里翻牌正反面文案就是这么糊成一片的。
function linesHtml(lines, opts) {
  return lines.map(function (line, i) {
    return P.leafLine({
      text: line,
      style: 'margin:0;font-size:' + opts.size + 'px;line-height:' +
        Math.round(opts.size * 1.7) + 'px;color:' + opts.color +
        (i === 0 ? '' : ';margin-top:' + T.space.sm + 'px'),
    });
  }).join('');
}

// 文字块的总高度（行高 × 行数 + 行间 T.space.sm margin），用于算垂直居中的 padding。
function textBlockHeight(lines, size) {
  const n = lines.length;
  return n * Math.round(size * 1.7) + (n - 1) * T.space.sm;
}

// 垂直居中的上 padding：盒高减去文字块高，一半。
// ★ 不用 display:flex 居中 ★（2026-10-31 真机反馈「翻牌卡片没有字」）：
// 真机上 foreignObject 里带 display:flex 的 section，内容整个不渲染
// （用户截图：卡片只剩纯色块）。能正常显示文字的组件（reveal / nested-reveal）
// 一律是 text-align:center + padding。垂直居中改用算出来的 padding 实现。
function vPad(lines, size, boxH) {
  return Math.max(0, Math.round((boxH - textBlockHeight(lines, size)) / 2));
}

function cardFlip(props) {
  props = props || {};
  const count = props.cards ? props.cards.length : 0;

  let cards = props.cards;
  if (!cards) {
    const hasFront = props.frontLines || props.frontText || props.frontHtml;
    const hasBack = props.backLines || props.backText || props.backHtml;
    if (!hasFront || !hasBack) {
      throw new Error('card-flip: 需要 cards:[{frontLines,backLines}] 或 frontLines + backLines');
    }
    cards = [{ frontLines: props.frontLines, backLines: props.backLines,
      frontText: props.frontText, backText: props.backText,
      frontHtml: props.frontHtml, backHtml: props.backHtml }];
  }
  if (!cards.length) throw new Error('card-flip: cards 不能为空');

  const width = props.width || P.WECHAT_BODY_WIDTH;
  // 渐隐时长。默认走 token 的 motion.dur.switch（各组件的切换时长统一 0.4）——
  // 旧值 0.6/6s 是照调研文档 §五#2 的翻牌示例来的，那是「答案慢慢显现」的
  // 慢节奏，用在渐隐上会让人以为卡了。
  const dur = P.fmtSec(props.dur === undefined ? T.motion.dur.switch : props.dur);

  // 所有牌等高，垂直堆叠；第 i 张占 [i*h, (i+1)*h)。
  const perCard = props.height || 400;
  const totalHeight = perCard * cards.length;

  const frontBg = props.frontBg === undefined ? T.color.night.bg : props.frontBg;
  const backBg = props.backBg === undefined ? T.color.paper.bg : props.backBg;
  const frontColor = props.frontColor === undefined ? T.color.night.ink : props.frontColor;
  const backColor = props.backColor === undefined ? T.color.paper.ink : props.backColor;
  const frontSize = props.frontSize === undefined ? T.type.title.size : props.frontSize;
  const backSize = props.backSize === undefined ? T.type.lead.size : props.backSize;
  const pad = props.pad === undefined ? T.space['2xl'] : props.pad;

  // 渐隐：正面层整体 opacity 1 → 0，露出底下的答案层。
  //
  // ★ 2026-10-29 用户要求「更美观一些，比如只是渐隐」——从翻面改成渐隐 ★
  //
  // 旧实现是 scaleX 1 → 0 → -1 的 3D 翻面，两个问题：
  //   · 侧立那一帧（scaleX=0）整张卡消失，观感是「闪一下没了」而不是翻过去；
  //   · 微信对 foreignObject 里的 HTML 做负 scaleX 时文字会镜像抖一下。
  // 渐隐只有一个动画：正面层（矩形 + 正面文字）一起淡出，答案层本来就在
  // 底下铺着，自然透出来 —— 中间帧两边的字交叠，正是交叉淡入的样子。
  //
  // 段数必须三者对齐（values / keyTimes / keySplines）：SMIL 要求
  // values.length === keyTimes.length，段数不符时浏览器会**整条动画静默失效**。
  // 前 30% 停在不透明，是留一点「按住」的确认感，免得手一抖就淡没了。
  const fadeTimes = '0;0.3;1';
  const fadeSplines = P.splines(T.motion.curve.inOut, 2);

  const layers = cards.map(function (card, i) {
    const frontLines = resolveLines(card, 'front', props.charsPerLine);
    const backLines = resolveLines(card, 'back', props.charsPerLine);
    if (!frontLines.length) throw new Error('card-flip: cards[' + i + '].frontLines 不能为空');
    if (!backLines.length) throw new Error('card-flip: cards[' + i + '].backLines 不能为空');

    const y = i * perCard;

    // ★ 同牌正反面的文字必须**同位**（同一个基线） ★
    //
    // 翻牌的设计是「正面盖住背面」——两面文字本来就该重叠在同一处。
    // 旧实现让两面各按自己的字号算基线（正面 28px / 背面 26px → 差 1px），
    // 于是「同牌两段文字错开 1px」被旧断言当成不变式钉住了——那是旧字号下
    // 的巧合，不是设计。真机侧的落位不变式是：**文字不能跨牌落位**。
    //
    // 现在两面共用一个基线：以**较大**的字号与**较高**的文字块做居中基准，
    // 两面写同一个 y。跨牌仍然错开（每张牌整体下移 perCard）。
    const refSize = Math.max(frontSize, backSize);
    const refBlockH = Math.max(
      frontLines.length * Math.round(frontSize * 1.7),
      backLines.length * Math.round(backSize * 1.7));
    const baseline = y + Math.round((perCard - refBlockH) / 2 + refSize * 0.8);

    // 底层：答案。底色 rect + 原生 SVG 文字（不用 foreignObject——
    // 真机上 viewBox svg 里 foreignObject 的 HTML 子元素会被丢弃，只剩背景色；
    // 2026-10-31 反馈「翻牌卡片没有字」后改，参考文章同款写法）。
    // ★ y: y 必须传 ★：第 i 张牌的盒子顶边在 y=i*perCard，不传的话
    // 每张牌的文字都居中在画布顶部、互相重叠（实测点第一张牌命中第二张的字）。
    const backLayer =
      '<rect x="0" y="' + y + '" width="' + width + '" height="' + perCard +
      '" style="fill:' + backBg + '"></rect>' +
      P.centeredTextLines({
        lines: backLines, size: backSize, fill: backColor,
        boxW: width, boxH: perCard, y: y, baseline: baseline, gap: T.space.sm,
      });

    // 顶层：正面层。<g> 承载渐隐动画。
    //
    // 事件归属：动画是 <g> 的子元素，点击落在 g 的后代上，沿祖先链命中
    // —— SMIL 的 begin="click" 只认祖先链，所以热区与动画必须同处一个 <g>。
    //
    // ★ 正面层只有一个 foreignObject，矩形底色合并进 section 的
    // background-color ★（2026-10-31 真机反馈「翻牌卡片没有字」）：
    // 旧结构是「<rect> 遮罩 + 独立 foreignObject 文字」，真机上 foreignObject
    // 的内容被同级的 SVG 图形盖住（或被丢弃），只剩一个纯色块、文字不见了。
    // 把底色并进 section 后，文字与底色在同一层，没有可盖它的图形。
    // 用户的截图证据：dark 卡片 = rect 渲染了、foreignObject 文字没渲染。
    const frontLayer =
      '<g>' +
      P.smilAnimate({
        attributeName: 'opacity',
        values: '1;1;0',
        keyTimes: fadeTimes,
        keySplines: fadeSplines,
        calcMode: 'spline',
        dur: dur,
        begin: P.beginOf(props),
        fill: 'freeze',
        restart: 'never',
      }) +
      // 正面文字 + 底色：一个 rect + 原生 SVG 文字，画在答案层之上
      // （后绘制 = 上层）。不用独立 foreignObject——真机上 viewBox svg 里
      // foreignObject 的 HTML 子元素会被丢弃（2026-10-31 反馈「没有字」）。
      '<rect x="0" y="' + y + '" width="' + width + '" height="' + perCard +
      '" style="fill:' + frontBg + '"></rect>' +
      P.centeredTextLines({
        lines: frontLines, size: frontSize, fill: frontColor,
        boxW: width, boxH: perCard, y: y, baseline: baseline, gap: T.space.sm,
      }) +
      '</g>';

    return backLayer + frontLayer;
  }).join('');

  const svg = P.svg({
    viewBox: '0 0 ' + width + ' ' + totalHeight,
    // width 用 677（微信正文容器宽）而不是 750：
    // 写 750 会让微信的「内容结构检测」判「存在溢出问题 / 居中布局不一致」。
    // viewBox 宽跟着也写 677（画布 1:1）——微信对 foreignObject 里的 HTML
    // 不走 viewBox 缩放，viewBox 写 750 会让内容比容器宽出 10.8%。
    //
    // height 直接写坐标系数值（画布 1:1，缩放比恒 1）。
    width: P.WECHAT_BODY_WIDTH,
    preserveAspectRatio: 'xMidYMin slice',
    children: layers,
  });

  return svg + P.mpStyleType();
}

module.exports = cardFlip;
