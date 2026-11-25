// 共享画布轮播（snap-gallery）——「标题/画布钉住 + 透明滑帧可拖」。
//
// 机制底本：`立项调研资料：案例分析-a4-小米18Pro长图流.md` §2.5
// （height:0 壳 + 透明 PNG = 共享画布轮播）与 §5.2（carousel 模式 props
// 草案的收窄版）。a4 原文 14 组在用（71 个 section 里 14 组轮播占 69 个），
// 是「单张图做不到的」结构：章节标题固定不动、下面的卡片左右可滑。
//
// ── 与 drag-carousel / auto-carousel 的分工 ──
//
//   · drag-carousel：正文流 <img> 横滚（inline-block + white-space:nowrap
//     派）——帧不透明、无共享画布，每帧各自一张完整的图，滑走就没了；
//   · auto-carousel：SMIL 自动轮播（animateTransform 派）——没有交互拖动，
//     滚到就自己播；
//   · snap-gallery（本组件）：「标题/画布钉住 + 透明滑帧手滑」的共享画布
//     模式（flex 派，a4 原文同款）——第一帧不透明图进 height:0 壳当共享
//     画布，其余透明帧进 scroll-snap 横滚条、用负 margin 与画布同 y 同高
//     叠上去；标题/底图由画布提供且钉住不动，滑帧只画会变的那一部分。
//
// ── 两条硬不变量（抛错，不静默）──
//
//   ① **同组所有帧必须同 ratio**（viewBox 高相同才叠得齐——a4 实测同组帧
//      高完全相同：7-0 组四个帧全是 400.583333，这是「共享画布」能叠上去
//      的前提）。顶层 ratio 必填；帧内可覆盖但必须与顶层**严格相等**，
//      不等抛错——静默取其中一个正是「viewBox 高与设计稿比例漂移」的根因
//      （同 image-card 的 ratio|height 二选一纪律）。
//   ② **frames ≥ 2**（少于 2 张没有「画布 + 滑帧」可分，单帧抛错）。
//      另外一半不变量——**第一帧不透明、其余透明**——是图片属性不是 spec
//      属性，组件不做强校验，由调用方保证；组件能做的兜底是滑帧 section 的
//      背景色默认 transparent（见 SLIDE_BG），让透明 PNG 真的透出画布。
//
// ── 载体选择（复用既有件，不重写）──
//
//   · 画布帧走 `P.svgBgCard`（根 <svg> 自身扛 background-image，单标签零
//     子元素）：2026-11-01 a6 实测过编辑器链路，且零子元素——height:0 壳里
//     放一个自带背景的 svg 最干净，不需要 foreignObject；
//   · 滑帧走 `P.bgImageLayer`（foreignObject + 无子元素 section 背景图）：
//     项目里唯一真机验证过的 svg 内图片路线，classifyImages /
//     replaceImageUrls 早就收 background-image:url()，不用改插件。
//
// ── 为什么滑帧 svg 不写 width 属性 ──
//
// a4 原文 76/76 的 svg 一个 width/height 属性都不写（§2.1）：有 viewBox 而
// 无显式尺寸时，svg 按内在比例定尺——盒宽 = 包含块宽，盒高 = 盒宽 × viewBox
// 高宽比。滑帧在正文流里（不是被微信钳宽的顶层 svg），写 width="677" 会让
// 帧比横滚条宽；不写则帧宽 = 滑帧壳宽 = 横滚条宽，画布与滑帧天然同高
// （a4 Chrome 实测 375px 视口：壳/画布/滑动条/滑帧四者高全是 435.41）。
// 代价：滑帧 svg 没有 width 属性，落在 verify17 的 fluid 宽名单里。
//
// ── 对齐是怎么做到的（a4 §2.5 证据二，Chrome 实测 delta = 0）──
//
//   ① 零高壳 height:0px 让画布不占文档流高度，overflow 默认 visible，图照样
//      画出来（「零高度浮层」的教科书用法）；
//   ② seam（-0.33vw）挂在**零高壳**上：壳被顶上移一个 seam，画布 svg（无
//      margin）的顶边就在壳顶；壳高写死 0px，横滚条（无 margin）的顶边落在
//      壳底 = 壳顶——画布与第一个滑帧天然同 y 同高；
//   ③ 滑帧内部强制 margin-top:0（a4 的 -0vw）：滑帧在 flex 行里左右排，
//      纵向拼缝对它们没有意义（a4 §3.1：-0.33vw 只给顶层块，41 个滑帧
//      一律 -0vw）。
//
//   ★ 为什么 seam 不挂在画布 svg 上（与 a4 原文的唯一结构差别）★
//   a4 把 -0.33vw 挂在画布 svg 与横滚条两处（它的画布 svg 是 inline，margin
//   不参与折叠，两处同值于是同 y）。本项目画布复用 P.svgBgCard——它是
//   display:block，块级子元素的 margin-top 会与零高壳的 top margin **穿壳
//   折叠**：Chrome 实测壳被顶上移一个 seam、画布跟在壳顶，横滚条自己的 seam
//   再叠一个，画布与滑帧错位整整一个 seam（0.33vw）。两个候选修法实测：
//   给壳加 display:flex 挡折叠——flex 把 786 高的画布压成 seam 高（2.97px），
//   否掉；照 a4 手写 inline 画布——能用但放弃 svgBgCard。最终取「seam 挂壳」：
//   壳的 margin 是普通兄弟折叠，画布与横滚条都不带 margin-top，不依赖任何
//   折叠语义，Chrome 实测 delta = 0、画布高 786 不变。拼缝功能不变——壳被
//   顶上移，画布顶边与上一个块重叠 0.33vw（a4 §3.4 的跨渲染器保险）。
//
// ── 两个有意为之的写法（都源于 validate ④ 的判据形态）──
//
//   · 横滚条**不写 width:100%**：块级 section 默认铺满包含块（官方排版
//     skill 的横向滚动组件也只写 overflow-x:scroll），而 validate ④ 的
//     FLEX_BASIS_PERCENT 判据是「style 里同时出现 flex: 与 %」——横滚条带
//     display:flex，再写任何百分比都会误触它；
//   · 滑帧壳用 `flex-shrink:0` 而非 a4 原文的 `flex:none`：两者计算值相同
//     （0 0 auto），但 "flex:" 这个令牌会与 min-width:100% 一起误触同一条
//     判据（它分不清 flex-basis 百分比与 min-width 百分比；它自己的修复
//     建议也正是「用 flex-shrink:0 代替」）。min-width:100% 保留——那是
//     a4 的帧宽机制（已发布文章证明微信收），本项目结构上未实测，见真机缺口。
//
// ── 真机验证缺口 ──
//
//   ① min-width:100% + flex 派帧宽：a4 是已发布文章的证据，但本项目
//     （WECHAT_LIMITS §3.1b）实测过的是 inline-block + 写死像素派，flex 派
//     未在本项目结构上真机验证；
//   ② scroll-snap-align 取 start 而非 a4 原文的 center：a4 §P2 自证「帧宽
//     = 容器宽时两者数学等价」（吸附位都是 i·W），而本项目 drag-carousel
//     2026-10-30 真机结论是 center 会让首帧偏出半帧——取 start 与项目既有
//     组件一致，少引入一个未实测变量；
//   ③ 滑帧 svg 无 width 属性时的表现依赖浏览器的 SVG 内在比例规则
//     （a4 Chrome 实测成立）；微信渲染器是否同样处理未测。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// a4 原参：顶层块的通栏拼缝（视口宽的 0.33%，任何设备上都是「图宽的
// 0.33%」，比例恒定）。**挂在零高壳上**（不挂画布 svg，理由见文件头的
// 「为什么 seam 不挂在画布 svg 上」：svgBgCard 是 display:block，画布的
// margin 会穿壳折叠、把横滚条再多拉一个 seam）。不做成 prop：调用方改这个
// 值就会破坏对齐，而这正是本组件唯一的机制前提。
const SEAM = '-0.33vw';

