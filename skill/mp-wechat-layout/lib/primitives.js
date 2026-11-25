// 微信 SVG 排版原子构造器。
// 每个函数都返回纯字符串（无 DOM 依赖），所有属性值都经 HTML 转义，便于安全地拼进文章页。
// 不引入任何外部依赖；属性值里若出现单引号/双引号/&/</> 都会被转义，避免破坏外层标签。
'use strict';

const T = require('./tokens.js');

// 秒数格式化。N*perFrame 这类算术会产出 3.5999999999999996 这样的浮点尾差，
// 直接写进 dur 属性可能让 SMIL 解析失败。这里统一收敛到 6 位小数并去掉尾零。
// 兼容两种输入：数值（1.2）与已带 s 后缀的字符串（'1.2s'）——组件之间互传 dur 时
// 两种形态都会出现，拒绝其中一种会让调用方必须记得先剥离后缀，容易漏。
function fmtSec(v) {
  if (typeof v === 'string' && /^-?[\d.]+s$/i.test(v.trim())) v = v.trim().slice(0, -1);
  const n = Number(v);
  if (!isFinite(n)) throw new Error('primitives: dur 必须是有限数值，得到 ' + v);
  return String(Math.round(n * 1e6) / 1e6) + 's';
}

// keyTimes 分段。count 段而非 count+1 段：discrete 下值 j 作用于
// [keyTimes[j], keyTimes[j+1])，最后一段落在 t=1 处没有区间可占，多出来反而错位。
function keyTimesFor(count) {
  if (!(count >= 1)) throw new Error('primitives: keyTimesFor 的 count 必须 >= 1');
  const segs = [];
  for (let i = 0; i < count; i++) segs.push(String(Math.round((i / count) * 1e6) / 1e6));
  return segs.join(';');
}

function escAttr(v) {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function escText(v) {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// 仅把「有值」的属性拼进标签，跳过 undefined / null / 空串，保持产物干净。
function buildAttrs(obj) {
  const out = [];
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v === undefined || v === null || v === '') continue;
    out.push(k + '="' + escAttr(v) + '"');
  }
  return out.join(' ');
}

// 顶层/嵌套 svg 容器。
//
// **viewBox 可选，不传就没有**（2026-10-31 起）。
//
// ── 为什么 viewBox 从「必备」变成「可选」──
//
// 带 viewBox 的 svg 自带一个缩放比：preserveAspectRatio 的 meet 取
// min(宽比, 高比)、slice 取 max(宽比, 高比)。**微信不认 slice**，按默认
// meet 渲染（2026-10-31 真机反馈「初始太小，展开后变大」：折叠态缩放比
// 158/418 ≈ 0.38，展开态才回到 1.0，数值与 meet 逐位吻合）。
//
// 对**高度会动画**的 svg（reveal / nested-reveal），没有任何固定 viewBox
// 能同时在 meet 与 slice 下保持缩放比恒定：viewBox 高取折叠高 → slice 把
// 内容放大 2.65 倍；取展开高 → meet 把折叠态缩小到 0.38。两条路都堵死。
//
// 唯一对三种渲染模型（meet / slice / 微信「foreignObject HTML 按 CSS px
// 渲染」）都 1:1 的结构是**不写 viewBox**：用户单位直接等于 CSS px，
// 没有任何缩放路径。调研 §五#2 引用的博客园真实案例（svg 只写
// width/height）证明这个结构在微信里可用。
//
// 静态高度的 svg（轮播等）照旧传 viewBox——但 **height 属性不传**
// （2026-10-31 真机反馈「轮播的图片过大」）：微信把 svg 盒钳到正文框宽
// （~432px）时**不缩 height 属性**，写了 height:560 盒子就是 432×560，
// 比按比例应有的 432×357 高出一截，背景图被 cover 裁放大 → 图过大。
// 不写 height，盒子高度按 viewBox 比例随宽度等比缩放，内容刚好铺满。
// 只有 height 会被动画拉高的 svg（reveal / nested-reveal）才传 height。
//
// preserveAspectRatio 只在有 viewBox 时才有意义；纯背景图载体应传
// 'xMidYMid slice'，否则 viewBox 会被拉伸到容器宽度，横向变形。
function svg(opts) {
  opts = opts || {};
  const attrs = buildAttrs({
    viewBox: opts.viewBox,
    width: opts.width,
    height: opts.height,
    style: opts.style,
    preserveAspectRatio: opts.preserveAspectRatio,
  });
  return '<svg' + (attrs ? ' ' + attrs : '') + '>' + (opts.children || '') + '</svg>';
}

// 微信正文容器的 CSS px 宽度。
//
// 画布与 width 属性都用这个值（viewBox 宽 = width = 677，1:1）：
// 微信对 foreignObject 里的 HTML 不走 viewBox 缩放，画布与 width 不一致
// 就会自带缩放比、内容宽出容器一截（见 svg() 的注释）。
// 正文流里的纯 HTML 也用这个值（drag-carousel 的每帧宽）。
//
// 取值来自 design token（T.article.canvas）——画布宽是文章级精度常量，
// 改它要走 token 而不是改这里的字面量。导出名保持不变（现有引用点不破）。
const WECHAT_BODY_WIDTH = T.article.canvas;

// 多段 keySplines 的唯一生成方式：把**一条**曲线复制成 n 条。
//
// SMIL 要求 keySplines 段数 = values 段数 − 1，少一条整条动画被浏览器
// 静默丢弃（比 <animate> 更严）。组件里手写 'a;b;c;a;b;c' 这种串是
// 手抄出来的，早晚会与 values 段数漂移——统一走这个 helper。
//
// 参数：
//   pair  一条 keySpline（如 T.motion.curve.inOut）
//   n     段数（= values 段数 − 1）
function splines(pair, n) {
  return Array(n).fill(pair).join(';');
}

// SVG 帧：承载一张图片。
//
// background-image 渲染边界（2026-11-01 修正，432px Chrome 实测：
// a1 279 处 / a2 33 处 / a5 8 处 / a6 37 处，a6 另有像素级采样证据）：
//
//   写法                                    渲染结果
//   ─────────────────────────────────────────────────────────
//   根 <svg> 元素 + CSS background-image           ✅ 正常 —— replaced element，参与 HTML 盒模型
//   SVG 图形子元素（<rect>/<circle>/<path>）
//     + CSS background-image                       ❌ (0,0,0) 黑 —— 无盒，计算样式有值但不绘制
//   HTML <img>                                          ✅ 正常
//   SVG <image href>                                    ✅ 正常，但 href 被微信禁
//
// 旧注释曾把上面两行合并成一行、断言「SVG 图形（<rect>/<svg>）+ CSS
// background-image **连 Chrome 都不渲染**」——**把根 <svg> 一起误伤，已作废**。
// 真实边界在盒模型：根 <svg> 是 replaced element，参与 HTML 盒模型，
// background-image 落在它自己的盒上，正常绘制；SVG 图形子元素没有盒，
// background-image 无处可画。
//
// 但「**图形子元素**不渲染」这条教训依旧成立，而且正是本函数必须写
// fill / background-color 占位的原因：imageRect 产出的就是 <rect> 这种图形子元素，
// 在它上面写 background-image 不会画出来——计算样式里 backgroundImage 有值
// （看着完全正常），实际不绘制，真机表现是「面板显示已上传，编辑器里图整块消失」。
// 2026-10 那条像素级真机结论只对图形子元素有效，别外推到根 <svg>。
//
// 参数：
//   x, y, width, height  显式像素坐标（微信忽略百分比宽高）
//   src                图片地址
//   bg                 占位底色（图片没加载时不能是透明的）
function imageRect(opts) {  opts = opts || {};
  const style = [
    'fill:' + (opts.bg || T.color.placeholder),
    'background-color:' + (opts.bg || T.color.placeholder),
  ].join(';');
  return '<rect x="' + (opts.x || 0) + '" y="' + (opts.y || 0) + '"' +
    ' width="' + (opts.width || WECHAT_BODY_WIDTH) + '" height="' + (opts.height || 1000) + '"' +
    ' style="' + style + '"></rect>';
}

