// 图解卡片（svg-card）—— E2 流派「纯 SVG 卡片」：一张卡一个 viewBox svg，
// 文字全原生 <text><tspan leaf="">，动效是「逐条点亮」的定时循环。
//
// ── 为什么文字必须是纯 SVG，不能走 foreignObject ──
//
// 真机上 viewBox svg 里 foreignObject 的 HTML **子元素**（<p>/<span leaf="">
// 文字）会被丢弃，只剩 section 自己的背景色（2026-10-31 两轮真机反馈：
// 「翻牌卡片没有字」「三条带子那里前面还是没有文字」，截图证据是
// 矩形渲染了、文字没渲染）。所以带 viewBox 的卡片一律把文字写成原生
// SVG <text>——E2 流派参考案例（mp.weixin.qq.com/s/lcIkBMOKHSvkRYELgkduMg）
// 30 张卡 490 个 text 全是这么写的，已发布文章里渲染正常。
// 分析见 立项调研资料：案例分析-E2动态图解卡片.md。
//
// 代价：SVG <text> 没有自动换行。**切行是调用方的契约**——items[i].text
// 给多长就排多长，超宽会横向溢出画布，本组件不切行也不截断（测试
// 「长条目不折行」把这条钉死了）。
//
// ── 为什么零点击 ──
//
// E2 流派的卡片全部是**定时循环**，没有一个 begin="click"：读者往下滑
// 自然看完，不需要找地方点。三条动画一律 begin="0s"，靠共享时钟依次点亮。
//
// ── 共享时钟（本项目最易做错的一处）──
//
// 每条一个 opacity 动画，共用**同一个 dur + 同一套 keyTimes**：
// calcMode="discrete" 下值 j 作用于 [keyTimes[j], keyTimes[j+1])，
// 只有时钟相同，各自的 '1' 才会落在同一组离散区间上依次点亮。
// 时钟由 P.stageRevealPhase 统一产出（它与 indicatorDots 是同一条约束），
// 段数取 count 段而非 count+1 段——多出来那段落在 t=1 处没有区间可占。
//
// ── 图片路线 ──
//
// 图片不走 <img>（微信图片组件会按变换后的容器宽度再缩一次，677px 的图
// 真机只剩 64% 宽、右边一溜黑），也不走 SVG 图形上的 background-image
// （连 Chrome 都不渲染）。走 P.bgImageLayer：foreignObject + 一个**无子元素**
// 的 section 扛 background-image，是「foreignObject + 背景图」这段 markup
// 的唯一真相源（wipe-reveal 的真机验证同款）。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

