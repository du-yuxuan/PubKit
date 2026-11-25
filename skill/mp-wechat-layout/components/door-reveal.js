// 双开门揭晓（door-reveal）—— 两扇半门盖住底图，点哪扇哪扇滑走。
//
// 出处：清单第 123 项「左右双开门滑动」（roadmap 滑动族）。视觉模型是
// 「两扇各占半屏的门板合起来是一张完整图，点开一扇露出底下的另一张图」。
//
// ── 结构 ──
//
//   <svg viewBox="0 0 677 H" width="677" preserveAspectRatio="xMidYMin slice">
//     <foreignObject x=0 y=0 width=677 height=H>   ← 底图（先画，压在下面）
//       <section style="background-image:url(base) …"></section>
//     </foreignObject>
//     <g>                                          ← 左门板（后画，盖在上面）
//       <foreignObject x=0 y=0 width=338.5 height=H>
//         <section style="background-size:677px Hpx;background-position:left center">
//       </foreignObject>
//       <rect x=0 y=0 width=338.5 height=H opacity=0>   ← 透明热区
//         …（灭区动画，本组件不用）
//       </rect>
//       <animateTransform type="translate" to="-677 0" begin="click"
//                         dur="0.6s" fill="freeze" restart="never"
//                         calcMode="spline" keySplines="0.42 0 0.58 1"/>
//     </g>
//     <g>                                          ← 右门板（同构，+677）
//       <foreignObject x=338.5 …>…background-position:right center…</foreignObject>
//       <rect x=338.5 … opacity=0/>
//       <animateTransform … to="677 0" …/>
//     </g>
//   </svg>
//
// 两扇门各用**整图尺寸**（677×H）做 background-size，再用 left/right center
// 把各自那一半对准自己的半宽视口——合起来严丝合缝地重建整图。底图用
// P.bgImageLayer 全宽铺在最下面，门滑走后露出的就是它。
//
// ── ★ 两扇门必须各点一次（two-tap，这是 SMIL 的硬约束，不是偷懒）★ ──
//
// SMIL 的 begin="click" 是**事件目标语义**：动画只监听自己**父元素**上的
// 点击（`<animate>` 作用于父元素，点击沿祖先链冒泡）。本项目又禁止写 id
// （插件 sanitizeSVG 会剥 SVG 侧的 id/class/href），所以：
//
//   · 没有 id 就没有「点 A 触发 B」的引用手段；
//   · 兄弟 <g> 上的动画互相看不见对方的点击——点左门只触发左门动画，
//     点右门只触发右门动画；
//   · 一个点击事件不会同时落在两个兄弟 <g> 的祖先链上（它们没有共同的可点父级，
//     除非把两扇门包进一个 <g> 并在那里挂动画——但那样动画作用于**整组**，
//     两扇门会朝同一个方向一起滑走，不是「各开各的」）。
//
// 于是本组件实现为**每扇门独立可点**：点左门开左门，点右门开右门。
// 这是 `mode: 'independent'`（默认，也是当前唯一模式）。header 里写清楚，
// 是为了不让调用方误以为「点一下两扇门一起开」。
//
// **不要**用 id + begin="left.click" 伪造单点双开：id 在插件链路必被剥，
// 到了编辑器里动画整条静默失效（不报错、就是不动）。如果将来找到真正不需要
// id 的单点双开结构（例如一个透明热区覆盖全屏、两扇门各挂一条对同一事件的
// 独立动画——仍需验证点击是否真的能同时命中两条 begin），再以 opt-in mode
// 加入，并且必须有真实 Chrome/ego 测试背书。
//
// ── 热区归属（为什么 rect 在 <g> 内）──
//
// SMIL 的动画作用于自己的父元素；点击事件沿祖先链冒泡。把透明热区 rect
// 放在**被动画的那个 <g> 内**，点 rect 就命中 <g> 上的动画，且门板滑走时
// 热区跟着门一起移出画布（不会留下一个看不见的可点区域）。这正是
// primitives.hotspot 注释里「动画与热区 rect 并列放在被动画的 <g> 内」的结构。
// restart="never" 再补一道：动画跑完不再接受重触发。
//
// ── 参数 ──
//
//   src       底图地址（必填，空抛错）
//   leftSrc   左门图，缺省 = src
//   rightSrc  右门图，缺省 = src
//   height    画布高（必填有限正数；底图与两扇门共用）
//   bg        图片占位底色，默认 token:color.placeholder
//   alt       无障碍标签，默认「双开门揭晓」（落在最外层 svg 的 aria-label）
//   dur       滑走时长（秒），默认 0.6；必须有限正数
//   easing    缓动曲线（贝塞尔四值字符串，默认 token:motion.curve.inOut）
//             或 false（linear，不带 keySplines）
//   trigger   click（默认）/ dblclick / touchstart，走 P.beginOf
//   mode      目前只支持 'independent'（两扇门各点一次）；其它值抛错
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 每扇门占画布宽的一半。338.5 是**故意保留小数**的：677/2 用整数取整
// （338 + 339）会让两扇门的 background-position 拼缝错开 0.5px，合起来
// 不是原图。SVG 用户单位允许小数，浏览器按浮点布局。
const HALF = P.WECHAT_BODY_WIDTH / 2;

