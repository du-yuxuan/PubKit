// 自动轮播（auto-carousel）——无缝循环的自动播放版，兼作「走带」（序列帧自播）。
//
// 微信约束依据（立项调研资料：微信公众号SVG交互实现技术.md）：
//   §五#5 轮播用 animateTransform translate + calcMode="discrete" 精确跳帧；
//         华为双 11 案例即「152 个 animateTransform + 96 个 animate」拼多卡片自动轮播
//   §五#7 无缝循环：一张超宽长图循环 translate 制造无限滑动；组合「无缝图 + 多图连续切换」
//   §三/§六 width="100%" 被忽略；画布 1:1（viewBox 宽 = width = 677，2026-10-30 改）
//
// 与 swipe-gallery 的区别：**带无缝回卷**。values 末尾追加一段回到 "0,0"，
// 于是 N 张图 + 1 个回卷点共 N+1 段，keyTimes 同步取 N+1 段。
// 指示器圆点数仍为 N（回卷点不占一个圆点），dur 与帧动画保持一致。
//
// ── 走带模式（seamless:false，2026-11-01 Task 6 扩权）──
//
// 机制底本两篇案例分析：
//   · a1 大疆 MicMini2S §效果 4「胶片走带自播」（×8）：八个实例全是 **10fps**
//     （dur 1.8s×18 帧 / 2.8s×28 帧 / 4.2s×42 帧…每帧 100ms），`calcmode="discrete"`
//     + values 段数与帧数**严格相等**——段数少一个，最后一帧永远不显示，而且不报错
//     （a1 原文把这条列为「本项目 values/keyTimes 段数必须齐」纪律的正面教材）。
//   · a6 OPPO FindX10 §效果 ③「<image href> 序列帧」：**12fps**（48 帧 / 4.00s），
//     同款「外层 <g> 一条 animateTransform + N 帧横排」架构（a6 §2.4 实测：
//     逐帧采样 getCTM().e，4.6s 内 48 个不同值）。
//
// controller 裁定（六篇横评 P1 表）：走带 = **无交互轮播的特例**，扩本组件、
// 不新开 filmstrip 组件。于是 seamless 成了本组件的第二个形态：
//
//   seamless: true （默认，既有行为零变化）
//     N 张图 + 1 个回卷点 = **N+1 段**；末段回到 "0,0"，`repeatCount="indefinite"`
//     循环到时跳回首帧——观感是「跳回第一帧重播」。用于普通自动轮播。
//
//   seamless: false（a1/a6 走带原样）
//     恰好 **N 段**（= 帧数）；values 末尾即末帧（-(N-1)×677），indefinite
//     循环到时自然归零重播——观感是「播完从头再播」。**没有回卷段**：回卷段会让
//     走带在末帧与首帧之间多插一次跳变，且段数 ≠ 帧数正是 a1 点名的静默失效形态。
//
// perFrame 语义（两种形态共用）：**每帧秒数**。走带按帧率取档：
//   10fps → perFrame: 0.1（a1 八个实例全部）；12fps → perFrame: 0.083（a6 48/4s）。
// dur = 段数 × perFrame（fmtSec 收敛浮点尾差）。
//
// showDots 默认策略（2026-11-01 起）：帧数 ≤ 8 默认画圆点（既有行为），
// **> 8 默认关**——走带 18–42 帧时圆点没有意义（圆点比帧还密，每帧 100ms
// 轮换下圆点只是糊成一片）。显式传值（true/false）永远尊重，可覆盖。
//
// ── 与 a1/a6 走带原文的两处差异（记档，有意不复刻）──
//
//   ① **帧轨道步长**：原文步长 2000（a1 是 viewBox 宽 800 的 2.5 倍、a6 是
//      viewBox 宽 1080 的 1.85 倍）。离散跳帧下
//      步长只影响轨道总长度、不影响观感（每帧靠 translate 把整条轨推到位，
//      视口宽 800 下每帧仍占满视口）。本项目步长 = 帧宽 677（轨道紧贴，
//      第 i 帧 offset = i×677）——画布 1:1 约定（见文件头 §三/§六）下的等价物。
//   ② **外层窗口结构**：原文外层有「卡片底图（根 svg background-image）+
//      inset 视口（foreignObject x=79 y=345 + border-radius:20px）」的窗口结构，
//      走带轨是嵌在视口里的。本项目复刻取**全幅紧贴轨道**（轨即画面，无卡片底图、
//      无 inset 圆角视口）——窗口结构属 P2 锦上添花，记档不复刻。
//      另：原文帧载体是 `<image href>`，本项目用不了（href 被微信禁，见
//      primitives.svgImageFrame 的注释），走 foreignObject + section 背景图。
// ── 逐帧外链（2026-11-13 批次）──
//
// images 的每一项可带可选 `href` / `target`：给了 href 就在该帧的
// foreignObject 内包一层撑满视口的 HTML <a>（P.bgImageLayer 的 href 通道），
// 整帧可点、跳到外链。三条硬约束：
//   · **href 只存在于 foreignObject 内**——插件 sanitizeSVG 会剥 SVG 侧的
//     id/class/href/xlink:*，但 fo 里的 HTML 整棵豁免（与 ghost-links /
//     linkZone 同一条链路，见 primitives.linkZone 的注释）。所以锚点由
//     bgImageLayer 生成在 fo 内部，绝不能在 svg 图层上写 href。
//   · href 必须是**非空字符串**（给了 null/undefined 视为没给；空串/非字符串抛错）。
//   · target 可选，缺省 '_blank'（与 ghost-links/linkZone 同语义）；空串/null
//     则不写 target 属性。
//
// 缺省（images 里不带 href/target）时产物与旧版**逐字节相同**——单测用
// sha256 基线钉住这条不变性。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