// 滑帧壳内 section 的占位底色：**透明**。a4 的滑帧是 alpha=0 的透明 PNG
// （只画卡片本体，标题/白底由共享画布提供）；section 的 background-color
// 若是不透明占位色，会把 PNG 的透明区盖掉、画布透不出来——共享画布就废了。
// 画布帧相反：它自己就是不透明底，占位色（默认 #f0f0f0，同其余组件）给
// 「图还没加载出来」的那段时间用。
const SLIDE_BG = 'transparent';

function snapGallery(props) {
  props = props || {};

  // ── 参数校验（两条硬不变量 + 基本形状）──
  const ratio = props.ratio;
  if (typeof ratio !== 'number' || !isFinite(ratio) || ratio <= 0) {
    throw new Error('snap-gallery: ratio 必填且必须是正有限数（高/宽比，' +
      '同组所有帧同它才叠得齐，得到 ' + String(ratio) + '）');
  }
  const frames = props.frames;
  if (!Array.isArray(frames) || frames.length < 2) {
    throw new Error('snap-gallery: frames 至少需要 2 帧（第一帧 = 不透明画布，' +
      '其余 = 透明滑帧；当前 ' + (Array.isArray(frames) ? frames.length : 0) + ' 帧）');
  }

  // 同组一个画布高：round(677 × ratio)。所有帧同它（不变量①已保证），
  // 所以画布与滑帧的 viewBox 高逐字节相同——叠得齐的几何前提。
  const H = Math.round(P.WECHAT_BODY_WIDTH * ratio);

  // 帧内可覆盖 ratio，但必须与顶层相等——viewBox 高不同就叠不齐。允许覆盖
  // 只是为了「每帧自带比例」的 spec 写法；值不等一律抛错，不静默取其一。
  const resolved = frames.map(function (f, i) {
    if (!f || typeof f !== 'object') {
      throw new Error('snap-gallery: 第 ' + (i + 1) + ' 帧必须是 {src} 对象（得到 ' +
        String(f) + '）');
    }
    if (f.src === undefined || f.src === null || f.src === '') {
      throw new Error('snap-gallery: 第 ' + (i + 1) + ' 帧缺 src（共享画布轮播的图片地址）');
    }
    if (f.ratio !== undefined && f.ratio !== null) {
      if (typeof f.ratio !== 'number' || !isFinite(f.ratio) || f.ratio <= 0) {
        throw new Error('snap-gallery: 第 ' + (i + 1) + ' 帧的 ratio 必须是正有限数（得到 ' +
          String(f.ratio) + '）');
      }
      if (f.ratio !== ratio) {
        throw new Error('snap-gallery: 第 ' + (i + 1) + ' 帧的 ratio（' + f.ratio +
          '）与顶层 ratio（' + ratio + '）不一致——同组帧必须同 viewBox 高才叠得齐' +
          '（a4 实测同组帧高完全相同）');
      }
    }
    return f;
  });

  const snap = props.snap !== false;
  const showScrollbar = props.showScrollbar === true;

  // ① 零高壳装画布（第一帧，不透明 PNG → 根 svg background，占文档流高度 0）。
  //    壳**不能加 overflow:hidden**：seam 负 margin 把壳（连同壳顶的画布顶边）
  //    拉出上一个块的底边 1.24px，overflow:hidden 会把画布那一条裁掉（a4 的轮播
  //    画布壳就是裸 height:0，只有最外层文档壳才 overflow:hidden，见 §1.6）。
  //    ★ seam 挂在**壳**上，不挂在画布 svg 上（与 a4 原文的差别，实测决定）★：
  //    svgBgCard 的画布是 display:block，块级子元素的 margin-top 会与零高壳的
  //    top margin **穿壳折叠**（Chrome 实测：壳被顶上移一个 seam、画布跟在壳顶，
  //    横滚条自己的 seam 再叠一个 → 画布与滑帧错位整整一个 seam）。a4 原文不踩
  //    这个坑是因为它的画布 svg 是 inline（margin 不参与折叠）；本项目复用
  //    svgBgCard（display:block），所以把 seam 挪到壳上——壳的 margin 是普通的
  //    兄弟折叠，画布 svg 与横滚条都不带 margin-top，三者顶边天然同 y，不依赖
  //    任何折叠语义。拼缝功能不变：壳被顶上移，画布顶边与上一个块重叠 0.33vw。
  const canvas = P.svgBgCard({
    src: resolved[0].src,
    height: H,
    bg: resolved[0].bg === undefined || resolved[0].bg === null ? T.color.placeholder : resolved[0].bg,
    alt: resolved[0].alt === undefined ? '插图' : resolved[0].alt,
  });

  // ② 横滚条装其余帧，**不带 margin-top**：壳的高度是写死的 0px，横滚条的顶边
  //    落在壳的底边上，而画布 svg 的顶边就在壳顶——两者天然同 y（a4 §2.5 证据二
  //    的同 y 同高由这个结构保证，Chrome 实测 delta = 0）。seam 已在壳上（见上）。
  const stripStyle = [
    'display:flex',
    'overflow-x:scroll',
    'overflow-y:hidden',
    '-webkit-overflow-scrolling:touch',
    snap ? 'scroll-snap-type:x mandatory' : 'scroll-snap-type:none',
    showScrollbar ? '' : 'scrollbar-width:none',
    '-ms-overflow-style:none',
    'line-height:0',
  ].filter(Boolean).join(';');

  // 滑帧壳：a4 原文的 min-width:100.0% + flex:none。flex:none 写成等价的
  // longhand flex-shrink:0（理由见文件头：避开 validate ④ 的 flex+% 判据）。
  const slideShellStyle = [
    'min-width:100%',
    snap ? 'scroll-snap-align:start' : '',
    'flex-shrink:0',
    'line-height:0',
  ].filter(Boolean).join(';');

  // 滑帧 svg：不写 width 属性（a4 §2.1 的内在比例机制，见文件头），内部
  // 强制 margin-top:0（a4 的 -0vw）+ line-height:0（杀掉 inline svg 的
  // baseline 间隙，a4 §2.5 实测：line-height:0 时间隙 0，默认 17px 时 9.75px）。
  const slides = resolved.slice(1).map(function (f) {
    const slideSvg =
      '<svg viewBox="0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + H + '"' +
      ' preserveAspectRatio="xMidYMin slice"' +
      ' role="img"' +
      ' aria-label="' + P.escAttr(f.alt === undefined ? '插图' : f.alt) + '"' +
      ' style="margin-top:0;line-height:0">' +
      P.bgImageLayer({
        src: f.src,
        width: P.WECHAT_BODY_WIDTH,
        height: H,
        bg: f.bg === undefined || f.bg === null ? SLIDE_BG : f.bg,
      }) +
      '</svg>';
    return '<section style="' + slideShellStyle + '">' + slideSvg + '</section>';
  }).join('');

  return '<section style="height:0px;line-height:0;margin-top:' + SEAM + '">' + canvas + '</section>' +
    '<section style="' + stripStyle + '">' + slides + '</section>' +
    P.mpStyleType();
}

module.exports = snapGallery;
