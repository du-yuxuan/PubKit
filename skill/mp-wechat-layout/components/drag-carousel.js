// 左右滑动图册（drag-carousel）—— 真正的**手指拖拽**，不是模拟。
//
// 为什么这个组件不用 SMIL：
//   微信禁的是 <script>，不是所有交互。手指拖拽靠的是浏览器**原生的横向滚动**，
//   纯 CSS 就能做到，不需要 JS，也不需要 SMIL 动画。
//
//   之前把「禁 JS」错误地推断成「没有 touch drag」，是能力判断错误。
//   原生滚动由浏览器合成线程处理，在微信 X5 / WKWebView 里同样工作。
//
// ── 结构：严格照微信官方排版 skill 的横向滚动组件写法 ──
//
// 参考 gzh-design skill（references/theme-moyu-green.md §横向滚动组件，
// scripts/validate_gzh_html.py 是它的确定性校验器）：
//
//   <section style="overflow-x:scroll;-webkit-overflow-scrolling:touch;
//                  white-space:nowrap;padding-bottom:8px;">
//     <section style="display:inline-block;white-space:normal;
//                     vertical-align:top;width:110px;...">
//   </section>
//
// 那个 skill 列出的微信限制（校验器里的 ERROR 级规则）：
//   ❌ float 不被支持          → 不能用 float 排布
//   ❌ position:absolute 不支持 → 不能靠绝对定位排布
//   ❌ <div> 会被改写          → 只能用 <section>
//   ❌ display:grid 不被支持
//   ✅ display:flex（有限支持）
//
// 2026-10 真机反馈「横向滑动失效、图片竖排」的教训：
//
//   第一版：display:flex + 每帧 flex:0 0 33.3333%（flex-basis 用百分比）
//     → 若微信丢弃 flex-basis 百分比，每帧宽度塌陷，退化成块级堆叠 = 竖排。
//   第二版（错）：改用 float:left —— float 恰恰是微信**明确不支持**的，
//     等于把问题换了个形式。
//   第三版（当前）：照官方组件的写法来 ——
//     · 每帧 display:inline-block + **写死像素 width**（不依赖百分比、不依赖
//       flex-basis 百分比 → 微信丢弃任何一条都不会让帧宽塌陷）
//     · white-space:nowrap 放在**外层滚动容器**上（官方写法如此；
//       放在轨道上无效，因为轨道不是产生换行的上下文）
//     · 每帧 white-space:normal（帧内文字自己换行，不受 nowrap 影响）
//     · 不用 float、不用 flex-basis 百分比、不用 position
//
// 实现要点：
//   1. 外层 section 开 `overflow-x: scroll` —— 横向滚动容器
//   2. `scroll-snap-type: x mandatory` —— 松手后吸附到最近一帧，不会停在半张图上
//   3. 每帧 `display:inline-block` + 写死宽度，横向排开
//   4. `-webkit-overflow-scrolling: touch` —— 老 iOS 上的惯性滚动
//
// ── 两个扩权 prop（2026-11-02 批次 P2，默认全关 = 既有产物零变化）──
//
//   · `snapStop: true`（默认 `false`）——a1（大疆 MicMini2S）的 scroll-snap 细节：
//     吸附到位后**禁止连滑多帧**（外层容器 style 加 `scroll-snap-stop:always`）。
//     关着就是既有行为：一次惯性可以一路带过多帧。
//   · `seamFix: '-1px'`（默认 `null`）——a2（大疆珠峰二十年）的 32 处 -1px 拼缝
//     手法：负 margin 消灭图间白缝，外层容器 style 加 `margin-top:{seamFix}`。
//     语义同 image-card 的 `seam`（同挂最外层参与 HTML 盒模型的元素），这里补给
//     正文流轮播。默认关 = 外层容器无 margin-top，与既有产物逐字节相同。
//
// ── 方向 / 多帧 / 预感应（2026-11-13 批次）──
//
// 三个新 prop 默认全关（horizontal / 1 / 0）——默认产物与旧版**逐字节相同**，
// 既有调用方与单测回归网不受影响。
//
//   · `direction: 'horizontal' | 'vertical'`（默认 horizontal）
//     纵向模式把外层容器变成固定视口高 `height` px 的竖向滚动条，每帧
//     `display:block;width:100%;height:{height}px;scroll-snap-align:start`，
//     图片 `width:100%;height:100%;object-fit:cover`。纵向**必须**显式给
//     `height`（视口高）——缺了它没法定义「一屏一帧」，组件抛错。
//   · `framesPerView: 1–4`（默认 1，仅横向）
//     一屏并排几帧。帧宽 = `(100 - peek) / framesPerView` 百分比，**纯百分比**，
//     不引入 flex-basis/calc（见文件头：inline-block + 百分比宽是唯一验证过的路径）。
//   · `peek: 0–80`（默认 0，仅横向）
//     一屏给「下一帧」露出百分之几的容器宽，制造预感应（下一张图探出一点）。
//     帧宽 = `(100 - peek) / framesPerView`，所以 peek 与 framesPerView 同时给时
//     是「先按帧数均分，再从总量里留出 peek」。
//
// 纵向 + framesPerView>1 / peek>0 一律抛错：纵向一屏一帧，并排与「露出下一帧」
// 都没有语义。抛错而不是静默忽略——静默忽略会让调用方以为参数生效了。
//
// 微信兼容性注意：
//   - 宽度写死像素：白名单明确 `width="100%"` 会被忽略（见 WECHAT_LIMITS §3.1），
//     所以每帧宽度必须是一个确定的像素值。微信正文宽度是恒定的
//     （gzh-design 用 677px 基准；SVG 画布现在也是 677），故 frameWidth 默认 677。
//   - 滚动条用 `::-webkit-scrollbar{display:none}` 藏掉，但微信会剥离 <style>，
//     所以这里改用 `scrollbar-width:none` 内联；X5 上仍可能露出细条，属已知限制
//   - 横向滑动容易误触整页拖动，所以热区只覆盖图册自身高度
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