// 「纯图卡」：**根 <svg> 元素**自己扛 background-image，单标签、无子元素。
//
// 与 bgImageLayer 的分工：两者都是「载体元素自身 + CSS background-image」
// （都不把背景图放在 SVG 图形子元素上——rect/circle 没有盒，background-image
// 无处可画，见 imageRect 上方的渲染边界表），差别只在载体是谁：
//   bgImageLayer   foreignObject 里的 HTML <section>（HTML 盒，'fo' carrier）
//   svgBgCard      根 <svg> 自身（replaced element，参与 HTML 盒模型，'svg' carrier）
//
// 为什么根 svg 这条路能过编辑器（a6 实测，2026-11-01）：
//   ① 根 svg 自己也会被 scrubBannedAttrs scrub（content.js:867 显式补的——
//      querySelectorAll 不含根自身），但 `style` 不在 SVG_BANNED_ATTRS
//      （id/class/defs/href/xlink:href，content.js:696），且 url 去引号改写与
//      outline 补齐的循环只覆盖后代（querySelectorAll('*')，content.js:873-894）
//      ——所以根 svg 的 style 确实不动，background-image 不会被剥；
//   ② classifyImages / replaceBgImageUrls 是全局正则，天然覆盖 style 里的
//      url()，上传后自动替换成 mmbiz 地址。
//
// 两条硬前提（漏任一条，编辑器里就出问题）：
//   · url() **不带引号**——sanitizeSVG 会把带引号的 url 改写掉，先给不带引号的形态；
//   · 手写 **outline:none**——sanitizeSVG 的 outline 补只作用于后代
//     （querySelectorAll('*')），根 svg 自身收不到，Android 点击后会画焦点框。
//
// 不走 P.svg：它的 buildAttrs 入参里没有 role/aria-label，塞不进去。
// preserveAspectRatio 取 xMidYMin slice（批次全局约束：顶对齐裁切，
// 配 seam 负 margin 拼缝叠卡时各卡裁切基准一致）。
//
// 参数：
//   src          图片地址（必填，空抛错；过 escAttr 转义）
//   height       viewBox 高（必填，由调用方按尺寸契约算好——这里不设默认，
//                静默默认正是「viewBox 高与设计稿比例漂移」的根因）
//   bg           占位底色，默认 #f0f0f0（图片没加载时不能是透明的）
//   alt          无障碍标签，默认 '插图'（配 role="img" + aria-label）
//   seam         负 margin 拼缝（如 '-0.33vw'），非空时在 style 末尾追加 margin-top，默认 null
//   extraStyle   调用方额外 style，非空时再追加在最后
function svgBgCard(opts) {
  opts = opts || {};
  if (opts.src === undefined || opts.src === null || opts.src === '') {
    throw new Error('primitives: svgBgCard 必须给 src（根 svg 背景图卡的图片地址）');
  }
  if (opts.height === undefined || opts.height === null || opts.height === '') {
    throw new Error('primitives: svgBgCard 必须给 height（viewBox 高，调用方算好）');
  }
  // style 串按契约顺序拼，seam/extraStyle 非空才追加。
  // src 在这里显式过 escAttr——**不能把拼好的 style 再交给 buildAttrs**：
  // 那会把已转义的 &amp; 二次转义成 &amp;amp;，url 就断了。
  const style = [
    'display:block',
    'outline:none',
    'background-image:url(' + escAttr(opts.src) + ')',
    'background-size:cover',
    'background-position:center',
    'background-repeat:no-repeat',
    'background-color:' + (opts.bg || T.color.placeholder),
  ]
    .concat(opts.seam ? ['margin-top:' + opts.seam] : [])
    .concat(opts.extraStyle ? [opts.extraStyle] : [])
    .join(';');
  const attrs = buildAttrs({
    viewBox: '0 0 ' + WECHAT_BODY_WIDTH + ' ' + opts.height,
    width: WECHAT_BODY_WIDTH,
    preserveAspectRatio: 'xMidYMin slice',
    role: 'img',
    'aria-label': opts.alt || '插图',
  });
  return '<svg' + (attrs ? ' ' + attrs : '') + ' style="' + style + '"></svg>';
}

// 「HTML 内容 + SVG 矩形遮盖」——微信里**唯一可靠**的错层覆盖写法。
//
// 结构（来自调研 §十引用的真实案例「SVG 点击显示答案」，博客园）：
//
//   <section style="height:180px;overflow:hidden">…被遮住的内容…</section>
//   <center>
//     <svg width="100%" height="200" style="margin-top:-180px">
//       <rect width="100%" height="200" style="fill:#fefefe">
//         <animate attributeName="opacity" begin="click" from="1" to="0" fill="freeze"/>
//       </rect>
//     </svg>
//   </center>
//
// 为什么是这个结构（踩过两轮弯路才定下来）：
//
//   ① 内容**不能**放进 <foreignObject>——微信把 foreignObject 里的 HTML
//      **提到 SVG 图层之外按正文流渲染**，于是 SVG 的 <rect> 遮不住它，
//      <g> 的 opacity 动画也管不到它。真机现象：点不动、一打开全部显示。
//   ② 内容**也不宜**写成纯 SVG <text>——SVG 文本没有富排版，
//      且微信对 <text> 的度量与 <g> 变换的支持都不确定。
//
// 正确的分工是：**内容用 HTML 写正常排版，SVG 只提供一个矩形当遮盖层**，
// 两者在正文流里靠**负边距**错开——
//
//   - 白名单只禁 `margin-left` 负值（shared/wechat-limits.json），
//     `margin-top` 负值未被禁，案例就是这么做的；
//   - 负边距写在**外层包裹元素**上（这里用 <center>），不写在 svg 上。
//
// 参数：
//   contentHtml  被遮盖的内容（HTML，正文流里的正常排版）
//   height       整块高度（px）——内容区与遮罩层共用
//   coverLines   遮罩层上的文字（每行一句，走 SVG <text>；可省略）
//   coverColor   遮罩文字颜色
//   coverSize    遮罩文字字号
//   fill         遮罩矩形填充色
//   anim         遮罩层 <g> 内的动画片段（由调用方给，含 begin="click"）
//   wrapperTag   外层包裹标签，默认 center（正文流里的零高容器）
function overlayCard(opts) {
  opts = opts || {};
  const height = opts.height || 200;
  const fill = opts.fill || T.color.paper.surface;
  const wrapperTag = opts.wrapperTag || 'center';

  // 内容区：固定高度 + overflow hidden，文字排在这里。
  const content =
    '<section style="height:' + height + 'px;overflow:hidden;text-align:center;' +
    'box-sizing:border-box;padding:10px;border-width:1px;border-style:solid;' +
    'border-color:' + T.color.line + '">' +
    (opts.contentHtml || '') +
    '</section>';

  // 遮罩层：SVG 里一个 <g> 装着「矩形 + 文字 + 动画」。
  //
  // 动画必须挂在 <g> 上（不是 <rect> 上）：<animate> 作用于**自己的父元素**，
  // 挂到 <g> 上才能让矩形与文字一起淡出/收起。
  //
  // 点击归属：动画的父元素是 <g>，而点击落在 <g> 的子节点（矩形）上，
  // 事件沿祖先链冒泡到 <g>，命中该动画。SMIL 的 begin="click" 只认祖先链——
  // 兄弟元素的动画不会被触发，所以矩形与动画必须同处一个 <g>。
  let maskInner = '<rect x="0" y="0" width="' + WECHAT_BODY_WIDTH + '" height="' + height +
    '" style="fill:' + fill + '"></rect>';

  if (opts.coverLines && opts.coverLines.length) {
    const size = opts.coverSize || T.type.title.size;
    const lineHeight = Math.round(size * 1.7);
    const blockH = opts.coverLines.length * lineHeight;
    const firstBaseline = Math.round((height - blockH) / 2 + size * 0.8);
    maskInner += textLines({
      x: Math.round(WECHAT_BODY_WIDTH / 2),
      y: firstBaseline,
      lines: opts.coverLines,
      size: size,
      fill: opts.coverColor || T.color.paper.ink,
      lineHeight: lineHeight,
      anchor: 'middle',
    });
  }

  maskInner += opts.anim || '';

  const mask =
    '<' + wrapperTag + ' style="box-sizing:border-box;text-align:center;">' +
    '<svg width="' + WECHAT_BODY_WIDTH + '" height="' + height + '" viewBox="0 0 ' +
    WECHAT_BODY_WIDTH + ' ' + height + '" ' +
    'style="margin-top:-' + height + 'px;box-sizing:border-box;display:block">' +
    '<g>' + maskInner + '</g>' +
    '</svg>' +
    '</' + wrapperTag + '>';

  return content + mask;
}

// 事件触发方式：默认 click，可切 dblclick（「拍一拍」）或 touchstart。
//
// 平台对照：E2 编辑器提供「拍一拍转换器」批量把 click 模板转成 dblclick。
// 用途是「逼用户双击」——单击不给反馈，双击才触发，顺带利用微信原生
// 「双击屏幕即点赞」把互动数据刷上去（调研 §五#9）。
//
// touchstart：移动端**按下即触发**，比 click 少约 300ms 的事件延迟
// （2026-11-01 六篇横评 §四#2：a1/a6 的发布级交互大量用 begin="touchstart"，
// 本项目 motion-in 的 trigger:'touch' 早已在用它，这里上移到 beginOf
// 让所有组件受益）。
function beginOf(props) {
  const t = props && props.trigger;
  if (t === 'dblclick') return 'dblclick';
  if (t === 'touchstart') return 'touchstart';
  if (t === undefined || t === null || t === 'click') return 'click';
  throw new Error('primitives: trigger 只支持 "click" / "dblclick" / "touchstart"（当前 ' + JSON.stringify(t) + '）');
}

// 在 SVG 内嵌 HTML。显式像素坐标是本项目约定（编辑器注入路径可靠，调用方都传像素）；
// 注意 width="100%" 在**发布路径**其实有效（a1 有 271 个 foreignObject 在用，
// 见 docs/WECHAT_LIMITS.md §3.9③）——不是被微信忽略，而是本项目不走它。
function foreignObject(opts) {
  opts = opts || {};
  const attrs = buildAttrs({
    x: opts.x,
    y: opts.y,
    width: opts.width,
    height: opts.height,
    style: opts.style,
  });
  return '<foreignObject' + (attrs ? ' ' + attrs : '') + '>' + (opts.html || '') + '</foreignObject>';
}

