// 自动视差 / 倾斜视差（parallax-scroll）—— 多层以不同速度平移，制造景深。
//
// 平台对照：E2「横向滑动视差排版」「视差卡片（默认X轴倾斜）」、135「倾斜视差滑动」。
// 调研 §五#6：多层图片以不同速度平移制造景深，三层结构（滑动背景—固定夹层—滑动前景）。
//
// ── 为什么是「自动」而不是「跟手」──
//
// 真视差要把**手指位移**喂给各层（滑得快慢不同）。SMIL 的时间轴是预定义的，
// 读不到触摸位置，所以跟手视差做不到——那需要 JS，而微信禁 `<script>`。
// 能做的是**自动播放式**：每层各自循环平移，速度不同 → 持续的景深呼吸感。
// 这一点必须说清楚，否则是对竞品效果的误导性复刻。
//
// ── 无缝循环的做法：每层两份拷贝 ──
//
// 第 i 层画两份（x=0 与 x=layerW），动画 translate 0 → -layerW 后
// `repeatCount="indefinite"`。第一份刚好移出视口时第二份补位 → 看不出接缝。
//
// 速度差靠**时长**实现，不靠距离：所有层都平移一个拷贝宽，快的层用时短。
// （靠距离会破坏无缝性——平移量必须恰等于拷贝宽。）
//
// ★ 拷贝宽 = 视口宽（677），一度比视口宽都不能有 ★（2026-10-31 真机反馈
// 「那些图片的宽度还是比屏幕宽」）：拷贝曾取 视口+150 给倾斜留余量，但
// **微信不把 foreignObject 的内容裁进 foreignObject 边界**——按 CSS px
// 直接渲染，827px 宽的层就从 677px 的正文容器里横出 150px。所有组件
// 一律遵守：foreignObject 与其内的 HTML 宽 ≤ 677。
//
// ── 倾斜（tilt）──
//
// 整个层叠外面再套一个 `<g>` 做 skewX 往复。**必须用嵌套的两层 `<g>`**：
// 同一个元素上挂两条 animateTransform 会互相覆盖（SMIL 默认非 additive），
// 嵌套的 g 才能让「倾斜」和「平移」同时生效。
//
// ⚠ 已知限制：拷贝宽 = 视口宽时，skewX 倾斜会让内容在上下边缘横移
// tan(tilt)×height px，视口左右两侧露出底层背景（3° + 420 高 ≈ 22px）。
// 覆盖它需要比视口更宽的内容——而那正是正文溢出的根源，两者不可兼得。
// 所以 tilt 宜小（≤2°）或干脆 0；默认值就是 0。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

function parallaxScroll(props) {
  props = props || {};
  const layers = props.layers || [];
  if (layers.length < 2) {
    throw new Error('parallax-scroll: 至少需要 2 层（当前 ' + layers.length +
      ' 层）——单层没有视差可言');
  }
  const height = props.height || 500;
  // 基准一圈时长（秒）：speed=1 的那层用这个时长。
  const baseDur = props.dur === undefined ? T.motion.pace.parallax : props.dur;
  // 倾斜：skewX 的最大角度（度）。0 / false = 不倾斜。
  const tilt = props.tilt === undefined ? 0 : props.tilt;
  // 每层的拷贝宽：**必须 ≤ 视口宽**。微信不裁 foreignObject 内容到其边界
  // （按 CSS px 直接渲染），拷贝比视口宽多少就横向溢出多少——真机反馈
  // 「图片宽度比屏幕宽」。见文件头。
  const viewW = P.WECHAT_BODY_WIDTH;
  const copyW = viewW;

  // 倾斜动画挂在最外层 <g> 上，往复 skewX。
  // keyTimes 三段（-t → +t → -t）让倾斜来回扫，而不是歪过去就回不来。
  const tiltAnim = (tilt && Number(tilt) !== 0) ? (
    '<g>' +
    P.smilAnimateTransform({
      type: 'skewX',
      values: '-' + tilt + ';' + tilt + ';-' + tilt,
      keyTimes: '0;0.5;1',
      keySplines: P.splines(T.motion.curve.inOut, 2),
      calcMode: 'spline',
      dur: P.fmtSec(baseDur),
      begin: '0s',
      repeatCount: 'indefinite',
      fill: 'freeze',
    })
  ) : '<g>';
  const tiltClose = '</g>';

  const body = layers.map(function (layer, i) {
    // speed：越大越快。时长 = 基准 / speed。下限 0.1 防除零。
    // 取到 3 位小数：8/0.7 = 11.428571… 直接写进 dur 又长又难读，
    // 而 SMIL 的 dur 支持小数，3 位足够（毫秒级误差肉眼不可见）。
    const speed = Math.max(0.1, Number(layer.speed === undefined ? 1 : layer.speed));
    const dur = P.fmtSec(Math.round(baseDur / speed * 1000) / 1000);
    // 每层两份拷贝，横向排开；整体平移一个拷贝宽后归位（无缝）。
    const one = function (x) {
      // 层图用背景图不用 <img>（2026-10-31 真机反馈「只能看到一半」）：
      // 微信图片组件会按变换后的容器宽度重算 <img> 大小，foreignObject 里的
      // 图被缩两次、真机只剩 64%。背景图不走图片组件，section 跟着视口变换
      // 一次缩到位。max-width:none !important 防默认 max-width:100% 钳小它。
      const layerImg = layer.src
        ? '<section style="width:' + copyW + 'px;height:' + height + 'px;overflow:hidden;' +
          'max-width:none !important;background-image:url(' + layer.src + ');' +
          'background-size:cover;background-position:center;background-repeat:no-repeat;' +
          'background-color:' + (layer.bg || T.color.placeholder) + '"></section>'
        : (layer.html !== undefined && layer.html !== null && layer.html !== ''
            ? layer.html
            : '<section style="width:' + copyW + 'px;height:' + height + 'px;' +
              'background-color:' + (layer.bg || T.color.placeholder) + '"></section>');
      return '<g transform="translate(' + x + ' 0)">' +
        '<foreignObject x="0" y="0" width="' + copyW + '" height="' + height + '">' +
        '<section style="width:' + copyW + 'px;height:' + height + 'px;overflow:hidden;' +
        'max-width:none !important">' +
        layerImg +
        '</section>' +
        '</foreignObject>' +
        '</g>';
    };
    return '<g>' +
      P.smilAnimateTransform({
        type: 'translate',
        values: '0,0;-' + copyW + ',0',
        keyTimes: '0;1',
        calcMode: 'linear',
        dur: dur,
        begin: '0s',
        repeatCount: 'indefinite',
        fill: 'freeze',
      }) +
      one(0) + one(copyW) +
      '</g>';
    // 注意：远景（speed 小）画在**上面**还是下面由调用方的 layers 顺序决定——
    // 这里按数组顺序画，第一个在最底层。想「远景在后」就把快的放后面。
  }).join('');

  const svg = P.svg({
    viewBox: '0 0 ' + viewW + ' ' + height,
    width: P.WECHAT_BODY_WIDTH,
    // height 直接写坐标系数值（画布 1:1，缩放比恒 1）：
    // viewBox 宽 = width = 677，微信缩不缩放都是 1:1。
    preserveAspectRatio: 'xMidYMin slice',
    children: tiltAnim + body + tiltClose,
  });

  return svg + P.mpStyleType();
}

module.exports = parallaxScroll;
