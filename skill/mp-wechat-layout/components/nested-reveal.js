// 展开套展开（nested-reveal）—— 外层展开后，里面还能再展开一次。
//
// 平台对照：E2「展开套展开」、135 的嵌套展开教程。典型用法是
// 「先点一下看大纲，再点一下看细节」，两层各自独立。
//
// ── 实现：reveal 组合，不是新机制 ──
//
// 把内层 reveal 的 HTML 原样嵌进外层 reveal 的正文区（`bodyRaw`），
// 外层的高度按「封面高 + 内层**展开后**的高」算——这样内层展开时
// 刚好长在外层的框里，不会被裁掉。
//
// ── 为什么两步手势不会互相打扰（SMIL 的 click 归属）──
//
// `<animate>` 被「**它父元素的子树内**的点击」触发。内层 svg 的动画挂在
// 内层 svg 上，外层 svg 的 height 动画挂在外层 svg 上——而内层 svg 在
// 外层 svg 的子树里，所以点内层**也会**触发外层的 height 动画。
//
// 但这不要紧，因为顺序保证了不会串：
//   ① 外层折叠时，内层封面被视口裁掉，点不到 → 第一次点击只能落在外层封面上
//   ② 外层的 height 动画是 `restart="never"` + `fill="freeze"`，
//      展开完就永久冻住 → 之后点内层不会再触发它
// 于是「点一次外一层、再点一次内一层」自然分开。
//
// ── 内层不再比外层窄（2026-10-30 画布 1:1 后）──
//
// 旧版外层画布 750 + width 677，自带 0.9027 缩放：内层 svg 的 width 属性
// 是 677（写 750 会触发微信「溢出 / 居中不一致」告警），嵌进外层 750 系的
// foreignObject 后只占 677 单位 → 显示出来 ≈ 611，比外层窄一截。
//
// 现在外层画布也是 677（viewBox 宽 = width = 677，缩放比恒 1），内层 svg 的
// 677px 正好铺满外层 foreignObject 的 677 单位，两层同宽。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');
const reveal = require('./reveal.js');

// 从 reveal 产出的 HTML 里取出「展开后的高」。
//
// 为什么用正则而不是让 reveal 返回结构体：reveal 是 `(props) => html 字符串`
// 的纯函数契约（render.js 的注册表就按这个调），不想为嵌套场景单独破例。
// 取值点很稳——height 动画的 values 是 `folded;folded;expanded` 三段，
// 第三段就是展开高（见 reveal.js 的 growValues）。画布 1:1 后这个值就是
// CSS px 高，与外层同一个坐标系，直接相加。
function expandedDisplayHeight(html) {
  const m = /<animate\b[^>]*attributeName="height"[^>]*values="\d+;\d+;(\d+)"/.exec(html);
  if (!m) throw new Error('nested-reveal: 解析内层展开高度失败（内层不是 reveal？）');
  return Number(m[1]);
}

function nestedReveal(props) {
  props = props || {};
  const inner = props.inner;
  if (!inner || typeof inner !== 'object') {
    throw new Error('nested-reveal: 需要 inner（一个 block 规格对象，目前仅支持 reveal）');
  }
  if (inner.type !== undefined && inner.type !== 'reveal') {
    throw new Error('nested-reveal: inner 目前仅支持 type:"reveal"（收到 ' +
      JSON.stringify(inner.type) + '）');
  }
  const innerHtml = reveal(inner);
  const innerFull = expandedDisplayHeight(innerHtml);

  // 外层封面高：默认按 coverLines 行数算（与 reveal 同公式），也可手动给。
  const coverLines = Array.isArray(props.coverLines) ? props.coverLines
    : (typeof props.coverText === 'string' && props.coverText
      ? P.wrapText(props.coverText, props.charsPerLine) : []);
  if (!coverLines.length) {
    throw new Error('nested-reveal: coverLines 不能为空（外层封面是点击热区）');
  }
  // 与 reveal 的默认值保持一致（字号与内边距都来自 design token：
  // 封面 type.lead.size / 内边距 space.xl）——两处默认值必须逐位相同，
  // 否则外层算出的折叠高与 reveal 内部算的不一样，展开时框与内容错位。
  const coverSize = props.coverSize === undefined ? T.type.lead.size : props.coverSize;
  const pad = props.pad === undefined ? T.space.xl : props.pad;
  const coverH = props.collapsedHeight ||
    (coverLines.length * Math.round(coverSize * 1.7) + pad * 2);

  // 外层展开高 = 外层封面高 + 内层展开后的高。
  //
  // ⚠ 注意 reveal 的 props 语义：`collapsedHeight` 是**封面段**的高，
  // `expandedHeight` 是**正文段**的高（reveal 内部 fullH = 两者相加）。
  // 所以给 `expandedHeight` 的应该是「内层的总高」——它就是外层
  // 正文段的全部内容。传成「封面 + 内层」会把封面算两遍
  // （实测：fullH 391 → 展开高 352，比正确值 256 多出近 40%）。
  //
  // 单位说明：画布 1:1 后内层展开高就是 CSS px 高，与外层同一坐标系，
  // 直接相加（内层 svg 在外层 foreignObject 里按 CSS px 占位）。
  return reveal(Object.assign({}, props, {
    coverLines: coverLines,
    bodyRaw: innerHtml,
    collapsedHeight: coverH,
    expandedHeight: innerFull,
    // 外层不再用 bodyLines / bodyHtml，避免和 bodyRaw 打架
    bodyLines: undefined,
    bodyText: undefined,
    bodyHtml: undefined,
  }));
}

module.exports = nestedReveal;