// SVG 内嵌 HTML **背景图**层：foreignObject + 一个**无子元素**的 section 扛 background-image。
// 2026-11-01 从 wipe-reveal 的 content.src 分支抽出（该写法已在真机验证），供 svg-card 等复用。
// 它是「foreignObject + 背景图 section」这段 markup（含下面那 9 项 style）的**唯一真相源**——
// svgImageFrame 委托本函数，只在外层包 <g transform="translate(offset 0)"> 做位移，
// 避免同一文件里两份逐字符相同的微信 CSS 约束将来各自漂移。
//
// 为什么走 foreignObject + section 背景图（无子元素）：
//   ① 真机上 viewBox svg 里 foreignObject 的 HTML **子元素**（p/span 文字）会被丢弃，
//      只剩 section 自己的背景色（2026-10-31 真机反馈「三条带子那里前面还是没有文字」）。
//      所以这里 section 里**什么都不放**——纯背景图载体本来就不需要子元素，
//      放了反而会被丢（wipe-reveal 同款教训）。
//   ② 图片**不用 <img>，用 section 的 background-image**：微信的图片组件会把 <img> 按
//      「变换后」的容器宽度重算大小（它无视 max-width:none !important），677px 的图被算了
//      两次缩放（视口 0.638 × 图片组件 0.638），真机只剩 64% 宽、右边一溜黑（用户两次
//      反馈「只能看到一半」）。背景图不走图片组件，section 跟着视口变换一次缩到位，
//      正好铺满正文框。插件侧 classifyImages 早就收 style 里的 background-image:url()。
//   ③ section 必须带 `max-width:none !important`：微信对 HTML 的默认 max-width:100%
//      会按变换后的容器宽度把它钳小，同样导致双重缩放。
//
// 参数：
//   src            背景图地址
//   width, height  图层尺寸（px，调用方显式给，不设默认）
//   bg             占位底色（图片没加载时不能是透明的），默认 #f0f0f0
//   x, y           foreignObject 在 SVG 画布内的位置，默认 0,0（轮播帧可微调帧内位置；
//                  整帧位移由外层 <g transform> 承担，不走这里）
//   href           可选整帧外链（auto-carousel 的逐帧链接）。给了就在 fo 内包一层
//                  撑满视口的 HTML <a>；**href 只存在于 foreignObject 内**——插件
//                  scrub 会剥 SVG 侧的 href，fo 里的 HTML 整棵豁免（见 linkZone 注释）。
//                  缺省 undefined/null/'' → 产物与旧版逐字节相同。
//   target         <a> 的 target，缺省不写该属性（auto-carousel 自己在调用点补
//                  '_blank'，与 ghost-links/linkZone 同语义）。空串/null 也不写。
//   bgSize         可选 background-size，默认 'cover'（door-reveal 用
//                  '677px {height}px' 让两扇半门各取整图的一侧）。
//   bgPos          可选 background-position，默认 'center'（door-reveal 用
//                  'left center' / 'right center' 拼回整图）。
function bgImageLayer(opts) {
  opts = opts || {};
  const w = opts.width;
  const h = opts.height;
  const x = opts.x || 0;
  const y = opts.y || 0;
  // href 校验只对「确实给了」的调用生效；缺省路径一个字节都不多。
  const href = opts.href === undefined || opts.href === null || opts.href === '' ? null : opts.href;
  if (href !== null && (typeof href !== 'string' || !href.trim())) {
    throw new Error('primitives: bgImageLayer 的 href 必须是非空字符串（得到 ' +
      JSON.stringify(opts.href) + '）');
  }
  const style = [
    'width:' + w + 'px',
    'height:' + h + 'px',
    'overflow:hidden',
    'max-width:none !important',
    'background-image:url(' + opts.src + ')',
    'background-size:' + (opts.bgSize || 'cover'),
    'background-position:' + (opts.bgPos || 'center'),
    'background-repeat:no-repeat',
    'background-color:' + (opts.bg || T.color.placeholder),
  ].join(';');
  const section = '<section style="' + style + '"></section>';
  // <a> 撑满 fo 视口（display:block + 100%×100%），否则锚点是行内盒、点不到整帧；
  // 缺 href 时保持旧产物（裸 section），默认逐字节不变。
  const html = href === null
    ? section
    : '<a ' + buildAttrs({ href: href, target: opts.target }) +
      ' style="display:block;width:100%;height:100%">' + section + '</a>';
  return '<foreignObject x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '">' +
    html +
    '</foreignObject>';
}

// 「整卡可点的外链热区」（a1 效果 7）：一个透明 svg 画布 + 一个 foreignObject，
// **链接写在 fo 里的 HTML `<a href>` 上**。产物给「点这一整块就跳外链」用。
//
// ── 为什么 <a> 必须装在 foreignObject 内 ──
//
// 插件注入链路对 SVG 的净化（plugin/content/content.js:839-884）：
// scrubBannedAttrs 剥 id/class/defs/href/xlink:*，作用于 **svg 根 + 全部后代**，
// 但用一个 `!el.closest('foreignObject')` 的过滤器把 foreignObject 里的 HTML
// 整棵排除掉——「foreignObject carries ordinary HTML that WeChat renders as
// body content, not as SVG graphics」，属性剥除针对的是 SVG 渲染残留，
// 不该碰正文 HTML。
// 于是：**`<a>` 只要落在 foreignObject 里，href 就能活着过插件**；写在
// svg 的非 fo 元素上必被剥（SVG_BANNED_ATTRS 含 href，content.js:696）。
// 这是外链在编辑器注入链路唯一可能存活的载体，也是本函数把 <a> 装进 fo 的原因。
//
// ── 为什么不写 xmlns ──
//
// a1 原文（案例分析-a1 §效果 7）在 <a> 上同时写
// `xmlns="http://www.w3.org/1999/xhtml"`，为的是在**它的**解析上下文里把 <a>
// 强制成 XHTML 命名空间元素。**本项目不照抄**——理由是**解析上下文不同**，
// 不是「会被剥掉」：
//
//   · a1 的 <a> 出现在 **SVG 解析上下文**里（没有 foreignObject 包裹的那处
//     效果 7 写法），在那里 <a> 会被当成 SVG 的 <a>（不跳转），所以它需要
//     xmlns 声明来强制命名空间；
//   · 本项目的 <a> 出现在 **foreignObject 内部**——fo 的子树按 **HTML**
//     解析（微信把 fo 里的 HTML 提到 SVG 图层之外按正文流渲染），<a> 天生
//     就是 HTML anchor，不需要命名空间声明来纠偏。
//
// ★ 事实澄清（2026-11-01 fix round 2，评审指出）★
//
// 旧注释写「scrubBannedAttrs 命中 `name.indexOf` 于 'xmlns:' 加冒号这个前缀，
// 所以写了一定被插件剥除」——**这句是错的**。那条判据匹配的是**带冒号的前缀**
// （如 `xmlns:xlink`），而 a1 原文形式是 `xmlns="…"`（**无冒号**）——
// **不会被插件剥除**（fo 内 fo 外都不剥）。实测（插件原样逻辑，content.js:842-844）：
//
//   xmlns="http://www.w3.org/1999/xhtml"     → 幸存
//   xmlns:xlink="http://www.w3.org/1999/xlink" → 被剥除
//
// 结论（「不写 xmlns」）不变，但理由换成上面的**解析上下文**一条。
//
// ── validate ③ 的 fo 例外（2026-11-01 fix round 1，controller 裁定）──
//
// skill/lib/validate.js 检查③原本用 `/<svg\b[\s\S]*?<\/svg>/` 圈出 svg 块，
// 对块内**任何**元素的 href 报错，**没有 foreignObject 例外**——与插件侧
// content.js:873-881 的 fo 豁免不对称。它禁掉的正是插件明确允许、且本项目
// 外链设计依赖的载体（fo 内 HTML 的 href 不被 scrub）。
// ③ 已加 fo 例外（与插件同语义：`!el.closest('foreignObject')`，且 closest
// 含自身），所以本产物单体过 validate 是 0 error。
//
// 判据细节：fo 的开/闭按**全文文档顺序**配平（不限于 svg 块内），
// 与插件的 closest 语义一致——fo 开在 svg 外、闭在 svg 内时，svg 块内的
// 元素仍算 fo 内。钉例见 tests/t_skill_validate.js 的 ②b ①~⑩ + ⑤b + ⑨b（12 条）。
//
// 画布高 = y + height（热区底边），即「能装下这个热区」的最矮画布：
// 写成 height 本身会把 y>0 的热区整个裁在 viewBox 外（svg 默认 overflow:hidden），
// 热区看不见也点不着。height 属性不传（同 svgBgCard：微信钳宽时不缩 height，
// 盒子高按 viewBox 比例随宽度等比缩放，见 P.svg 上方的注释）。
// 钉例见 tests/t_skill_components.js 的「linkZone: 画布高含住 y 偏移」。
//
// ── 定位：library surface，暂无整卡下游 ──
//
// 本函数目前是**库层能力**：ghost-links 内部有一份同构的 fo 块（每链一个
// foreignObject + <a>），但**不是**调用本函数——因为 linkZone 自带一个 svg 外壳，
// 3 条 link 就会出 3 个 svg（demo 的 SVG 数会从 21 变 24），而 ghost-links 要的是
// 「一个 svg 里装底图 + N 个热区」。
// 换句话说：**整卡形态**（一张图 + 一个整卡热区，如 a1 效果 7 的购买 CTA）
// 还没有组件在用 linkZone；等后续组件（如 zone-flip / dismiss-overlay 的整卡入口）
// 采用它时，本函数才会成为它们的调用面。在此之前它只被测试直接调用。
//
// 参数：
//   href          跳转地址（必填，空抛错；过 escAttr 转义）
//   width, height 热区尺寸（必填，空抛错）——width 默认 677（正文宽）
//   x, y          热区在画布内的左上角坐标（默认 0,0）
//   target        <a> 的 target，默认 '_blank'（外链开新标签，a1 效果 8 同款）；
//                 传 null/'' 则不写该属性
function linkZone(opts) {
  opts = opts || {};
  const href = opts.href;
  if (href === undefined || href === null || href === '') {
    throw new Error('primitives: linkZone 必须给 href（外链热区的跳转地址）');
  }
  const width = opts.width === undefined || opts.width === null ? WECHAT_BODY_WIDTH : opts.width;
  const height = opts.height;
  if (height === undefined || height === null || height === '') {
    throw new Error('primitives: linkZone 必须给 height（热区高，viewBox 高由 y+height 推导）');
  }
  const x = opts.x === undefined || opts.x === null ? 0 : opts.x;
  const y = opts.y === undefined || opts.y === null ? 0 : opts.y;
  const target = opts.target === undefined ? '_blank' : opts.target;

  const attrs = buildAttrs({
    viewBox: '0 0 ' + WECHAT_BODY_WIDTH + ' ' + (Number(y) + Number(height)),
    width: WECHAT_BODY_WIDTH,
    preserveAspectRatio: 'xMidYMin slice',
    style: 'display:block;outline:none',
  });
  const aAttrs = buildAttrs({ href: href, target: target });
  const html = '<a' + (aAttrs ? ' ' + aAttrs : '') + '>' +
    '<section style="width:100%;height:100%"></section>' +
    '</a>';
  return '<svg' + (attrs ? ' ' + attrs : '') + '>' +
    foreignObject({ x: x, y: y, width: width, height: height, html: html }) +
    '</svg>';
}

