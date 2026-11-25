// 点击切换任意内容（tap-switch）—— 点哪个热区，切到哪一帧。
//
// 平台对照：E2「点击-切换任意内容」、135「点击换图 / 滑动切换」。
// 与 `tap-slider` 的关系：tap-slider 是**图片专用**的简写，本组件是通用版
// （每一项可以是图片、多行文字、或调用方写好的 HTML）。tap-slider 现在直接
// 委托到本组件，两条路同一套实现。
//
// ── 机制：帧层叠放 + 每层一条 opacity 触发动画 ──
//
// N 帧 = N 个**并列**的帧层 <g>，每层四样东西：
//
//   <g>                              ← 帧层（i > 0 时带 base opacity="0"）
//     <animate attributeName="opacity" begin="click" …/>  ← 切帧目标
//     <g style="pointer-events:none"> …帧内容… </g>       ← 整帧不可点
//     <rect … opacity="0"/>           ← 本层的热区
//     <circle … opacity:1 pointer-events:none/>           ← 本帧的指示圆点
//   </g>
//
// ★ 为什么不再用「横移条带 + translate 切帧」★
//
// 旧结构是「所有帧横排 + 外层 <g> 走一条 animateTransform，每个热区一条
// 兄弟动画各切各的目标」。2026-11-05 的 Chrome 实测：**点任何热区都跳末帧**
// ——多条 sibling 动画 + 横移条带这套组合在微信/Chrome 的 SVG 引擎里
// 分不清「哪条动画该响应这次点击」，于是全都跳到最后一个目标。
//
// 改成「每层一条 opacity 动画」之后，点击归属回到 SMIL 的硬规则：
// `<animate>` 只被「**它父元素的子树内**的点击」触发。于是：
//   · 点第 i 层的热区 → 事件沿祖先链冒泡到第 i 层 → **只**命中第 i 层那条动画；
//   · 其它帧层是**兄弟**不是祖先，收不到这次点击 → 不会一起触发。
//
// 首层（第 0 帧）的触发是 no-op（values="1"，它本来就可见）；
// 其余每层是 "0;1"（透明 → 淡入），点谁谁亮。
//
// ★ 帧内容为什么要包 pointer-events:none ★
//
// 帧内容是满幅的 rect / 背景图，不关掉 pointer-events 就会把热区整个盖住
// （点击永远命中内容、永远到不了热区）。内容组关掉之后，点击穿透到同层
// 的热区上。
//
// ★ 指示圆点为什么住在帧层里（2026-11-14 修复）★
//
// 旧实现把圆点画在帧层之外的独立 <g> 里，圆点自身写 opacity: i===0?1:0，
// 没有任何动画——于是切帧正常、圆点却恒亮第一个（审计 F1/F2）。
//
// 纯 SMIL 做不到「点第 i 个热区 → 点亮第 i 个兄弟圆点」：begin="click" 只
// 沿**祖先链**触发，兄弟圆点收不到这次点击；给圆点各写一条 begin="click"
// 又会多出多条动画搅乱点击归属（2026-11-05 实测的「点谁都跳末帧」同源）。
//
// 正确做法是把第 i 个圆点放进第 i 个帧层、自己恒 opacity:1，让圆点的可见性
// 完全由**该层已有的 opacity 触发动画**控制：
//   · 初始只有第 0 层可见 → 视觉上只有第 0 个圆点；
//   · 点第 i 个热区 → 第 i 层 0→1 淡入 → 第 i 个圆点随层一起出现；
//   · 帧层是满幅、按文档序叠放的：后出现的帧层（opacity 1）连同它的内容与
//     圆点一起画在更早的帧层之上。只要帧内容不透明，旧层的圆点就被盖住，
//     视觉上只剩「最上面那个可见层」的圆点 = 当前帧的圆点。
//
// 圆点画在热区**之后**（层内最后），这样它在热区之上可见；圆点自己
// pointer-events:none，点在圆点上时事件穿透到同层热区 rect，照样切帧。
//
// ⚠ 残余限制：如果某帧内容本身是透明的（例如调用方给 src 帧传
// bg:'transparent'，或 html 帧自己不带底色），下层圆点可能从透明区域透出，
// 视觉上出现两个点。图片帧 / 文字帧默认都有不透明底色（src 的 section 有
// background-color、lines 有整幅 rect），demo 与文档按不透明内容使用。
//
// ★ 切帧动画必须用 `values`，不能用 `to` ★（2026-10-29 真机实测）
// 微信的 SVG 引擎对 animateTransform 的 `to=` 支持不完整（点了完全不动）。
// 本组件全用 values。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 一项内容 → 一帧的 HTML（放在 foreignObject 里）。
//
// 一帧的**完整内容**（调用方直接放进 <g>，不再套 foreignObject）。
//
// 三种写法（按优先级）：
//   html   调用方写好的 HTML —— ⚠ viewBox svg 里子元素会被真机丢弃，不推荐
//   src    一张图 —— foreignObject + section 背景图（不走图片组件，真机正常）
//   lines  纯文字 —— 底色 rect + 原生 SVG <text>（2026-10-31：foreignObject
//          里 HTML 子元素在真机上被丢弃，参考文章同款做法）
function itemHtml(item, w, h) {
  if (item.html !== undefined && item.html !== null && item.html !== '') {
    return '<foreignObject x="0" y="0" width="' + w + '" height="' + h + '">' +
      item.html + '</foreignObject>';
  }
  if (item.src) {
    // 图片帧用背景图，不用 <img>：微信图片组件会按变换后的容器宽度重算
    // <img> 大小（无视 max-width:none !important），foreignObject 里的图被
    // 缩两次、真机只剩 64% 宽（2026-10-31 真机反馈）。背景图不走图片组件，
    // section 跟着视口变换一次缩到位，正好铺满正文框。
    // max-width:none !important 防微信的默认 max-width:100% 把 section 钳小。
    return '<foreignObject x="0" y="0" width="' + w + '" height="' + h + '">' +
      '<section style="width:' + w + 'px;height:' + h + 'px;overflow:hidden;' +
      'max-width:none !important;background-image:url(' + item.src + ');' +
      'background-size:cover;background-position:center;background-repeat:no-repeat;' +
      'background-color:' + (item.bg || T.color.placeholder) + '"></section>' +
      '</foreignObject>';
  }
  const lines = item.lines || [];
  const size = item.size === undefined ? T.type.lead.size : item.size;
  const color = item.color === undefined ? T.color.paper.ink : item.color;
  const bg = item.bg === undefined ? T.color.paper.bg : item.bg;
  if (!lines.length) {
    throw new Error('tap-switch: 每项需要 lines / src / html 之一');
  }
  return '<rect x="0" y="0" width="' + w + '" height="' + h +
    '" style="fill:' + bg + '"></rect>' +
    P.centeredTextLines({
      lines: lines, size: size, fill: color,
      boxW: w, boxH: h, gap: 8,
    });
}

