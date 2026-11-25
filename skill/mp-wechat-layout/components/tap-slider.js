// 指示器点击滑帧（tap-slider）—— 「左右滑动」的手动形态，**图片专用**。
//
// 微信约束依据（立项调研资料：微信公众号SVG交互实现技术.md）：
//   §四  事件系统：begin="click" / touchstart，支持 +延迟后缀
//   §五#4 无限选择器：点击顶部标签 → 底部内容切换，典型结构 section>section>svg>g>foreignObject
//   §八#5 触发热区**不可重叠、不可过小、编号对应**
//   §五#7 横向滑动易误触整页拖动 → 用定位器组件限制触摸热区
//
// 为什么需要本组件：SVG 内部没有滚动容器，拿不到原生横向拖拽。
// 正文层请优先用 drag-carousel（真手指拖拽）。本组件用于「必须嵌在 SVG 内」的场景，
// 用「点指示器切到指定帧」实现手动切换。
//
// 关键约束：热区宽度必须 = 677/N 且 x 严格不重叠，否则相邻热区会互相吞掉点击
// （§八#5 的直接要求，tests/t_skill_components.js 会解析 x/width 算区间断言）。
// 圆点住在帧层内、排在热区**之后**（视觉上压在热区上方），圆点自己
// pointer-events:none，所以点圆点时事件穿透到同层热区，照样切帧；
// 热区之间水平不重叠，因此不会互相干扰。
//
// ── 实现：直接委托给 tap-switch ──
//
// 2026-10-29：tap-switch 是通用版（每一项可以是图片 / 多行文字 / 任意 HTML），
// 本组件只是「images 参数 → items 参数」的一层薄封装。两条路同一套实现，
// 避免「图片版修了、通用版没修」这种漂移（切帧动画的 `values`/`to` 之争
// 就是这么漂出来的：只有图片版被真机验过，通用版用了 `to` 结果点不动）。
//
// ── 机制：帧层叠放，**没有 translate**（2026-11-05 起）──
//
// 旧结构是「所有帧横排成一条图带 + 外层 <g> 走 animateTransform 切帧」。
// Chrome 实测：那套结构**点任何热区都跳末帧**——多条 sibling 动画挂在
// 同一条条带上，引擎分不清哪条该响应这次点击（细节见 tap-switch.js 头注释）。
//
// 现在每帧一个 <g>，层内一条 begin="click" 的 opacity 触发动画，热区也在
// 该层内，靠 SMIL 的祖先链规则做到「点第 i 个热区只切到第 i 帧」。
//
// ⚠ 所以本组件**不再产生任何 transform**：验收判据要看「目标帧有没有点亮」，
// 不是「内容有没有位移」——`getComputedStyle(g).transform` 恒为 "none"。
// tests/e2e/verify15.js 的 tap-slider 段有对应说明。
'use strict';

const tapSwitch = require('./tap-switch.js');

function tapSlider(props) {
  props = props || {};
  const images = props.images || [];
  if (images.length < 2) {
    throw new Error('tap-slider: 至少需要 2 张图片（当前 ' + images.length + ' 张）');
  }
  return tapSwitch({
    items: images.map(function (im) {
      return { src: im.src, alt: im.alt, bg: im.bg };
    }),
    height: props.height,
    transition: props.transition,
    dotColor: props.dotColor,
    trigger: props.trigger,
  });
}

module.exports = tapSlider;
