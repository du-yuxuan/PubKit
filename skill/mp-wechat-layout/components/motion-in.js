// 入场动效（motion-in）—— 内容旋转 / 滑动 / 淡入 / 缩放着进来。
//
// 平台对照：壹伴「旋转、滑出」、各平台的「弹入 / 飞入」类小效果。
// 这是对标清单里剩下的低难度项：机制上就是「一条 animateTransform +
// 一条 opacity」，真正的工作量在**把几种效果的参数配对搞对**。
//
// ── 支持的效果与参数 ──
//
//   effect       animateTransform                    配 opacity
//   ─────────────────────────────────────────────────────────────────
//   rotate       type="rotate"  -180 → 0（绕item中心）  0 → 1
//   slide-up     type="translate" 0,H → 0,0            0 → 1
//   slide-left   type="translate" W,0 → 0,0            0 → 1
//   zoom         type="scale"    0.6 → 1               0 → 1
//   fade         不需要 transform                       0 → 1
//
// `rotate` 的三个参数是 `角度 cx cy`（绕哪个点转）——**必须给旋转中心**，
// 否则绕视图原点转，item 会甩出一个大弧线再回来，观感很怪。
//
// ── 多个 item 的错峰 ──
//
// `stagger` 给每个 item 的起步间隔（秒）。用 SMIL 的**时钟值偏移**：
// `begin="0s"` / `begin="0.3s"` / `begin="0.6s"`… 或者点击触发时
// `begin="click+0.3s"`（调研 §四：begin 支持 +延迟后缀）。
// 不用「上一条动画结束事件」那种链式触发——那要求 WeChat 实现
// beginEvent，风险比绝对时间高。
//
// ── 触发时机（trigger）──
//
// 默认 `'loop'`（循环重播）。另有 `'load'`（加载时播一次）/ `'click'` /
// `'touch'`。
//
// ★ 为什么默认是 loop 而不是 load ★（2026-10-30 用户实测反馈）
// `begin="0s"` 的动画在 **SVG 加载时**就跑完。组件放在长文靠下位置时，
// 用户滚到那儿动画早演完，什么都看不到。循环重播保证滚到那儿最多等一个
// `cycle` 就能看到入场。
//
// 而**滚动触发做不到**：微信的 SMIL 只认 click / dblclick / mousedown /
// touchstart + 时间偏移（调研 §四），没有「进入视口」事件——那需要 JS 读
// 滚动位置，而微信禁 `<script>`。loop 是纯声明式能做到的最接近近似。
//
// ⚠ click 模式下 stagger 不级联 ⚠
// SMIL 的 `begin="click+0.3s"` 含义是「点击落在**该 animate 父元素的子树内**、
// 且再过 0.3s」。每项的动画挂在它自己的 `<g>` 上，所以点第一项只会触发第一项，
// 第二三项的 `click+…` 永远等不到属于它们的点击。这是归属规则的必然结果，
// 没有绕过的办法（把动画都挂到同一个父 `<g>` 上就能级联，但那样就分不清
// 「点哪项是哪项」了）。要级联入场请用 `'loop'` 或 `'load'`。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 一项的**完整内容**（调用方直接放进 <g>，不再套 foreignObject）。
// 2026-10-31：viewBox svg 里 foreignObject 的 HTML 子元素在真机上被丢弃
// （「翻牌卡片没有字」等）——文字项改成「底色 rect + 原生 SVG <text>」。
function itemHtml(item, w, h) {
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
  const size = item.size || T.type.lead.size;
  const color = item.color || T.color.paper.ink;
  const bg = item.bg || T.color.paper.bg;
  if (!lines.length) {
    throw new Error('motion-in: 每项需要 lines / src / html 之一');
  }
  return '<rect x="0" y="0" width="' + w + '" height="' + h +
    '" style="fill:' + bg + '"></rect>' +
    P.centeredTextLines({
      lines: lines, size: size, fill: color,
      boxW: w, boxH: h, gap: T.space.sm,
    });
}

