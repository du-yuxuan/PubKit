// 纯图卡（image-card）——通栏长图 / 全宽图块：给一张图，产出铺满正文框的图卡。
//
// 出处：2026-11-01 六篇发布级文章横评里 a2（大疆珠峰二十年）/ a4（小米 18 Pro
// 长图流）/ a5（华为 Mate90 Pro Max）三篇的共同基建——「一张图占满正文宽、
// 高按设计稿比例算」的段落级图块。三篇各自手写了同一段 markup，这里收成一个组件，
// 让比例换算与载体选择只有一个真相源。
//
// ── 为什么双 carrier ──
//
// 同一张图有两条验证程度不同的承载路线，按风险分档开放：
//   · carrier 'fo'（默认）—— P.bgImageLayer：foreignObject + 一个**无子元素**的
//     section 扛 background-image。这是走过完整编辑器注入管线的路线
//     （wipe-reveal 的真机验证同款），未知风险最低，所以是默认；
//   · carrier 'svg'（opt-in）—— P.svgBgCard：**根 <svg> 自身**扛 background-image，
//     单标签零子元素。源码级验证充分（a6 实测 2026-11-01），但「过插件注入后
//     在真机编辑器里」这条链路还没走完，所以不设为默认，要显式 opt-in。
// 两条路都不把背景图放在 SVG **图形子元素**上——rect/circle 没有盒，
// background-image 无处可画（见 primitives.js imageRect 上方的渲染边界表）。
//
// ── 为什么 ratio 与 height 二选一 ──
//
// viewBox 高直接决定 cover 的裁切量：preserveAspectRatio="xMidYMin slice" 下，
// 微信把 svg 盒钳到正文框宽、高度按 viewBox 比例等比缩放（height 属性不写，
// 写了微信不缩它、图会被 cover 裁放大）。给 ratio 时 H = round(677 × ratio)——
// 按**设计稿比例**反算，裁切量与设计稿一致；给 height 时调用方自己算好了 H。
// 两个都传或都不传一律抛错：静默默认值正是「viewBox 高与设计稿比例漂移」的根因
// （svgBgCard 因此不设 height 默认值，同一条纪律）。
//
// ── seam 只挂最外层 ──
//
// seam 是负 margin 拼缝（如 '-0.33vw'），给多卡叠放时互相咬合用。它只挂**最外层
// svg**（carrier 'svg' 时由 svgBgCard 挂在根 svg 上）：挂内层 foreignObject 或
// section 上会被微信正文流规则吞掉，而且内层还带着 max-width:none !important 在
// 对抗宽度约束，拼缝语义只对参与 HTML 盒模型的最外层元素成立。无 seam 时干脆
// 不给 style，不塞多余声明。
//
// ── url() 不带引号 ──
//
// sanitizeSVG 会把带引号的 url("...") / url('...') 改写掉，所以先给不带引号的
// 形态（bgImageLayer / svgBgCard 都已保证，validate ③ 也查这条）。
//
// ── 预留：radius ──
//
// props.radius 收了但**不实现**（YAGNI）：三篇参考文章的图卡全是直角通栏图，
// 圆角图卡没有真实需求。传了忽略，等有用例再补。
//
// ── 为什么 fo carrier 不走 P.svg ──
//
// P.svg 的 buildAttrs 入参里没有 role / aria-label，塞不进去（svgBgCard 的注释
// 记着同一条）。alt 要落在最外层 svg 上（与 svg carrier 一致的无障碍语义），
// 所以这里照 svgBgCard 的样子手写开标签，属性集与顺序与它逐项对齐。
// 产物是**裸 svg**（无 <span leaf=""> 外壳）：与其余 15 个组件一致，
// 也让 fo carrier 的内层与 bgImageLayer 的既有产物逐字节相同。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

function imageCard(props) {
  props = props || {};

  const src = props.src;
  if (src === undefined || src === null || src === '') {
    throw new Error('image-card: src 不能为空（纯图卡的图片地址）');
  }

  const hasRatio = props.ratio !== undefined && props.ratio !== null;
  const hasHeight = props.height !== undefined && props.height !== null;
  if (hasRatio === hasHeight) {
    throw new Error('image-card: ratio 与 height 二选一' +
      '（都传或都不传，viewBox 高就会与设计稿比例漂移）');
  }
  const H = hasRatio ? Math.round(P.WECHAT_BODY_WIDTH * props.ratio) : props.height;

  const carrier = props.carrier === undefined || props.carrier === null ? 'fo' : props.carrier;
  if (carrier !== 'fo' && carrier !== 'svg') {
    throw new Error('image-card: carrier 只支持 "fo" / "svg"（当前 ' +
      JSON.stringify(props.carrier) + '）');
  }

  const bg = props.bg === undefined ? T.color.placeholder : props.bg;
  const alt = props.alt === undefined ? '插图' : props.alt;
  const seam = props.seam === undefined || props.seam === null ? null : props.seam;

  // carrier 'svg'：svgBgCard 自身就是完整 svg 标签（根 svg 扛背景 + role/aria-label
  // + seam），**不能再包一层 P.svg**——包了就变成 svg 套 svg，缩放比与 seam 挂点
  // 全错。它要的 height 是调用方算好的 viewBox 高，这里把 H 交给它。
  if (carrier === 'svg') {
    return P.svgBgCard({ src: src, height: H, bg: bg, alt: alt, seam: seam }) +
      P.mpStyleType();
  }

  // carrier 'fo'：最外层 svg 只当画布与裁切容器（viewBox + width + slice），
  // 背景图由 bgImageLayer 的 foreignObject + 无子元素 section 承载。
  // **不套 <span leaf=""> 外壳**：项目里 15 个既有组件全是裸 svg 输出，
  // 包一层既无先例、也让产物与 bgImageLayer 的既有形态多一层差异。
  // aria-label 的中文曾让 validate ⑬ 误报 NO_LEAF_SPAN（判据不剥属性值），
  // 根因已在 validate.js ⑬ 修掉，见那里的注释。
  const attrs = [
    'viewBox="0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + H + '"',
    'width="' + P.WECHAT_BODY_WIDTH + '"',
    'preserveAspectRatio="xMidYMin slice"',
    'role="img"',
    'aria-label="' + P.escAttr(alt) + '"',
  ];
  if (seam) attrs.push('style="margin-top:' + seam + '"');
  return '<svg ' + attrs.join(' ') + '>' +
    P.bgImageLayer({ src: src, width: P.WECHAT_BODY_WIDTH, height: H, bg: bg }) +
    '</svg>' + P.mpStyleType();
}

module.exports = imageCard;