function tapSwitch(props) {
  props = props || {};
  // images 是 tap-slider 的旧参数名，保留兼容
  const items = props.items || props.images || [];
  if (items.length < 2) {
    throw new Error('tap-switch: 至少需要 2 项内容（当前 ' + items.length + ' 项）');
  }
  const height = props.height || 600;
  const transition = props.transition === undefined ? T.motion.dur.switch : props.transition;
  const dotColor = props.dotColor === undefined ? T.color.media : props.dotColor;
  const count = items.length;

  // 热区：用 splitZones 把 677 均分成 count 个整数区间，首尾相接、总和恰为 677。
  // 直接 round(i*677/count) 会因四舍五入让相邻段边界撞车（677/4=169.25），
  // 重叠的热区会互相吞掉点击——调研 §八#5 明令禁止。
  const zones = P.splitZones(count, P.WECHAT_BODY_WIDTH);

  // 帧层：每项一个 <g>（并列，不嵌套——嵌套会让一次点击冒泡到所有祖先层，
  // 一次点开好几帧）。层内四样东西见文件头的结构说明。
  //
  // 第 0 层是初始可见的那帧：base opacity 不写（默认 1），它的触发动画是
  // no-op（values="1"）——点它等于「回到第 0 帧」，但它本来就是 no-op。
  //
  // 指示圆点放进各自帧层（理由见文件头「指示圆点为什么住在帧层里」）：
  // 圆点自身恒 opacity:1，可见性由所在层的 opacity 动画控制；不写任何
  // begin="click"，避免多一条动画搅乱点击归属。
  const layers = items.map(function (im, i) {
    const isFirst = i === 0;
    const triggerAnim = P.smilAnimate({
      attributeName: 'opacity',
      values: isFirst ? '1' : '0;1',
      calcMode: 'linear',
      dur: transition,
      begin: P.beginOf(props),
      fill: 'freeze',
    });
    const dot = '<circle cx="' +
      (P.WECHAT_BODY_WIDTH / 2 + (i - (count - 1) / 2) * T.article.dot.gap) +
      '" cy="' + (height - 40) +
      '" r="' + T.article.dot.r + '" style="fill:' + dotColor +
      ';opacity:1;pointer-events:none"></circle>';
    return '<g' + (isFirst ? '' : ' opacity="0"') + '>' +
      triggerAnim +
      '<g style="pointer-events:none">' +
      itemHtml(im, P.WECHAT_BODY_WIDTH, height) +
      '</g>' +
      P.hotspot({
        x: zones[i].x,
        y: height - 80,
        width: zones[i].width,
        height: 80,
        opacity: 0,
      }) +
      dot +
      '</g>';
  }).join('');

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    // width 用 677（微信正文容器宽）而不是 750：写 750 会让微信的
    // 「内容结构检测」判「存在溢出问题 / 居中布局不一致」。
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

module.exports = tapSwitch;