function motionIn(props) {
  props = props || {};
  const items = props.items || [];
  if (!items.length) {
    throw new Error('motion-in: items 不能为空');
  }
  const effect = props.effect || 'slide-up';
  const valid = ['rotate', 'slide-up', 'slide-left', 'zoom', 'fade'];
  if (valid.indexOf(effect) === -1) {
    throw new Error('motion-in: effect 只支持 ' + valid.join(' / ') +
      '（当前 ' + JSON.stringify(effect) + '）');
  }
  const height = props.height || 400;
  // durSec 是**数值**（秒），dur 是属性用的字符串。两者都要留：
  // 算 keyTimes 比例时必须用数值，用 fmtSec 的返回值（"0.8s"）去除会得 NaN。
  const durSec = props.dur === undefined ? 0.8 : Number(props.dur);
  const dur = P.fmtSec(durSec);
  const stagger = props.stagger === undefined ? T.motion.stagger.item : props.stagger;
  const trigger = props.trigger === undefined ? 'loop' : props.trigger;
  if (['loop', 'load', 'click', 'touch'].indexOf(trigger) === -1) {
    throw new Error('motion-in: trigger 只支持 loop / load / click / touch（当前 ' +
      JSON.stringify(trigger) + '）');
  }

  // 每个 item 的宽：默认横向均分（像一排卡片），也可用 item.width 指定。
  const count = items.length;
  const gap = props.gap === undefined ? T.space.xl : props.gap;
  const autoW = Math.floor((P.WECHAT_BODY_WIDTH - gap * (count - 1)) / count);

  const body = items.map(function (item, i) {
    const w = item.width || autoW;
    // 横向排布：第 i 项从左往右数，均分宽度 + gap。
    const x = i * (autoW + gap);
    // 旋转中心 = 这一项自己的中心（绕视图原点转会甩弧线）。
    const cx = x + w / 2;
    const cy = height / 2;

    // 错峰：第 i 项的起步延迟 = i × stagger。
    // auto → 绝对时间；click → click + 延迟（调研 §四 的 +延迟后缀）。
    const delay = (i * stagger).toFixed(3).replace(/\.?0+$/, '') || '0';
    // loop / load → 绝对时间起步；click → click+延迟；touch → touchstart+延迟
    // （调研 §四 的 +延迟后缀）。
    const begin = trigger === 'click' ? ('click+' + delay + 's')
      : (trigger === 'touch' ? ('touchstart+' + delay + 's') : (delay + 's'));

    // ── 循环模式（loop，默认）：入场 → 长停 → 淡出退场，然后重来 ──
    //
    // 为什么需要它：`begin="0s"` 的动画在 **SVG 加载时**就跑完了。
    // 组件放在长文靠下位置时，用户滚到那儿动画早演完，什么都看不到
    // （2026-10-30 用户实测反馈）。
    //
    // 而**滚动触发做不到**：微信的 SMIL 只认 click / dblclick / mousedown /
    // touchstart + 时间偏移（调研 §四），没有「进入视口」事件——那需要 JS
    // 读滚动位置，而微信禁 `<script>`。所以这是最接近的近似：
    // 让入场每隔一个 cycle 重播一次，用户滚到那儿最多等一个 cycle 就能看到。
    //
    // ★ 退场段是必须的，而且必须在循环边界前把 opacity 归 0 ★
    // `repeatCount="indefinite"` 的边界会把值**跳**回第一帧。若退场时
    // opacity 还是 1，这个跳变肉眼可见（内容闪一下复位）。让 opacity 在最后
    // 4% 淡到 0，transform 趁看不见跳回起点 → 完全无感。
    const loopMode = trigger === 'loop';
    // cycle：整个循环的时长（秒）。默认 6s —— 这个组件的全部意义就是
    // 「让人看到入场」，等一个 cycle 是用户最坏情况下要看效果的等待时间，
    // 10s 太久。觉得反复重播吵就把 cycle 调大，或改用 trigger:'load'。
    const cycle = props.cycle === undefined ? 6 : props.cycle;
    // 入场占整个 cycle 的比例（dur 相对于 cycle），夹在 2%~50% 之间。
    // 取 4 位小数：0.8/6 = 0.13333… 直接写进 keyTimes 又长又难读，
    // 而 SMIL 的 keyTimes 支持小数，4 位足够（毫秒级误差肉眼不可见）。
    const tIn = Math.round(Math.min(0.5, Math.max(0.02, durSec / cycle)) * 10000) / 10000;
    const tOut = 0.96;                       // 退场开始（最后 4%）
    const kt = loopMode ? ('0;' + tIn + ';' + tOut + ';1') : '0;1';
    const animDur = loopMode ? P.fmtSec(cycle) : dur;
    const rep = loopMode ? 'indefinite' : undefined;

    let transformAnim = '';
    if (effect === 'rotate') {
      transformAnim = P.smilAnimateTransform({
        type: 'rotate',
        values: loopMode
          ? '-180 ' + cx + ' ' + cy + ';0 ' + cx + ' ' + cy + ';0 ' + cx + ' ' + cy + ';-180 ' + cx + ' ' + cy
          : '-180 ' + cx + ' ' + cy + ';0 ' + cx + ' ' + cy,
        keyTimes: kt,
        keySplines: loopMode
          ? P.splines(T.motion.curve.inOut, 3)
          : P.splines(T.motion.curve.inOut, 1),
        calcMode: 'spline',
        dur: animDur, begin: begin, fill: 'freeze', repeatCount: rep,
      });
    } else if (effect === 'slide-up') {
      transformAnim = P.smilAnimateTransform({
        type: 'translate',
        values: loopMode
          ? '0,' + height + ';0,0;0,0;0,' + height
          : '0,' + height + ';0,0',
        keyTimes: kt,
        keySplines: loopMode
          ? P.splines(T.motion.curve.inOut, 3)
          : P.splines(T.motion.curve.inOut, 1),
        calcMode: 'spline',
        dur: animDur, begin: begin, fill: 'freeze', repeatCount: rep,
      });
    } else if (effect === 'slide-left') {
      transformAnim = P.smilAnimateTransform({
        type: 'translate',
        values: loopMode
          ? w + ',0;0,0;0,0;' + w + ',0'
          : w + ',0;0,0',
        keyTimes: kt,
        keySplines: loopMode
          ? P.splines(T.motion.curve.inOut, 3)
          : P.splines(T.motion.curve.inOut, 1),
        calcMode: 'spline',
        dur: animDur, begin: begin, fill: 'freeze', repeatCount: rep,
      });
    } else if (effect === 'zoom') {
      transformAnim = P.smilAnimateTransform({
        type: 'scale',
        values: loopMode
          ? '0.6 1;1 1;1 1;0.6 1'
          : '0.6 1;1 1',
        keyTimes: kt,
        keySplines: loopMode
          ? P.splines(T.motion.curve.inOut, 3)
          : P.splines(T.motion.curve.inOut, 1),
        calcMode: 'spline',
        dur: animDur, begin: begin, fill: 'freeze', repeatCount: rep,
      });
    }

    // 非 fade 的效果都要配一条 opacity，否则「从别处移进来」的过程中会看到
    // 内容突然出现在终点再倒退回起点（基值是 1）。
    // 循环模式下 opacity 也要参与循环：0 → 1 → 1 → 0（退场淡出）。
    const opacityAnim = P.smilAnimate({
      attributeName: 'opacity',
      values: loopMode ? '0;1;1;0' : '0;1',
      keyTimes: kt,
      keySplines: loopMode
        ? P.splines(T.motion.curve.inOut, 3)
        : P.splines(T.motion.curve.inOut, 1),
      calcMode: 'spline',
      dur: animDur, begin: begin, fill: 'freeze', repeatCount: rep,
    });

    // 每一项自己一个 <g>：动画挂在 g 上，点击时点这一项才触发
    // （SMIL 的 click 只认祖先链，见 motion-in 文件头）。
    //
    // ★ base opacity="0" 必须写 ★
    // `<animate begin="0.3s">`（或 begin="click"）在开始前**不产生任何值**，
    // 元素显示基值。不写基值的话，错峰的后几项在轮到自己之前就是
    // opacity 1 + 无 transform 的**终态**——一眼就看穿（实测：3 项错峰 0.3s，
    // t=0.1s 时后两项已经完全显示在那儿了）。
    // 动画一旦开始就会覆盖基值，所以不影响播放。
    return '<g opacity="0">' +
      transformAnim +
      opacityAnim +
      '<g transform="translate(' + x + ' 0)">' +
      itemHtml(item, w, height) +
      '</g>' +
      '</g>';
  }).join('');

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    width: P.WECHAT_BODY_WIDTH,
    // height 直接写坐标系数值（画布 1:1，缩放比恒 1）：
    // viewBox 宽 = width = 677，微信缩不缩放都是 1:1。
    preserveAspectRatio: 'xMidYMin slice',
    children: body,
  });

  return svg + P.mpStyleType();
}

module.exports = motionIn;