function dragCarousel(props) {
  props = props || {};
  const images = props.images || [];
  if (images.length < 2) {
    throw new Error('drag-carousel: 至少需要 2 张图片（当前 ' + images.length + ' 张）');
  }

  // ── 方向与多帧/预感应参数（默认 horizontal / 1 / 0）──
  const direction = props.direction === undefined ? 'horizontal' : props.direction;
  if (direction !== 'horizontal' && direction !== 'vertical') {
    throw new Error('drag-carousel: direction 只支持 "horizontal" / "vertical"（当前 ' +
      JSON.stringify(props.direction) + '）');
  }
  const framesPerView = props.framesPerView === undefined ? 1 : props.framesPerView;
  if (!(typeof framesPerView === 'number' && isFinite(framesPerView) &&
    Math.floor(framesPerView) === framesPerView && framesPerView >= 1 && framesPerView <= 4)) {
    throw new Error('drag-carousel: framesPerView 必须是 1–4 的整数（当前 ' +
      JSON.stringify(props.framesPerView) + '）');
  }
  const peek = props.peek === undefined ? 0 : props.peek;
  if (!(typeof peek === 'number' && isFinite(peek) && peek >= 0 && peek <= 80)) {
    throw new Error('drag-carousel: peek 必须是 0–80 的数值（容器宽百分比，当前 ' +
      JSON.stringify(props.peek) + '）');
  }
  if (direction === 'vertical' && framesPerView > 1) {
    throw new Error('drag-carousel: 纵向模式不支持 framesPerView > 1（当前 ' + framesPerView +
      '）——纵向一屏一帧，多帧并排没有意义');
  }
  if (direction === 'vertical' && peek > 0) {
    throw new Error('drag-carousel: 纵向模式不支持 peek（当前 ' + peek +
      '）——peek 是横向「露出下一帧」的容器宽百分比');
  }

  // height：横向沿用旧默认 500（响应式布局下帧高由图片比例决定）；
  // 纵向是**固定视口高**，必须显式给，缺省/非法一律抛错（见上方注释）。
  let height;
  if (direction === 'vertical') {
    if (props.height === undefined || props.height === null || props.height === '') {
      throw new Error('drag-carousel: 纵向模式必须给 height（视口高度 px，纵向一屏一帧）');
    }
    if (!(typeof props.height === 'number' && isFinite(props.height) && props.height > 0)) {
      throw new Error('drag-carousel: 纵向模式的 height 必须是有限正数（当前 ' +
        JSON.stringify(props.height) + '）');
    }
    height = props.height;
  } else {
    height = props.height || 500;   // 兼容保留：响应式布局下帧高由图片比例决定
  }
  const snap = props.snap !== false;       // 默认吸附；关掉就是自由滚动
  const showScrollbar = props.showScrollbar === true;
  // snapStop（默认 false，a1 实测）：scroll-snap 细节——松手吸附之后**禁止连续
  //   滑过多帧**。默认关 = 既有行为（连滑可以，惯性一路带过去）。
  // seamFix（默认 null，a2 的 32 处 -1px 拼缝手法）：负 margin 拼缝，传值（如
  //   '-1px'）时给外层容器加 margin-top，把图间那 1px 白缝吃掉。默认关 = 既有
  //   行为（无 margin-top）。语义同 image-card 的 seam prop，这里补给正文流轮播。
  const snapStop = props.snapStop === true;
  const seamFix = props.seamFix === undefined || props.seamFix === null ? null : props.seamFix;
  const count = images.length;

  // 每帧宽度：**百分比，不写死像素**（2026-10-31 真机反馈「图片只能看到一半」）。
  //
  // 旧写法帧宽写死 677px，依据是「微信正文宽度恒定 677」——**这个前提在手机上
  // 是错的**：微信的正文框只有 ~432px（设备相关），而 HTML 内容不会被钳到
  // 框宽（svg 才会），677px 的帧原样渲染后被设备右缘裁掉，用户看到每张图
  // 只剩左边一半多一点（真机截图实测：图块高 1220 设备像素 = 500 CSS px 原样
  // 渲染，宽却被裁）。
  //
  // 现行：外层容器 width:100%（= 正文框宽，设备自适应），每帧 width:100%
  // （= 容器宽 = 一屏一帧），图片 width:100%;height:auto（按自身比例）。
  // 三级百分比链全部落在正文框上，任何设备都是「一帧铺满一屏」。
  //
  // 多帧/预感应沿用同一条链：帧宽 = (100 - peek) / framesPerView **百分比**，
  // 不引入 flex-basis / calc——inline-block + 百分比宽是唯一验证过的路径。
  // 默认 framesPerView=1、peek=0 时恰好是 100%，产物与旧版逐字节相同。
  //
  // 曾经的 `max-width:none !important` 一并去掉——它正是把容器撑回 677px、
  // 导致被裁的元凶（同类项目那个坑的场景是「容器被钳后帧比容器宽」，
  // 现在帧宽 = 容器宽，不存在这个问题）。
  const framePct = direction === 'vertical'
    ? 100
    : (100 - peek) / framesPerView;
  const frameWidth = String(Math.round(framePct * 1e6) / 1e6) + '%';

  // 外层滚动容器。
  //
  // white-space:nowrap 放在**这里**（官方写法）：它是产生「不换行」的上下文，
  // 里面的 inline-block 帧才会排成一行。放在轨道上无效——轨道不是行内格式化
  // 上下文的直接父级（真机竖排的第二个原因）。
  //
  // 纵向模式换一套声明：固定视口高 height、竖向滚动、横向隐藏、恢复 normal
  // 换行（帧是 block，不需要 nowrap）、scroll-snap-type:y。
  const outerStyle = direction === 'vertical'
    ? [
      'display:block',
      'overflow-y:scroll',
      'overflow-x:hidden',
      '-webkit-overflow-scrolling:touch',
      'white-space:normal',
      snap ? 'scroll-snap-type:y mandatory' : 'scroll-snap-type:none',
      snapStop ? 'scroll-snap-stop:always' : '',
      showScrollbar ? '' : 'scrollbar-width:none',
      '-ms-overflow-style:none',
      'line-height:0',
      'width:100%',
      'height:' + height + 'px',
      seamFix ? 'margin-top:' + seamFix : '',
    ].filter(Boolean).join(';')
    : [
      'display:block',
      'overflow-x:scroll',
      'overflow-y:hidden',
      '-webkit-overflow-scrolling:touch',
      'white-space:nowrap',
      snap ? 'scroll-snap-type:x mandatory' : 'scroll-snap-type:none',
      snapStop ? 'scroll-snap-stop:always' : '',
      showScrollbar ? '' : 'scrollbar-width:none',
      '-ms-overflow-style:none',
      'line-height:0',
      // 宽度 = 正文框宽（设备自适应）。帧比它宽 → 溢出 → 横向滚动。
      'width:100%',
      // seamFix：负 margin 拼缝挂在**外层容器**上（a2 手法，默认关=无此行）。
      seamFix ? 'margin-top:' + seamFix : '',
    ].filter(Boolean).join(';');

  // 每帧：inline-block + 百分比宽。
  //
  // 不用 float（微信明确不支持）、不用 flex-basis 百分比（微信可能丢弃 →
  // 帧宽塌陷 → 竖排）。inline-block 是 CSS2 级别能力，微信支持没有缺口。
  //
  // ★ scroll-snap-align 必须用 start，不能用 center ★（2026-10-30 真机反馈）
  // center 让「帧中心对齐视口中心」。微信正文容器两侧有内边距，视口中心
  // 与帧中心算不到一块儿，吸附后第一帧会偏出半帧——画面左侧露出下一帧的
  // 一条边（用户看到的就是「首帧窄了一条」）。start 让每帧**左边缘**对齐
  // 容器左边缘，与「帧宽 = 容器宽」的前提自洽。
  //
  // 纵向模式：帧是 block（竖向堆叠由文档流完成）、固定 height px、图片
  // object-fit:cover 铺满一屏；scroll-snap-align:start 让每帧顶边对齐视口顶边。
  const slideStyle = direction === 'vertical'
    ? [
      'display:block',
      'white-space:normal',
      'width:100%',
      'height:' + height + 'px',
      snap ? 'scroll-snap-align:start' : '',
      'line-height:0',
    ].filter(Boolean).join(';')
    : [
      'display:inline-block',
      'vertical-align:top',
      'white-space:normal',       // 帧内文字自己换行，不受外层 nowrap 影响
      'width:' + frameWidth,
      snap ? 'scroll-snap-align:start' : '',
      'line-height:0',
    ].filter(Boolean).join(';');

  const slides = images.map(function (im) {
    // 图片用 HTML <img>，**不要**用 SVG 图形 + CSS background-image。
    //
    // 2026-10 真机教训（像素级证据）：
    //   <rect>/<svg> 等 SVG 图形上的 CSS background-image —— **连 Chrome 都不渲染**
    //   （截图采样中心像素 = (0,0,0) 黑），微信更不会。图片会整块消失。
    //   HTML <img> —— 正常渲染（红）。
    //   SVG <image href> —— 正常渲染，但 href 被微信禁。
    //
    // 所以唯一可用的是 HTML <img>。它不依赖 SVG 图层能力，
    // 横向排列交给 HTML 自己的 inline-block + nowrap。
    //
    // <img> 的三个必须项：
    //   1. src 必须是**已上传到素材库**的地址（插件会先上传再替换，见 WECHAT_LIMITS §3.7）；
    //   2. 占位底色 —— 图没加载出来时不能是透明的，否则用户看到一块空白；
    //   3. **必须包在 <span leaf=""> 里** —— 微信正文是 ProseMirror，
    //      只承认 leaf span 承载行内内容。不包的话 <img> 会被踢出滚动容器、
    //      各自成为独立块，横向排布立刻塌成竖排（真机：13 张图竖着排一条）。
    //   4. **width:100%;height:auto** —— 百分比链的终点：图铺满帧、高度按
    //      自身比例（2026-10-31，写死像素宽会被设备右缘裁掉一半）。
    //      纵向模式换成 width:100%;height:100%;object-fit:cover（帧高固定）。
    const imgOpts = {
      src: im.src,
      alt: im.alt || '',
      width: '100%',
      style: 'background-color:' + (im.bg || T.color.placeholder) +
        (direction === 'vertical' ? ';object-fit:cover' : ''),
    };
    if (direction === 'vertical') imgOpts.height = '100%';
    return '<section style="' + slideStyle + '">' +
      P.leafImg(imgOpts) +
      '</section>';
  }).join('');

  return '<section style="' + outerStyle + '">' +
    slides +
    '</section>' + P.mpStyleType();
}

module.exports = dragCarousel;