function svgCard(props) {
  props = props || {};
  const W = P.WECHAT_BODY_WIDTH;

  if (!Array.isArray(props.items) || props.items.length === 0) {
    throw new Error('svg-card: items 不能为空');
  }
  props.items.forEach(function (item, i) {
    if (!item || !item.text) {
      throw new Error('svg-card: items[' + i + '].text 不能为空');
    }
  });

  const height = props.height === undefined ? 720 : props.height;
  // 默认值全部走 design token（显式传入的 props 优先，不受影响）：
  //   卡片底色 color.paper.bg / 圆角 radius.card / 标题字号 type.title.size
  //   / 标题与条目文字 color.paper.ink / 条目字号 type.item.size
  //   / 图片占位色 color.placeholder / 动效节奏 motion.pace.cardReveal
  //   / 上下留白 space['4xl'] / 条目间距 space.lg
  const bg = props.bg === undefined ? T.color.paper.bg : props.bg;
  // rx 的 null 与 undefined 同按「没给」处理：写成 rx="null" 会让矩形
  // 退化成浏览器默认（SVG2 下等于 height/2），卡片变成椭圆。
  const rx = props.rx === undefined || props.rx === null ? T.radius.card : props.rx;
  const stroke = props.stroke === undefined ? null : props.stroke;
  const dash = props.dash === undefined ? null : props.dash;
  const image = props.image === undefined ? null : props.image;
  const imageBg = props.imageBg === undefined ? T.color.placeholder : props.imageBg;
  const scrim = props.scrim === undefined ? null : props.scrim;
  const title = props.title === undefined ? null : props.title;
  const titleSize = props.titleSize === undefined ? T.type.title.size : props.titleSize;
  const titleColor = props.titleColor === undefined ? T.color.paper.ink : props.titleColor;
  // dim/dur 归一化：stageRevealPhase 只认「省略或 undefined」，传 null 会产出
  // "null" / "0s"（它内部用 `=== undefined` 判默认值，null 会一路传到 values 里）。
  const dim = props.dim === undefined || props.dim === null ? 0.25 : props.dim;
  const dur = props.dur === undefined || props.dur === null
    ? P.fmtSec(T.motion.pace.cardReveal) : props.dur;
  const loop = props.loop === undefined ? true : props.loop;
  const pad = props.pad === undefined ? T.space['4xl'] : props.pad;
  const gap = props.gap === undefined ? T.space.lg : props.gap;

  // 布局：一个 cursor 从上往下走，标题与每条各占一行盒（盒高 = 字号×1.7），
  // 盒间用 gap 隔开。centeredTextLines 负责把单行文字在盒内水平 + 垂直居中
  // ——它是 viewBox svg 里唯一可靠的文字写法，盒内居中靠算出来的基线，
  // 不靠 flex（真机上 foreignObject 里的 display:flex 会让内容整个不渲染）。
  let cursor = pad;

  let titleText = '';
  if (title) {
    const titleBoxH = Math.round(titleSize * 1.7);
    titleText = P.centeredTextLines({
      lines: [title], size: titleSize, fill: titleColor,
      boxW: W, boxH: titleBoxH, y: cursor,
    });
    cursor += titleBoxH + gap;
  }

  const itemGroups = props.items.map(function (item, i) {
    const size = item.size === undefined ? T.type.item.size : item.size;
    const color = item.color === undefined ? T.color.paper.ink : item.color;
    const lineH = Math.round(size * 1.7);
    // 每条一个 <g>：动画 + 文字同组，动画（<animate> 作用于自己的父元素）
    // 让整条文字一起按相位淡出/点亮。循环里不再自己算 keyTimes/dur ——
    // 共享时钟统一由 stageRevealPhase 给，避免三条各写一份而漂移。
    const group =
      '<g>' +
      P.smilAnimate(P.stageRevealPhase(i, props.items.length, { dur: dur, dim: dim, loop: loop })) +
      P.centeredTextLines({
        lines: [item.text], size: size, fill: color,
        boxW: W, boxH: lineH, y: cursor,
      }) +
      '</g>';
    cursor += lineH + gap;
    return group;
  });

  // 收尾减去最后一次循环多算的 gap，得到内容底边。
  cursor -= gap;
  if (cursor + pad > height) {
    throw new Error('svg-card: 内容高度 ' + (cursor + pad) + ' 超出 height ' + height +
      '（调大 height 或减少条目）');
  }

  // 卡片底：有图时 rect 只当裁切/圆角容器（fill:none，让底下的背景图透出来），
  // 无图时它就是那块底色。
  const cardStyle = ['fill:' + (image ? 'none' : bg)];
  if (stroke !== null) cardStyle.push('stroke:' + stroke);
  if (dash !== null) cardStyle.push('stroke-dasharray:' + dash);
  const cardRect =
    '<rect x="0" y="0" width="' + W + '" height="' + height + '" rx="' + rx +
    '" style="' + cardStyle.join(';') + '"></rect>';

  // 遮罩层：只在有背景图时才有意义（压在图上让文字可读），无图时渲染它就是
  // 一块纯色把卡片底色糊掉。
  const scrimRect = image && scrim
    ? '<rect x="0" y="0" width="' + W + '" height="' + height +
    '" style="fill:' + scrim + '"></rect>'
    : '';

  // 图层序自底向上：背景图 → 卡片 rect（圆角裁切）→ 遮罩 → 标题 → 各条目。
  // SVG 后画的在上层，所以文字必须排在 rect 之后。
  const layers = [
    image ? P.bgImageLayer({ src: image, width: W, height: height, bg: imageBg }) : '',
    cardRect,
    scrimRect,
    titleText,
  ].concat(itemGroups);

  return P.svg({
    viewBox: '0 0 ' + W + ' ' + height,
    // width 用正文容器宽 677（viewBox 宽与它一致，缩放比恒 1）；
    // height 属性不写——微信把 svg 盒钳到正文框宽时不缩 height，
    // 写了就会比按比例应有的高一截，背景图被 cover 裁放大。
    width: W,
    preserveAspectRatio: 'xMidYMin slice',
    children: layers.join(''),
  }) + P.mpStyleType();
}

module.exports = svgCard;
