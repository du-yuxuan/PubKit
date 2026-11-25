// 序列帧动画（frame-anim）—— 用一整条帧带 + 一条跳帧动画模拟 GIF。
//
// 平台对照：135「播放 GIF / 点击切换 GIF 动图」、E2「伸长套伸长-播放GIF-框架版」、
// 调研 §五#8「序列帧动画」。所有平台都有，因为**微信会压缩降质 GIF**，
// 而序列帧是普通 <img>，不被压。
//
// ── 机制：帧带横排 + 一条 animateTransform 跳帧 ──
//
// N 帧横着排开（第 i 帧在 x = i×677），整条帧带挂在**一个 <g>** 里，
// 那条 <g> 上挂**唯一一条** animateTransform：
//
//   <svg style="overflow:hidden">        ← 视口裁掉视口外的帧
//     <g>
//       <animateTransform type="translate"
//         values="0,0; -677,0; -1354,0; -2031,0"
//         keyTimes="0;0.25;0.5;0.75" calcMode="discrete"
//         dur="1.2s" repeatCount="indefinite"/>
//       <g transform="translate(0 0)">     ← 帧 0
//       <g transform="translate(677 0)">   ← 帧 1
//       <g transform="translate(1354 0)">  ← 帧 2
//       <g transform="translate(2031 0)">  ← 帧 3
//     </g>
//   </svg>
//
// ★ 为什么不再用「每帧一条 opacity 动画」★
//
// 旧实现是「每帧一条 opacity 动画 + 帧倒序堆叠」，begin='click' 时实测坏掉：
// 点击只命中顶帧的子树 → 其余帧永远等不到点击 → 整块变白。
//
// 新结构靠 **overflow 裁帧**：帧带横排，视口（viewBox 677 宽）之外的帧
// 被 svg 的 overflow:hidden 裁掉，初始停在 identity（第 0 帧）。
// 于是**不需要**给任何帧写 base opacity="0"——那条路一走回去就又会坏。
//
// 段数规则（discrete 下 values[k] 管辖 [keyTimes[k], keyTimes[k+1])）：
// 跳帧动画的 values / keyTimes **各恰等于帧数**——少一段末帧永不显示且
// 不报错（a1 走带原文点名的纪律）。4 帧 → 4 段，末段 keyTimes 到 0.75，
// 末项就是末帧偏移（末帧可达）。
//
// ⚠ 只动画 transform，不动画 width —— 调研 §三 实测
// `<animate attributeName="width">` + repeatCount="indefinite" 在 2022.3 后
// 循环会失效。transform + repeatCount 在所有真机验证过的组件里都正常
// （auto-carousel 的 animateTransform 也是这么循环的）。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 一帧的**完整内容**（调用方直接放进 <g>，不再套 foreignObject）。
// 2026-10-31：viewBox svg 里 foreignObject 的 HTML 子元素在真机上被丢弃
// （「翻牌卡片没有字」「三条带子前面还是没有文字」）——文字帧改成
// 「底色 rect + 原生 SVG <text>」（参考文章 30 张卡 490 text 同款）。
function frameHtml(item, w, h) {
  if (item.html !== undefined && item.html !== null && item.html !== '') {
    return '<foreignObject x="0" y="0" width="' + w + '" height="' + h + '">' +
      item.html + '</foreignObject>';
  }
  if (item.src) {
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
    throw new Error('frame-anim: 每帧需要 lines / src / html 之一');
  }
  return '<rect x="0" y="0" width="' + w + '" height="' + h +
    '" style="fill:' + bg + '"></rect>' +
    P.centeredTextLines({
      lines: lines, size: size, fill: color,
      boxW: w, boxH: h, gap: T.space.sm,
    });
}

function frameAnim(props) {
  props = props || {};
  const frames = props.frames || [];
  if (frames.length < 2) {
    throw new Error('frame-anim: 至少需要 2 帧（当前 ' + frames.length + ' 帧）——' +
      '只有一帧就没有动画可言');
  }
  const height = props.height || 600;
  const count = frames.length;
  // 每帧停留时长（秒）。总圈时长 = count × perFrame。
  const perFrame = props.perFrame === undefined ? 0.5 : props.perFrame;
  const cycle = P.fmtSec(perFrame * count);
  // 默认自动播放；给 begin 就改成「点一下才开始」（如 'click'）。
  const begin = props.begin === undefined ? '0s' : String(props.begin);
  const loop = props.loop !== false;

  // 跳帧动画的 values / keyTimes：**各恰等于帧数**。
  //
  // 段数规则（discrete 下 values[k] 管辖 [keyTimes[k], keyTimes[k+1])）：
  // 值 k 在 [keyTimes[k], keyTimes[k+1]) 生效，末段 [keyTimes[N-1], 1)
  // 由末帧独占——末帧因此**可达**（写成 N-1 段的话末帧永远走不到）。
  const values = [];
  for (let i = 0; i < count; i++) {
    values.push((i === 0 ? 0 : -i * P.WECHAT_BODY_WIDTH) + ',0');
  }
  const jumpAnim = P.smilAnimateTransform({
    type: 'translate',
    values: values.join('; '),
    keyTimes: P.keyTimesFor(count),
    calcMode: 'discrete',
    dur: cycle,
    begin: begin,
    repeatCount: loop ? 'indefinite' : '1',
  });

  // 帧层：每帧一个 <g>，用 transform:translate(i×677) 把它挪到自己的位置。
  // 帧带整体被上面那条 animateTransform 推着走。
  const body = frames.map(function (item, i) {
    return '<g transform="translate(' + (i * P.WECHAT_BODY_WIDTH) + ' 0)">' +
      frameHtml(item, P.WECHAT_BODY_WIDTH, height) +
      '</g>';
  }).join('');

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    width: P.WECHAT_BODY_WIDTH,
    // height 直接写坐标系数值（画布 1:1，缩放比恒 1）：
    // viewBox 宽 = width = 677，微信缩不缩放都是 1:1。
    preserveAspectRatio: 'xMidYMin slice',
    // ★ overflow:hidden = 裁帧的关键 ★
    // 帧带比画布宽 N 倍，视口外的帧必须被裁掉——「靠 overflow 裁帧」是新结构
    // 替代「逐帧 opacity」的全部理由（见文件头）。SVG 根默认就是 hidden，
    // 这里手写一遍是为了让「为什么没写 base opacity=0」在产物里看得见。
    style: 'overflow:hidden',
    // 帧带容器：跳帧动画挂在它身上（animateTransform 作用于自己的父元素）。
    children: '<g>' + jumpAnim + body + '</g>',
  });

  return svg + P.mpStyleType();
}

module.exports = frameAnim;