// 「逐条点亮」动画的共享时钟发生器，返回 smilAnimate 的 opts（不是字符串），
// 由调用方交给 P.smilAnimate 渲染。每条各是一个 opacity 动画，必须同一个 dur +
// 同一套 keyTimes：discrete 下值 j 作用于 [keyTimes[j], keyTimes[j+1])，只有时钟
// 相同，各自的 '1' 才会依次落在同一组离散区间上点亮（与 indicatorDots 同一条
// 约束，本项目最易做错的一处）。
// count 段而非 count+1 段：多出来那一段落在 t=1 处没有区间可占，详见 keyTimesFor。
// loop:false 的冻结语义：末段归属最后一条，动画跑完停在终态，靠 fill=freeze 兜住；
// 此时若同时给 repeatCount 就永远循环不到冻结，故留 undefined 让 buildAttrs 省掉它。
function stageRevealPhase(i, count, opts) {
  opts = opts || {};
  if (!(count >= 1)) throw new Error('primitives: stageRevealPhase 的 count 必须 >= 1');
  if (!(i >= 0 && i < count)) {
    throw new Error('primitives: stageRevealPhase 的 i 越界：必须在 [0, ' + count + ') 内，得到 ' + i);
  }
  const dim = opts.dim === undefined ? 0.25 : opts.dim;
  const values = [];
  for (let j = 0; j < count; j++) values.push(j === i ? '1' : String(dim));
  return {
    attributeName: 'opacity',
    values: values.join(';'),
    keyTimes: keyTimesFor(count),
    calcMode: 'discrete',
    dur: fmtSec(opts.dur === undefined ? T.motion.pace.cardReveal : opts.dur),
    begin: '0s',
    repeatCount: opts.loop === false ? undefined : 'indefinite',
    fill: opts.loop === false ? 'freeze' : undefined,
  };
}

// ── 编时四件：switchAnim / floatLoop / banishX / slowWidth ──
//
// 四者的共同形态：**返回 smilAnimate / smilAnimateTransform 的 opts 对象，
// 不是字符串**。调用方包一层 P.smilAnimate(opts) / P.smilAnimateTransform(opts)
// 才得到标签——与 stageRevealPhase 同一模式。这样 opts 在被包之前还能被调用方
// 再加工（改 begin / 补 fill），不必先把字符串解析开。

// 离散走带的标准编译手：把「N 个离散态 + 每态停留 hold 秒」编译成
// animateTransform opts——**常规 dur + keyTimesFor(N) 均分 + indefinite**，
// 每态恰好 hold 秒，循环到时自然归零重播（auto-carousel 内联构建的正是这个，
// switchAnim 是它的泛化）。
//
// ── 换算表：N 态 × hold = dur；keyTimes 均分 N 段（keyTimesFor）──
//
//   frames 数 N   hold(s)    dur = N*hold   keyTimes（均分 N 段）   每态停留
//   ─────────────────────────────────────────────────────────────────────
//   2             0.1       0.2s           0;0.5                  0.1s（10fps）
//   3             0.1       0.3s           0;0.333333;0.666667    0.1s（10fps）
//   3             0.08      0.24s          0;0.333333;0.666667    0.08s（12fps）
//   3             0.3       0.9s           0;0.333333;0.666667    0.3s
//
// keyTimes 直接复用 keyTimesFor(N)：N 段而非 N+1 段，discrete 下值 j 作用于
// [keyTimes[j], keyTimes[j+1])，最后一段 [keyTimes[N-1], 1) 由末态独占，
// 末态停留恰为 hold，循环接缝看不见（详情见 keyTimesFor 的注释）。
// dur 走 fmtSec：3×0.1 在浮点下是 0.30000000000000004，收敛到 6 位小数再写。
//
// ⚠ 与「dur=1000s + 小数 keyTimes」一次性编时手法的分工（勿混用）：
//   手法 A（本函数）  常规 dur + 均分 keyTimes + indefinite
//                     → **无限循环走带**，每态等长，循环到时归零重播。
//   手法 B（a1 §三，32 个动画在用）dur=1000s + keyTimes="0;d/1000;(d+w)/1000;1"
//                     + begin 事件 + fill="freeze"
//                     → **点击级联的一次性切换**：末态永久驻留，且绕开微信四条
//                       SMIL 限制（dur 不能写 0 / freeze 要有终点 / begin 不支持
//                       事件后延时 / 同元素多条动画互相打断）。
//   两者**形似神不同**：离散模式下 N 段 keyTimes 的末态会占到 dur 末尾，把手法 B
//   的 1000s 搬过来等于让末态驻留 ≈1000s，无限循环走带立刻变成
//   「0.1s/0.1s/999.8s」。手法 B 由 zone-flip / clip-reveal 的各条 animate 自己
//   内联手写（a6 草案如此），**不是 switchAnim 的职责**。
//
// 参数：
//   frames  离散态字符串数组（如 ['0 0','-2000 0','-4000 0']），原样透传成 values
//   hold    每态停留秒数，默认 0.1（10fps）；<=0 抛错
//   attr    只接受 'transform'（默认）——产物恒为 animateTransform 的 opts，
//           attributeName 由 smilAnimateTransform 固定为 transform，传别的值
//           会被静默丢弃，所以这里显式抛错而不是放过
//   type    animateTransform 的 type，默认 'translate'
function switchAnim(opts) {
  opts = opts || {};
  const frames = opts.frames;
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error('primitives: switchAnim 必须给非空的 frames 数组（离散态序列）');
  }
  const hold = opts.hold === undefined ? 0.1 : opts.hold;
  if (!(Number(hold) > 0)) {
    throw new Error('primitives: switchAnim 的 hold 必须 > 0（得到 ' + JSON.stringify(hold) + '）');
  }
  const attr = opts.attr === undefined ? 'transform' : opts.attr;
  if (attr !== 'transform') {
    throw new Error('primitives: switchAnim 只产 animateTransform 的 opts，attr 只能是 ' +
      '"transform"（得到 ' + JSON.stringify(attr) + '）；要动画别的属性请用 smilAnimate');
  }
  return {
    type: opts.type || 'translate',
    values: frames.join(';'),
    keyTimes: keyTimesFor(frames.length),
    dur: fmtSec(frames.length * Number(hold)),
    calcMode: 'discrete',
    begin: '0s',
    repeatCount: 'indefinite',
  };
}