function autoCarousel(props) {
  props = props || {};
  const images = props.images || [];
  if (images.length < 2) {
    throw new Error('auto-carousel: 至少需要 2 张图片（当前 ' + images.length + ' 张）');
  }
  const height = props.height || 1000;
  const perFrame = props.perFrame === undefined ? T.motion.pace.carousel : props.perFrame;
  const count = images.length;
  // showDots：不传时按帧数定默认（≤8 画 / >8 关），传了就以传入值为准
  // （`!== false` 保持既有语义：显式 true 画、显式 false 不画）。
  const showDots = props.showDots === undefined ? count <= 8 : props.showDots !== false;
  const dotColor = props.dotColor === undefined ? T.color.media : props.dotColor;
  // seamless：默认 true = 既有 N+1 段无缝回卷；false = 走带（N 段，末帧即末段）。
  const seamless = props.seamless !== false;

  // seamless 时 N 张图 + 1 个回卷点 = N+1 段，最后一段回到 0,0 实现无缝循环；
  // 走带时恰好 N 段，values 末尾即末帧，循环到时自然归零重播。
  const total = seamless ? count + 1 : count;
  const values = [];
  const keyTimes = [];
  for (let i = 0; i < total; i++) {
    // i === count 的迭代只在 seamless（total = count+1）时出现，即回卷段；
    // 走带 total = count，i 永远到不了 count，末段自然留在末帧。
    values.push((i === count ? 0 : -i * P.WECHAT_BODY_WIDTH) + ',0');
    keyTimes.push(String(Math.round((i / total) * 1e6) / 1e6));
  }
  const dur = P.fmtSec(total * perFrame);

  // 帧：<foreignObject> + HTML <img>，外面套 <g> 承载平移动画。
  //
  // 2026-10 真机教训（两条，都由同一根因引起）：
  //   · SVG 图形上的 CSS background-image —— **连 Chrome 都不渲染**（中心像素 = 黑），
  //     真机表现是「图整块消失」；
  //   · <img> 不包 <span leaf=""> —— 微信正文是 ProseMirror，只承认 leaf span
  //     承载行内内容，不包的 <img> 会被踢出定位容器、各自成为独立块，
  //     横向排布塌成竖排（真机：13 张图竖着排一条）。
  //
  // 所以图片只能走 <img>，且必须带 leaf 包裹；<image href> 虽能渲染但 href 被微信禁。
  //
  // 每帧一个 <g>，用 transform:translate(i*677) 把第 i 帧挪到自己的位置；
  // 整体平移动画加在**外层 <g>** 上（animateTransform 作用于自己的父元素）。
  const frames = images.map(function (im, i) {
    // 逐帧外链校验：href 给了就必须是非空字符串；target 缺省 '_blank'。
    // null/undefined 一律视为「这一帧没有链接」，产物走旧路径（逐字节不变）。
    let href;
    if (im.href !== undefined && im.href !== null) {
      if (typeof im.href !== 'string' || !im.href.trim()) {
        throw new Error('auto-carousel: 第 ' + (i + 1) +
          ' 张图的 href 必须是非空字符串（当前 ' + JSON.stringify(im.href) + '）');
      }
      href = im.href;
    }
    if (im.target !== undefined && im.target !== null && typeof im.target !== 'string') {
      throw new Error('auto-carousel: 第 ' + (i + 1) +
        ' 张图的 target 必须是字符串（当前 ' + JSON.stringify(im.target) + '）');
    }
    const target = href === undefined ? undefined
      : (im.target === undefined ? '_blank' : im.target);
    return P.svgImageFrame({
      src: im.src,
      alt: im.alt || '',
      bg: im.bg,
      width: P.WECHAT_BODY_WIDTH,
      height: height,
      offset: i * P.WECHAT_BODY_WIDTH,
      href: href,
      target: target,
    });
  }).join('');

  // 圆点只覆盖 N 张图，不覆盖回卷点，因此自己按 count 现算 keyTimes（N 段）。
  // 走带（seamless:false）时圆点若开着，N 段 keyTimes 与 N 段 values 严格对齐，
  // 第 i 个圆点恰好独占第 i 帧；>8 帧默认不画（见文件头 showDots 策略）。
  const dots = showDots ? P.indicatorDots({
    count: count,
    dur: dur,
    cy: height - 40,
    color: dotColor,
  }) : '';

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    // width 用 677（微信正文容器宽）而不是 750：
    // 写 750 会让微信的「内容结构检测」判「存在溢出问题 / 居中布局不一致」。
    // viewBox 宽跟着也写 677（画布 1:1）——微信对 foreignObject 里的 HTML
    // 不走 viewBox 缩放，viewBox 写 750 会让内容比容器宽出 10.8%。
    //
    // height 直接写坐标系数值（画布 1:1，没有缩放）。
    width: P.WECHAT_BODY_WIDTH,
    preserveAspectRatio: 'xMidYMin slice',
    children: '<g>' +
      P.smilAnimateTransform({
        type: 'translate',
        values: values.join('; '),
        keyTimes: keyTimes.join(';'),
        calcMode: 'discrete',
        dur: dur,
        repeatCount: 'indefinite',
        fill: 'freeze',
      }) +
      frames +
      '</g>' + dots,
  });

  return svg + P.mpStyleType();
}

module.exports = autoCarousel;