function doorReveal(props) {
  props = props || {};

  const src = props.src;
  if (src === undefined || src === null || src === '') {
    throw new Error('door-reveal: src 不能为空（双开门揭晓的底图地址）');
  }
  if (typeof src !== 'string') {
    throw new Error('door-reveal: src 必须是字符串（得到 ' + JSON.stringify(props.src) + '）');
  }

  const height = props.height;
  if (height === undefined || height === null || height === '') {
    throw new Error('door-reveal: height 不能为空（画布高 = viewBox 高，调用方按设计稿比例算好）');
  }
  if (!(typeof height === 'number' && isFinite(height) && height > 0)) {
    throw new Error('door-reveal: height 必须是有限正数（得到 ' + JSON.stringify(height) + '）');
  }

  const leftSrc = props.leftSrc === undefined || props.leftSrc === null ? src : props.leftSrc;
  const rightSrc = props.rightSrc === undefined || props.rightSrc === null ? src : props.rightSrc;
  for (const pair of [['leftSrc', leftSrc], ['rightSrc', rightSrc]]) {
    if (typeof pair[1] !== 'string' || !pair[1].trim()) {
      throw new Error('door-reveal: ' + pair[0] + ' 必须是非空字符串（得到 ' +
        JSON.stringify(pair[1]) + '）');
    }
  }

  // dur：数字或带 s 的字符串都收（与 clip-reveal 的 dur 同宽），但必须是
  // 有限正秒数——0 会让 SMIL 直接忽略整条动画（dur 不能写 0）。
  const dur = props.dur === undefined ? 0.6 : props.dur;
  const durNum = Number(typeof dur === 'string' && /s$/i.test(dur.trim()) ? dur.trim().slice(0, -1) : dur);
  if (!(isFinite(durNum) && durNum > 0)) {
    throw new Error('door-reveal: dur 必须是有限正秒数（得到 ' + JSON.stringify(props.dur) + '）');
  }

  // easing：字符串 = keySplines（calcMode spline）；false = linear 且不带
  // keySplines。与 clip-reveal 的 easing 契约一致（见该组件同名校验）。
  const easing = props.easing === undefined ? T.motion.curve.inOut : props.easing;
  if (easing !== false && (typeof easing !== 'string' || !easing.trim())) {
    throw new Error('door-reveal: easing 必须是非空字符串（贝塞尔四值）或 false（关闭缓动），得到 ' +
      JSON.stringify(props.easing));
  }

  // trigger 走 P.beginOf（click / dblclick / touchstart 的唯一真相源）；
  // 先自己校验一遍，错误信息带组件名前缀，便于调用方定位。
  const trigger = props.trigger === undefined ? 'click' : props.trigger;
  if (trigger !== 'click' && trigger !== 'dblclick' && trigger !== 'touchstart') {
    throw new Error('door-reveal: trigger 只支持 "click" / "dblclick" / "touchstart"（当前 ' +
      JSON.stringify(props.trigger) + '）');
  }
  const begin = P.beginOf({ trigger: trigger });

  const mode = props.mode === undefined ? 'independent' : props.mode;
  if (mode !== 'independent') {
    throw new Error('door-reveal: mode 目前只支持 "independent"（两扇门各自独立点击，当前 ' +
      JSON.stringify(props.mode) + '）');
  }

  const bg = props.bg === undefined ? T.color.placeholder : props.bg;
  const alt = props.alt === undefined ? '双开门揭晓' : props.alt;

  // 一扇门 = <g> 包住「半宽背景图层 + 透明热区 + 动画」。
  //
  // 动画由 P.hotspot 的 onTap 生成（它把 <animateTransform> 放在 rect 的
  // **兄弟**位置——SMIL 作用于父元素 <g>，写在 rect 内部只会动那个不显示的
  // 热区，见 hotspot 的注释）。keySplines/calcMode/restart 是 2026-11-13
  // 给 hotspot 新增的透传字段，缺省时既有组件产物逐字节不变。
  const panel = function (side, imageSrc) {
    const x = side === 'left' ? 0 : HALF;
    // 滑出方向：左门向 -677（整屏宽，彻底出画），右门向 +677。
    const to = side === 'left' ? -P.WECHAT_BODY_WIDTH : P.WECHAT_BODY_WIDTH;
    return '<g>' +
      P.bgImageLayer({
        src: imageSrc,
        x: x,
        y: 0,
        width: HALF,
        height: height,
        bg: bg,
        // 整图尺寸 + 左/右对齐：两扇半宽视口各取整图的一侧，合起来是原图。
        bgSize: P.WECHAT_BODY_WIDTH + 'px ' + height + 'px',
        bgPos: side === 'left' ? 'left center' : 'right center',
      }) +
      P.hotspot({
        x: x,
        y: 0,
        width: HALF,
        height: height,
        onTap: {
          type: 'translate',
          to: String(to) + ' 0',
          dur: durNum,
          begin: begin,
          calcMode: easing === false ? 'linear' : 'spline',
          keySplines: easing === false ? undefined : easing,
          // 一次性：门滑走后不再接受重触发（热区也随门移出画布）。
          restart: 'never',
        },
      }) +
      '</g>';
  };

  // 外层 svg 手写（P.svg 的 buildAttrs 没有 role/aria-label，同 image-card）：
  // 底图先画，两扇门后画（SVG 绘制顺序 = 文档顺序，后画的盖在上面）。
  const attrs = [
    'viewBox="0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height + '"',
    'width="' + P.WECHAT_BODY_WIDTH + '"',
    'preserveAspectRatio="xMidYMin slice"',
    'role="img"',
    'aria-label="' + P.escAttr(alt) + '"',
  ];
  return '<svg ' + attrs.join(' ') + '>' +
    P.bgImageLayer({
      src: src,
      width: P.WECHAT_BODY_WIDTH,
      height: height,
      bg: bg,
    }) +
    panel('left', leftSrc) +
    panel('right', rightSrc) +
    '</svg>' + P.mpStyleType();
}

module.exports = doorReveal;