// 无限轻摇：a1 效果 5 原参（×22 svg，全文散布），让静态图「活着」。
//
// 原样（a1 案例分析 §效果 5）：
//   <animatetransform attributename="transform" type="translate"
//     calcmode="spline" dur="1s" keysplines=".4 0 .6 1; 0 0 1 1"
//     keytimes="0;.8;1" repeatcount="indefinite" values="-20 0;20 0;-20 0"/>
//
// 两段缓动的分工：前 80%（keyTime .8）走完一个来回，后 20% 停在端点——
// 观感是「呼气-停顿-呼气」而不是匀速往复。
//
// 振幅 12.5 是**按 677 画布换算**的值（design token T.article.float.amp）：
// a1 原参是 1080 画布上的 ±20（约 1.85% 画布宽），677 画布的等比例值
// = 20 × 677/1080 ≈ 12.5。幅度按画布比例走，缩到 432px 后约 8px，
// 几乎看不出来，所以叫轻摇。
// 必须挂在**内容层的 <g>** 上而不是 svg 上：整层一起摇，背景不动。
//
// 参数：
//   axis       'x'（默认，左右摇）| 'y'（上下飘）
//   dx         x 轴振幅，默认 T.article.float.amp（12.5）
//   dy         y 轴振幅，默认 T.article.float.amp（12.5）
//   dur        默认 T.motion.dur.float（1s）
//   keySplines 默认 '.4 0 .6 1; 0 0 1 1'（a1 原参；calcMode="spline" 必须配它，
//              缺了浏览器会整条丢弃动画——见 smilAnimateTransform 的守卫）
function floatLoop(opts) {
  opts = opts || {};
  const axis = opts.axis === undefined ? 'x' : opts.axis;
  if (axis !== 'x' && axis !== 'y') {
    throw new Error('primitives: floatLoop 的 axis 只支持 "x" / "y"（得到 ' +
      JSON.stringify(axis) + '）');
  }
  const dx = opts.dx === undefined ? T.article.float.amp : opts.dx;
  const dy = opts.dy === undefined ? T.article.float.amp : opts.dy;
  const values = axis === 'y'
    ? '0 0;0 ' + dy + ';0 0'
    : '-' + dx + ' 0;' + dx + ' 0;-' + dx + ' 0';
  return {
    type: 'translate',
    values: values,
    keyTimes: '0;.8;1',
    keySplines: opts.keySplines === undefined ? '.4 0 .6 1; 0 0 1 1' : opts.keySplines,
    calcMode: 'spline',
    dur: opts.dur === undefined ? fmtSec(T.motion.dur.float) : opts.dur,
    repeatCount: 'indefinite',
  };
}

// 远移灭区：a6 效果 ⑥ 原参（3 处），一次性交互后把热区永久移出画布。
//
// 原样（a6 案例分析 §2.7）：
//   <animate attributename="x" begin="click" dur="0.01s"
//            values="10000" fill="freeze" restart="whenNotActive"/>
//
// 为什么必须「移走」而不是「隐藏」——这是本条最值得抄的一点：
// SVG 的 pointer-events:painted **不看 opacity**，规范里 painted 只要求
// visibility:visible 且指针在填充区内，opacity:0 的 rect 照样接点击。
// 于是「淡出后热区还在」——用户点已经消失的东西，或更糟：点它会把已经
// 冻结的动画重新触发。唯一可靠的杀死方式是把它挪出取景框。
//   · to=10000 远超任何 viewBox 宽（a6 最大 1080），绝对出画；
//   · dur="0.01s" + fill="freeze" = 瞬时且永久；
//   · restart="whenNotActive" = 正在跑的 0.01s 内重复点击可重启，跑完之后
//     不再重启——防连点。
// 三个宿主的三种配套（什么也不发生 / opacity+translate+width / 整组 opacity
// 1→0）说明这是个通用 primitive：灭区之后发生了什么由调用方另给动画。
//
// 参数：
//   to       移到的 x，默认 10000；必须是有限正数（<=0 连自己的位置都出不了，
//           灭区不干净；调用方另有「必须 > viewW」的校验责任，a6 实测值 10000）
//   dur      默认 '0.01s'（瞬时）
//   begin    必填——缺了它会从文档加载就开始跑，整块热区一进正文就被移走
//   restart  默认 'whenNotActive'（防连点）
function banishX(opts) {
  opts = opts || {};
  const to = opts.to === undefined ? 10000 : opts.to;
  if (!(isFinite(Number(to)) && Number(to) > 0)) {
    throw new Error('primitives: banishX 的 to 必须是有限正数（得到 ' +
      JSON.stringify(to) + '）；灭区要把热区挪出取景框，非正值出不了画布');
  }
  if (opts.begin === undefined || opts.begin === null || opts.begin === '') {
    throw new Error('primitives: banishX 必须给 begin（触发事件，如 "click"）');
  }
  return {
    attributeName: 'x',
    values: String(to),
    dur: opts.dur === undefined ? fmtSec(T.motion.pace.banish) : opts.dur,
    begin: opts.begin,
    fill: 'freeze',
    restart: opts.restart === undefined ? 'whenNotActive' : opts.restart,
  };
}

// 超慢 width 扩张的共享咒语——clip-reveal / dismiss-overlay 各自手抄的同一段
// 「把 width 从 100% 撑到 pct%」抽出成单一真相源（P2 在第三个消费者出现之前，
// 防第三条手抄）。返回 smilAnimate 的 opts（不是字符串，与 stageRevealPhase /
// switchAnim / banishX 同一模式），调用方包一层 P.smilAnimate 才得到标签。
//
// 机制（a6 §2.5 / §2.6 实测）：keyTimes 固定 '0;0.0001;1'——段 1 = [0, 0.0001]
// **承载真正的过渡**（100%→pct%），段 2 = [0.0001, 1] 是 pct%→pct% 的常量保持。
// 把 dur 撑到 dur/0.0001（1.2s→12000s、3.0s→30000s）的功能收益是动画「永不结束」
// （数小时），配 fill=freeze + restart=never → 一次性、永久、不可重触发，用户
// 误触第二次没有任何反应（a6 实测语义）。有效时长 = dur × 0.0001 = 调用方给的 dur。
// 与 switchAnim 注释里的手法 B（dur=1000s + 小数 keyTimes 的一次性编时）是同一
// 手法家族，这里是它的 width 专用版。
//
// 三条硬约束（少任一条浏览器整条丢弃动画或循环失效）：
//   ① values/keyTimes/keySplines **段数必须齐**（3/3/2）：3 个 values 需要 2 条
//      keySplines（段数 - 1），少一条整条动画被静默丢弃（smilAnimate 的 spline
//      守卫同一条）；
//   ② **绝不给 width 动画加 repeatCount**：width/height 动画 +
//      repeatCount=indefinite 在 2022.3 后循环失效（warnSVGPitfalls 会告警），
//      a6 的 width 动画也都没写（有限次 + freeze）——所以 opts 里恒无
//      repeatCount 字段，让 buildAttrs 省掉它；
//   ③ keySplines 每条相同，自动复制成 2 条（easing + '; ' + easing）；
//      easing:false 时关掉 spline（keyTimes 保留——它才是超大 dur 编时的机制
//      本体），缓动退化成 linear；不能省 calcMode：smilAnimate 的默认值是
//      discrete，会把扩张变成跳变。
//
// 两种口径只是同一个 pct 参数的两个出口名（两个组件自算值的名字不同）：
// expandPct（clip-reveal：把裁剪窗从 coverH 撑到 coverH+fullH 的百分比）与
// growPct（dismiss-overlay：倍数口径转成的百分比）。给任一个即可，values 恒为
// '100%;{pct}%;{pct}%'（第三段是必需的占位——段数不齐 SMIL 整条静默失效）。
//
// 参数：
//   expandPct / growPct  扩张终点百分比（二者给一个；都是「已转好的百分比」，
//                        本函数不再做 ×100 之类的换算）
//   dur        有效时长（秒）——smilDur = dur/0.0001；必填，有限正数
//   easing     缓动，默认 T.motion.curve.inOut（ease-in-out）；false = 关闭
//   begin      触发事件（如 'click' / 'touchstart+0.4s'），必填——缺了它会从
//              文档加载就开始跑
//   restart    默认 'never'（一次性永久，两个组件的语义相同）；clip-reveal 的
//              once:false 传 'whenNotActive'（允许重触发）
//   keyTimes   默认 '0;0.0001;1'（两个组件的值相同，留口只为将来）
//   fill       默认 'freeze'
function slowWidth(opts) {
  opts = opts || {};
  const pct = opts.expandPct === undefined || opts.expandPct === null
    ? opts.growPct : opts.expandPct;
  if (pct === undefined || pct === null || pct === '') {
    throw new Error('primitives: slowWidth 必须给 expandPct 或 growPct（扩张终点百分比）');
  }
  if (opts.dur === undefined || opts.dur === null || opts.dur === '') {
    throw new Error('primitives: slowWidth 必须给 dur（有效时长，秒；smilDur = dur/0.0001）');
  }
  const durNum = Number(opts.dur);
  if (!(isFinite(durNum) && durNum > 0)) {
    throw new Error('primitives: slowWidth 的 dur 必须是有限正秒数（得到 ' +
      JSON.stringify(opts.dur) + '）');
  }
  if (opts.begin === undefined || opts.begin === null || opts.begin === '') {
    throw new Error('primitives: slowWidth 必须给 begin（触发事件，如 "click"）');
  }
  const easing = opts.easing === undefined ? T.motion.curve.inOut : opts.easing;
  if (easing !== false && (typeof easing !== 'string' || !easing.trim())) {
    throw new Error('primitives: slowWidth 的 easing 必须是非空字符串或 false（关闭缓动），得到 ' +
      JSON.stringify(easing));
  }
  return {
    attributeName: 'width',
    values: '100%;' + pct + '%;' + pct + '%',
    keyTimes: opts.keyTimes === undefined ? '0;0.0001;1' : opts.keyTimes,
    keySplines: easing === false ? undefined : easing + '; ' + easing,
    // 浮点尾差（1.2/0.0001 = 11999.999999999998）由 smilAnimate 里的 fmtSec
    // 收敛到 6 位小数（→ 12000s）。
    dur: durNum / 0.0001,
    begin: opts.begin,
    fill: opts.fill === undefined ? 'freeze' : opts.fill,
    restart: opts.restart === undefined ? 'never' : opts.restart,
    calcMode: easing === false ? 'linear' : 'spline',
  };
}

// <animate> 数值属性动画（opacity/width/height/x/y/d/fill 等）。属性值序列按分号原样透传。
// keySplines/keyTimes 是 calcMode="spline" 的必需项：只传 calcMode 而不给 keySplines，
// 浏览器会忽略整条缓动声明，动画退化成线性——慢速展开的观感就没了。三者必须一起给。
//
// attributeType 透传（'css' | 'XML'）：默认 XML（SMIL 原生语义）。a1 的发布级
// 编时手法是给 height 动画写 attributeType="css"，让动画落在 CSS 计算值上
// 而不是 XML 属性上——2026-11-01 六篇横评 §五 P0 表所列的解锁项。
// 不传则省略该属性（保持旧产物逐字节不变）。
function smilAnimate(opts) {
  opts = opts || {};
  if (opts.calcMode === 'spline' && !opts.keySplines) {
    throw new Error('primitives: smilAnimate 用 calcMode="spline" 必须同时给 keySplines，否则缓动被忽略');
  }
  const attrs = buildAttrs({
    attributeName: opts.attributeName,
    values: opts.values,
    keyTimes: opts.keyTimes,
    keySplines: opts.keySplines,
    dur: opts.dur === undefined ? undefined : fmtSec(opts.dur),
    begin: opts.begin,
    fill: opts.fill,
    restart: opts.restart,
    calcMode: opts.calcMode || 'discrete',
    repeatCount: opts.repeatCount,
    from: opts.from,
    to: opts.to,
    attributeType: opts.attributeType,
  });
  return '<animate ' + attrs + '/>';
}

// <animateTransform> 变换动画（translate/scale/rotate/skewX/skewY）。type 必填。
// values 与 to 二选一：values 用于多段跳帧（轮播），to 用于「点一下到某个固定态」
// （tap-slider 的切帧热区就靠它）。两者都传时以 values 为准。
function smilAnimateTransform(opts) {
  opts = opts || {};
  const anim = {
    attributeName: 'transform',
    type: opts.type,
    values: opts.values,
    to: opts.to,
    from: opts.from,
    keyTimes: opts.keyTimes,
    // keySplines 必须透传：calcMode="spline" 而缺 keySplines 时，
    // 浏览器会**整条丢弃**这条动画声明——不报错、不降级、就是不动。
    // （实测：animate 的 spline 缺 keySplines 仍能跑，animateTransform 的 scale
    //   缺 keySplines 则完全不触发，两者行为不一致，所以更不能漏。）
    keySplines: opts.keySplines,
    dur: opts.dur === undefined ? undefined : fmtSec(opts.dur),
    begin: opts.begin,
    fill: opts.fill,
    restart: opts.restart,
    repeatCount: opts.repeatCount,
    calcMode: opts.calcMode || 'discrete',
  };
  if (anim.values === undefined && anim.to === undefined && anim.from === undefined) {
    throw new Error('primitives: smilAnimateTransform 需要 values 或 to 之一，否则动画没有目标态');
  }
  if (anim.to !== undefined && anim.values !== undefined) {
    throw new Error('primitives: smilAnimateTransform 不能同时传 values 与 to（SMIL 规定二者互斥）');
  }
  // 与 smilAnimate 同一条防线：spline 必须配 keySplines，否则浏览器静默丢弃整条动画。
  if (anim.calcMode === 'spline' && !anim.keySplines) {
    throw new Error('primitives: smilAnimateTransform 用 calcMode="spline" 必须同时给 keySplines，否则整条动画静默失效');
  }
  const attrs = buildAttrs(anim);
  return '<animateTransform ' + attrs + '/>';
}

// <set> 单次状态切换（如 visibility）。begin/to 必填。
function smilSet(opts) {
  opts = opts || {};
  const attrs = buildAttrs({
    attributeName: opts.attributeName,
    to: opts.to,
    begin: opts.begin,
    dur: opts.dur === undefined ? undefined : fmtSec(opts.dur),
    fill: opts.fill || 'freeze',
  });
  return '<set ' + attrs + '/>';
}

// 透明热区：承载 begin="click" 的点击触发，必须互不重叠、尺寸一致，否则互相吞掉点击。
// onTap 支持 values（多段）或 to（单目标态），二者互斥，透传给 smilAnimateTransform。
//
// ── killAfter / killTo / killBegin：热区灭区（2026-11-01 Task 3 扩权）──
//
// 一次性交互（zone-flip 的 once 等）需要「点过的热区永久失效」：SVG 的
// pointer-events:painted 不看 opacity，淡出的热区照样接点击，唯一可靠的杀死
// 方式是把它挪出取景框（banishX 的原生机制，见该函数注释）。killAfter 非 null
// 时在热区 rect **内部**加一条 `P.smilAnimate(P.banishX(...))`：
//
//   · 放在 rect 内部而不是与 onTap 的 animateTransform 并列——灭区动画的靶子
//     就是热区 rect 自己（动它自己的 x），SMIL 的动画作用于父元素，所以它必须
//     是 rect 的子元素（a6 效果 ⑥ 原参即此形态）；
//   · 与 onTap 的分工相反：onTap 的 animateTransform 动画的是**调用方的 <g>**，
//     必须是 rect 的兄弟（写在 rect 内只会给这个不显示的热区自己做变换，
//     画面一动不动——上面那条 2026-10-25 的实测 bug 正是这个）；
//   · killAfter 即「点击后多久灭区」的 dur，**dur 透传、本身无默认**：不传
//     killAfter 就整条灭区动画都不加（= 不灭区，见下条）；zone-flip 的 `once`
//     传 '0.01s'（瞬时）。killTo 默认 10000（远超任何 viewBox 宽，绝对出画）；
//     killBegin 默认取 onTap.begin，再退回 'click'——灭区与切态同一事件触发；
//   · killAfter 为 null（默认）时不加这条动画，**既有调用方产物逐字节不变**
//     （tap-switch / tap-slider 等的用例是回归网）。
//
// ⚠ 重要（2026-10-25 实测修的 bug）：
// `<animateTransform>` 写在 **热区 rect 内部**是无效的——SMIL 的动画作用于**自己的父元素**，
// 写在 rect 里就是给这个透明热区自己做变换，热区本身不显示，**画面一动不动**。
// 正确结构是：动画与热区 rect **并列放在被动画的那个 <g> 内部**：
//
//   <g>                                   ← 被动画的组
//     <rect .../>                         ← 内容
//     <rect ... opacity="0"/>             ← 透明热区（也在这个 g 内）
//     <animateTransform .../>             ← 动画，作用于本 <g>
//   </g>
//
// 隔离实验：动画写在 rect 内 → transform 恒为 none；改成上面的结构 → transform 正确变化。
// 早先的 tap-slider / card-flip 就栽在这里，单元测试只断言字符串结构、
// 没人真的点过，所以一路绿灯。
function hotspot(opts) {
  opts = opts || {};
  const attrs = buildAttrs({
    x: opts.x,
    y: opts.y,
    width: opts.width,
    height: opts.height,
    fill: opts.fill || T.color.media,
    opacity: opts.opacity !== undefined ? opts.opacity : 0,
    style: opts.style,
  });
  const inner = opts.onTap ? smilAnimateTransform({
    type: opts.onTap.type || 'translate',
    values: opts.onTap.values,
    to: opts.onTap.to,
    from: opts.onTap.from,
    keyTimes: opts.onTap.keyTimes,
    // 缓动/重播语义透传（door-reveal 的双门需要 spline + restart="never"）。
    // 缺省全是 undefined → 与旧产物逐字节相同（smilAnimateTransform 的默认
    // calcMode 仍是 discrete，restart 仍省略）。
    keySplines: opts.onTap.keySplines,
    calcMode: opts.onTap.calcMode,
    restart: opts.onTap.restart,
    dur: opts.onTap.dur === undefined ? '0.4s' : opts.onTap.dur,
    begin: opts.onTap.begin || 'click',
    fill: 'freeze',
  }) : '';
  // 灭区动画：靶子是热区 rect 自己，所以是 rect 的**子元素**（与 onTap 的
  // 兄弟定位相反，理由见上方注释）。killAfter 为 null 时整段省略。
  const kill = (opts.killAfter !== undefined && opts.killAfter !== null)
    ? smilAnimate(banishX({
      to: opts.killTo,
      dur: opts.killAfter,
      begin: opts.killBegin || (opts.onTap && opts.onTap.begin) || 'click',
    }))
    : '';
  // 动画作为热区的**兄弟**（同在调用方那个 <g> 内），而不是它的子节点。
  return '<rect' + (attrs ? ' ' + attrs : '') + '>' + kill + '</rect>' + inner;
}

// 把 [0, total] 均分成 count 个**整数且互不重叠**的区间。
// 直接 round(i*total/count) 会因四舍五入产出重叠（如 total=750, count=4 时
// round(187.5)=188，第 2 段起点 188 早于第 1 段终点 376 之后……实际是相邻段边界
// 撞车），重叠的热区会互相吞掉点击——这是调研 §八#5 明令禁止的。
// 做法：用累加余数法分配，保证区间首尾相接、总和恰为 total。
function splitZones(count, total) {
  if (!(count >= 1)) throw new Error('primitives: splitZones 的 count 必须 >= 1');
  if (!(total >= count)) {
    throw new Error('primitives: splitZones 的 total(' + total + ') 必须 >= count(' + count + ')，否则每段不足 1px');
  }
  const zones = [];
  let consumed = 0;
  for (let i = 0; i < count; i++) {
    const remaining = count - i;
    const size = Math.floor((total - consumed) / remaining);
    zones.push({ x: consumed, width: size });
    consumed += size;
  }
  // 末段吸收所有取整残余，保证总和恰好等于 total。
  zones[zones.length - 1].width += total - consumed;
  return zones;
}

// HTML <img>，inline style，display:block。微信里图片走 foreignObject + <img>，SVG <image> 因 href 被禁不可用。
//
// ★ `max-width:none !important` 是必须的 ★（2026-10-31 真机反馈「图片没有占满
// 阅读框」）：微信对 foreignObject 里的 img 会按**变换后**的容器宽度再解析一次
// max-width（它的图片组件默认带 max-width:100%），于是 677px 的图被算了两次
// 缩放——视口变换 0.638 之后又缩一次，真机上只剩 64% 宽、右边一溜黑。
// 写死 max-width:none !important 让 img 保持显式宽度，只受一次视口变换，
// 正好铺满正文框（drag-carousel 的 HTML 帧能通栏，靠的是同一条逃生舱）。
function img(opts) {
  opts = opts || {};
  const style = ['display:block', 'max-width:none !important']
    .concat(opts.width ? ['width:' + opts.width + (typeof opts.width === 'number' ? 'px' : '')] : [])
    .concat(opts.height ? ['height:' + opts.height + (typeof opts.height === 'number' ? 'px' : '')] : [])
    .concat(opts.style ? [opts.style] : [])
    .join(';');
  const attrs = buildAttrs({
    src: opts.src,
    alt: opts.alt,
    style: style,
  });
  return '<img' + (attrs ? ' ' + attrs : '') + '/>';
}

// SVG 内的一帧：bgImageLayer + <g transform="translate(offset 0)"> 包装。
//
// 供 swipe-gallery / auto-carousel 两个 SMIL 轮播共用（tap-slider 委托 tap-switch，
// 不走这里）。帧内的背景图 markup（foreignObject + 无子元素 section + 那 9 项 style）
// 全部来自 bgImageLayer——它是唯一真相源；这里只负责外层位移：
// 外层 <g transform="translate(i*W 0)"> 承担位移，动画挂在更外层的 <g> 上。
// 那 9 项 style 编码的微信约束（background-image 取代 <img>、max-width 覆盖）
// 见 bgImageLayer 的注释，不在此重复，避免两处各自漂移。
//
// 参数：
//   src, bg        图片与占位底色
//   x, y           帧在 SVG 画布内的位置（默认 0,0，透传 bgImageLayer）
//   width, height  帧尺寸（默认 WECHAT_BODY_WIDTH / 1000）
//   offset         横向位移偏移量（帧序号 * 画布宽）
//   href, target   逐帧外链（auto-carousel 用；缺省 = 旧产物逐字节不变）
//   bgSize, bgPos  背景图尺寸/定位（door-reveal 之外一般不用；缺省 cover/center）
function svgImageFrame(opts) {
  opts = opts || {};
  return '<g transform="translate(' + (opts.offset || 0) + ' 0)">' +
    bgImageLayer({
      src: opts.src,
      width: opts.width || WECHAT_BODY_WIDTH,
      height: opts.height || 1000,
      bg: opts.bg,
      x: opts.x,
      y: opts.y,
      href: opts.href,
      target: opts.target,
      bgSize: opts.bgSize,
      bgPos: opts.bgPos,
    }) +
    '</g>';
}

// 微信特有：SVG 内文本必须用 <text> + <tspan leaf=""> 包裹，否则不渲染。
function tspanLeaf(text) {
  return '<tspan leaf="">' + escText(text) + '</tspan>';
}

// ── HTML 侧的 <span leaf=""> 包裹 ──
//
// 2026-10 真机定位到的**头号根因**（官方排版 skill 的确定性校验器
// scripts/validate_gzh_html.py 报的唯一 ERROR）：
//
//   「全文没有任何 <span leaf=""> 包裹——粘贴到公众号后样式会大面积丢失」
//
// 微信正文是 ProseMirror，它的 schema 只承认 **leaf span** 承载行内内容。
// 不在 leaf span 里的文字会退回**默认正文样式**——字号、行距、颜色全丢，
// 看起来就是「一段普通段落」。同一批没被 leaf 包裹的 <img> 会被踢出
// 容器、各自成为独立块，于是竖着排成一条（真机截图：13 张图竖排）。
//
// 注意这与 SVG 的 <tspan leaf=""> 是**两套东西**：tspan leaf 管 SVG 内文字，
// span leaf 管 HTML 侧的行内内容。foreignObject 里的 HTML 属后者。
//
// 参数：
//   html   要包裹的内容（可含标签）
//   text   纯文本内容（与 html 二选一）
function leafSpan(opts) {
  opts = opts || {};
  const inner = opts.html !== undefined ? opts.html : escText(opts.text || '');
  return '<span leaf="">' + inner + '</span>';
}

// 纯文本 → 一行 leaf 包裹的 HTML（段落级）。
//
// 段落本身（<p>）不需要 leaf——leaf 只需覆盖**行内文本**。
// 微信的实际做法是 <p><span leaf="">文字</span></p>。
function leafLine(opts) {
  opts = opts || {};
  const style = opts.style ? opts.style : '';
  const attrs = buildAttrs({
    style: style,
  });
  const inner = leafSpan({ html: opts.html !== undefined ? opts.html : escText(opts.text || '') });
  return '<p' + (attrs ? ' ' + attrs : '') + '>' + inner + '</p>';
}

// 图片 → leaf 包裹的 HTML <img>。
//
// 图片也必须包在 leaf span 里：不包的话 ProseMirror 会把它当独立块，
// 脱离所在的滚动容器 / 定位容器，横向排布立刻塌成竖排。
function leafImg(opts) {
  opts = opts || {};
  // max-width:none !important 同 img()：foreignObject 里的 img 不被微信的
  // 图片组件按变换后容器宽度二次缩放（真机 64% 宽的根因）。
  const style = ['display:block', 'max-width:none !important']
    .concat(opts.width ? ['width:' + opts.width + (typeof opts.width === 'number' ? 'px' : '')] : [])
    .concat(opts.height ? ['height:' + opts.height + (typeof opts.height === 'number' ? 'px' : '')] : [])
    .concat(opts.style ? [opts.style] : [])
    .join(';');
  const attrs = buildAttrs({
    src: opts.src,
    alt: opts.alt,
    style: style,
  });
  return leafSpan({ html: '<img' + (attrs ? ' ' + attrs : '') + '/>' });
}

// 单行文本叶子：<text> 里只能放 <tspan leaf="">，直接拼裸文本会被微信丢弃。
function textLeaf(opts) {
  opts = opts || {};
  const attrs = buildAttrs({
    x: opts.x,
    y: opts.y,
    'font-size': opts.size,
    fill: opts.fill,
    style: opts.style,
  });
  return '<text' + (attrs ? ' ' + attrs : '') + '>' + tspanLeaf(opts.text || '') + '</text>';
}

// 多行文本：每个 <tspan> 占一行（靠 dy 换行），整段仍在同一个 <text> 里。
//
// 为什么需要它：微信把 <foreignObject> 里的 HTML **提到 SVG 图层之外**按正文流渲染，
// 于是 SVG 的图层遮挡对那段 HTML 失效，<g> 的 opacity/scale 动画也管不到它
// （真机现象：翻牌点不动、展开一打开就全显示）。
// 要在微信里可靠地「一层盖住另一层」，两层都必须是**纯 SVG**——
// 调研 §五#2 给的原生写法正是「盖一层不透明 <rect>，点 opacity 1→0」。
//
// 代价：SVG <text> 只有单行文本能力，没有 HTML 的富排版（无加粗/颜色分段/任意块级）。
// 所以多行文本必须由调用方预先切好行——切分逻辑放在这里，避免每个组件各写一套。
//
// 参数：
//   x, y       起始基线位置（第一行的基线）
//   lines      字符串数组，每行一句
//   size       字号（px）
//   fill       文字颜色
//   lineHeight 行距（px），默认 size 的 1.7 倍
//   anchor     text-anchor：start | middle | end
//   style      额外 style（如 font-weight）
function textLines(opts) {
  opts = opts || {};
  const lines = opts.lines || [];
  if (!lines.length) return '';
  const size = opts.size || 26;
  const lineHeight = opts.lineHeight || Math.round(size * 1.7);
  const attrs = buildAttrs({
    x: opts.x,
    y: opts.y,
    'font-size': size,
    fill: opts.fill,
    'text-anchor': opts.anchor,
    style: opts.style,
  });
  // 第一行用 x/y 定位，后续行用 dy 递进——整段是一个 <text>，
  // 微信对 tspan leaf 的处理对它一视同仁。
  const spans = lines.map(function (line, i) {
    const spanAttrs = buildAttrs({
      x: i === 0 ? undefined : opts.x,
      dy: i === 0 ? undefined : lineHeight,
    });
    return '<tspan' + (spanAttrs ? ' ' + spanAttrs : '') + ' leaf="">' + escText(line) + '</tspan>';
  }).join('');
  return '<text' + (attrs ? ' ' + attrs : '') + '>' + spans + '</text>';
}

// 在盒子内**水平 + 垂直居中**的多行 SVG 文字。
//
// ★ 这是 viewBox svg 组件唯一可靠的文字写法 ★（2026-10-31 真机反馈
// 「三条带子那里前面还是没有文字」「翻牌卡片没有字」）：真机上
// foreignObject 里 HTML 的**子元素**（`<p>`/`<span leaf="">` 文字）会被
// 丢弃，只剩 section 自身的背景色——所以带 viewBox 的组件一律把文字
// 写成原生 SVG `<text>`（E2 流派同款做法，参考文章 30 张卡 490 个 text
// 全是这么写的）。无 viewBox 的组件（reveal）不受影响，继续用 HTML。
//
// 参数：
//   lines, size, fill, boxW, boxH   盒子与文字（boxW 只用于算水平中心）
//   y                              盒子顶边在 svg 坐标系里的 y（默认 0）。
//                                  多格堆叠的组件（card-flip 的第 i 张牌在
//                                  y=i*h）必须传，否则每格的文字都居中在
//                                  画布顶部、互相重叠（2026-10-31 实测：
//                                  点第一张牌命中第二张的文字）。
//   lineHeight / gap                行距 / 行间额外间距（默认 0）
//   style                           额外 style（透传给 <text>）
//   baseline                        直接给定第一行的基线 y（给了就不按盒高算）。
//                                    同牌正反面**同位**的组件（card-flip）需要它：
//                                    两面字号不同、各自按盒高算基线会差几 px，
//                                    显式给同一个基线才能保证两面文字严格重合。
function centeredTextLines(opts) {
  opts = opts || {};
  const lines = opts.lines || [];
  if (!lines.length) return '';
  const size = opts.size || 26;
  const lineHeight = opts.lineHeight || Math.round(size * 1.7);
  const gap = opts.gap || 0;
  const boxH = opts.boxH || 0;
  const boxW = opts.boxW || WECHAT_BODY_WIDTH;
  const boxY = opts.y || 0;
  const blockH = lines.length * lineHeight + (lines.length - 1) * gap;
  // 第一行基线 = 盒内居中位置 + 字号×0.8（基线在字身里偏下，
  // 0.8 是让字视觉中心对齐盒中心的经验值，与旧 overlayCard 同源）。
  const firstBaseline = opts.baseline !== undefined
    ? opts.baseline
    : boxY + Math.round((boxH - blockH) / 2 + size * 0.8);
  return textLines({
    x: Math.round(boxW / 2),
    y: firstBaseline,
    lines: lines,
    size: size,
    fill: opts.fill,
    lineHeight: lineHeight + gap,
    anchor: 'middle',
    style: opts.style,
  });
}

// 把一段文字按每行最大字符数切行（中文按字符计，够用即可）。
//
// 纯 SVG 方案没有自动换行：<text> 不会根据宽度折行。
// 调用方给一段 HTML 文字时必须先切行，否则会横向溢出画布。
// 这里只做最朴素的按字数切分，不处理混排断词——
// 想要精确排版应该直接给 textLines 传已经排好的 lines。
function wrapText(text, maxChars) {
  const plain = String(text || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!plain) return [];
  const limit = maxChars || 20;
  const out = [];
  for (let i = 0; i < plain.length; i += limit) {
    out.push(plain.slice(i, i + limit));
  }
  return out;
}

// 轮播/图册的指示器圆点。
// 关键约束一：所有圆点必须共享「同一个 dur + 同一个 keyTimes」时钟，否则圆点与当前帧错位——
// 帧平移用 discrete 跳帧，圆点点亮必须落在同一时钟的同一段离散区间上。本项目最易做错的一处。
// 关键约束二：SMIL 要求 values.length === keyTimes.length，且 discrete 模式下值 j 作用于
// [keyTimes[j], keyTimes[j+1])。要让第 i 个圆点独占第 i 帧，keyTimes 必须是 count 段
// （"0; 1/count; ...; (count-1)/count"），不是 count+1 段——多出来那一段落在 t=1 处没有区间可占。
// 因此这里不信任调用方传进来的 keyTimes 长度：不传就按 count 现算，传了就校验段数，
// 段数不符直接抛错，而不是静默产出「只有第一个圆点会亮」的坏动画。
function indicatorDots(opts) {
  opts = opts || {};
  const count = opts.count || 0;
  if (count < 1) throw new Error('indicatorDots: count 必须 >= 1');
  // 默认居中于画布（677/2）。旧默认 350 是 750 画布的中心值，
  // 画布改 677 后圆点会偏右 11.5px。
  const cx = opts.cx !== undefined ? opts.cx : Math.round(WECHAT_BODY_WIDTH / 2);
  const cy = opts.cy !== undefined ? opts.cy : 960;
  const r = opts.r !== undefined ? opts.r : T.article.dot.r;
  const gap = opts.gap !== undefined ? opts.gap : T.article.dot.gap;
  const color = opts.color || T.color.media;
  // 默认 6s = 5 帧 × carousel 节奏（1.2s/帧），数值入 token。
  const dur = opts.dur || fmtSec(T.motion.pace.carousel * 5);
  const activeIndex = opts.activeIndex || 0;

  let keyTimes = opts.keyTimes;
  if (keyTimes === undefined || keyTimes === null || keyTimes === '') {
    keyTimes = keyTimesFor(count);
  }
  const segCount = String(keyTimes).split(';').length;
  if (segCount !== count) {
    throw new Error('indicatorDots: keyTimes 必须有 ' + count + ' 段（当前 ' +
      segCount + ' 段）。第 i 个圆点需要独占第 i 帧，段数不符会导致圆点与帧错位');
  }
  const dots = [];
  for (let i = 0; i < count; i++) {
    const values = [];
    for (let j = 0; j < count; j++) values.push(j === i ? '1' : '0');
    const dotAttrs = buildAttrs({
      cx: cx + i * gap,
      cy: cy,
      r: r,
      style: 'fill:' + color + ';opacity:' + (i === activeIndex ? '1' : '0'),
    });
    const anim = '<animate attributeName="opacity" values="' + escAttr(values.join(';')) +
      '" keyTimes="' + escAttr(keyTimes) + '" calcMode="discrete" dur="' + escAttr(fmtSec(dur)) +
      '" repeatCount="indefinite"/>';
    dots.push('<circle ' + dotAttrs + '>' + anim + '</circle>');
  }
  return dots.join('');
}

// 文末追加，启用微信特殊渲染（display:none 由微信处理）。data-value 固定 10000。
function mpStyleType() {
  return '<mp-style-type data-value="10000"></mp-style-type>';
}

module.exports = {
  WECHAT_BODY_WIDTH,
  beginOf,
  escAttr,
  escText,
  fmtSec,
  keyTimesFor,
  splines,
  svg,
  foreignObject,
  bgImageLayer,
  imageRect,
  svgBgCard,
  overlayCard,
  linkZone,
  stageRevealPhase,
  switchAnim,
  floatLoop,
  banishX,
  slowWidth,
  smilAnimate,
  smilAnimateTransform,
  smilSet,
  hotspot,
  splitZones,
  img,
  leafSpan,
  leafLine,
  leafImg,
  svgImageFrame,
  tspanLeaf,
  textLeaf,
  textLines,
  centeredTextLines,
  wrapText,
  indicatorDots,
  mpStyleType,
};
