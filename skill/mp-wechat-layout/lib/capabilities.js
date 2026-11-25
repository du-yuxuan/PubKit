// Agent 能力清单（capabilities）—— 给 Agent 看的**机器可读契约**。
//
// ── 这层是什么 ──
//
// 一句话：**「有哪些组件、每个组件能传哪些参数、参数是什么类型/默认值/取值范围、
// 主题能改哪些 token、块级保留键有哪些」的单一真相源**。
//
// 它**不是第二份渲染实现**——所有事实都从既有模块读出来，不复制：
//   · 组件集合     → lib/render.js 的 REGISTRY / listComponents()
//   · 中文名/自由度 → lib/aliases.js 的 COMPONENT_META
//   · 别名         → lib/aliases.js 的 aliasesOf()
//   · 主题 token   → lib/tokens.js 的 BASE（只取可主题化的 5 个根）
//   · 保留键       → lib/render.js 的 RESERVED_KEYS（**直接 import，不复制**）
//
// 只有**组件的 props 契约**是本文件独有的——它此前只散落在各组件源码与
// references/component-catalog.md 的速查表里，而且那份速查表并不全
//（card-flip 的 frontBg/backBg、reveal 的 bounce、svg-card 的 scrim/titleColor
// 都没登记）。这里补齐成机器可读的完整表。
//
// ── 为什么值得单独有一层 ──
//
// Agent 写 spec 时最容易犯的错是「猜参数名」：把 `frontBg` 写成 `frontBackground`、
// 忘了 `ratio` 与 `height` 二选一、给 `tracks:0`（组件会抛错）。
// 能力清单把这些「契约事实」变成一次查询就能拿到的东西：
//
//   const CAP = require('./lib/capabilities.js');
//   CAP.capabilitiesFor('纯图卡').props  // → [{name:'src',required:true,…},…]
//
// ── props 表的字段约定 ──
//
//   name        组件内唯一的参数名（与组件源码里的 props.<name> 一一对应）
//   type        string | number | boolean | object | array | any
//   required    **组件在缺省时会抛错**才是 true（读源码判断，不猜）
//   default     JSON 可序列化的字面量；默认值来自 token 的写成
//               "token:color.paper.bg" 这种引用串；动态算出来的写 null
//   enum        有固定取值时给数组，否则 null
//   description 一句中文：是什么 / 单位 / 什么时候用
//
// 「required」按组件的**真实行为**判定，不是「这个参数通常要给」。
// 例如 `image-card` 的 `ratio` 与 `height` 二选一——单独给任一个都不抛错，
// 两个都给或都不给才抛错，所以两者 required 都是 false，description 里写清二选一。
'use strict';

const R = require('./render.js');
const A = require('./aliases.js');
const T = require('./tokens.js');

// ── 组件 props 契约表 ──
//
// key = canonical type；value = props 数组（顺序 = 组件源码里的阅读顺序，
// 先必填、再常用、最后视觉微调）。
//
// 记法约定：
//   · 默认值来自 token 的写 "token:<根>.<路径>"（如 "token:color.paper.bg"）；
//     space 的多位数档（2xl / 3xl / 4xl）写成 "token:space.2xl" 这种路径（点分段，不带引号）。
//   · 默认值由组件**动态算出**的（依赖别的参数）写 null。
//   · 枚举值写数组；没有固定取值写 null。
const PROPS = {
  'drag-carousel': [
    { name: 'images', type: 'array', required: true, default: null, enum: null,
      description: '图片列表，每项 {src,alt,bg}，至少 2 张（少 2 张组件抛错）' },
    { name: 'height', type: 'number', required: false, default: 500, enum: null,
      description: '图册高度（px），响应式布局下实际高度由图片自身比例决定' },
    { name: 'snap', type: 'boolean', required: false, default: true, enum: null,
      description: '是否开启 scroll-snap 吸附（松手后对齐到整帧），关掉即自由滚动' },
    { name: 'snapStop', type: 'boolean', required: false, default: false, enum: null,
      description: '吸附后是否禁止一次惯性连滑多帧（scroll-snap-stop:always）' },
    { name: 'showScrollbar', type: 'boolean', required: false, default: false, enum: null,
      description: '是否显示横向滚动条（默认用 scrollbar-width:none 藏掉）' },
    { name: 'seamFix', type: 'string', required: false, default: null, enum: null,
      description: '负 margin 拼缝（如 "-1px"），挂外层容器消灭图间白缝；null = 不加' },
    { name: 'direction', type: 'string', required: false, default: 'horizontal',
      enum: ['horizontal', 'vertical'],
      description: '滚动方向；vertical = 固定视口高的纵向图册（必须显式给 height），非法值组件抛错' },
    { name: 'framesPerView', type: 'number', required: false, default: 1, enum: null,
      description: '一屏并排几帧（1–4 的整数，仅横向）；帧宽 = (100 − peek) / 本值 百分比' },
    { name: 'peek', type: 'number', required: false, default: 0, enum: null,
      description: '横向预感应：下一帧露出容器宽的百分之几（0–80，仅横向）；与 framesPerView 叠加' },
  ],
  'swipe-gallery': [
    { name: 'images', type: 'array', required: true, default: null, enum: null,
      description: '图片列表，每项 {src,alt,bg}，至少 2 张（少 2 张组件抛错）' },
    { name: 'height', type: 'number', required: false, default: 1000, enum: null,
      description: '画布高度（用户单位，677 画布下的设计高度）' },
    { name: 'perFrame', type: 'number', required: false, default: 'token:motion.pace.carousel', enum: null,
      description: '每帧停留秒数，一圈 = 张数 × 本值' },
    { name: 'showDots', type: 'boolean', required: false, default: true, enum: null,
      description: '是否画指示器圆点（圆点与图带共享同一时钟，开了就必须对齐）' },
    { name: 'dotColor', type: 'string', required: false, default: 'token:color.media', enum: null,
      description: '指示器圆点颜色，照片上要高对比' },
  ],
  'auto-carousel': [
    { name: 'images', type: 'array', required: true, default: null, enum: null,
      description: '图片列表，每项 {src,alt,bg,href,target}，至少 2 张（少 2 张组件抛错）；href 给了则整帧可点跳外链' },
    { name: 'height', type: 'number', required: false, default: 1000, enum: null,
      description: '画布高度（用户单位，677 画布下的设计高度）' },
    { name: 'perFrame', type: 'number', required: false, default: 'token:motion.pace.carousel', enum: null,
      description: '每帧停留秒数；走带模式按帧率取档（10fps 给 0.1、12fps 给 0.083）' },
    { name: 'seamless', type: 'boolean', required: false, default: true, enum: null,
      description: 'true = 无缝回卷（N+1 段）；false = 走带（N 段，播完从头再播）' },
    { name: 'showDots', type: 'boolean', required: false, default: null, enum: null,
      description: '是否画圆点；不传时按帧数定默认（≤8 画、>8 不画）' },
    { name: 'dotColor', type: 'string', required: false, default: 'token:color.media', enum: null,
      description: '指示器圆点颜色，照片上要高对比' },
    { name: 'href', type: 'string', required: false, default: null, enum: null,
      description: '逐帧外链（写在 images[i].href）：非空字符串；锚点在 foreignObject 内，缺省不生成 <a>' },
    { name: 'target', type: 'string', required: false, default: '_blank', enum: null,
      description: '逐帧外链的 target（写在 images[i].target）：缺省 _blank；空串/null 不写该属性' },
  ],
  'snap-gallery': [
    { name: 'frames', type: 'array', required: true, default: null, enum: null,
      description: '帧列表，每项 {src,alt,bg,ratio}，至少 2 帧（第一帧 = 不透明共享画布，其余 = 透明滑帧）' },
    { name: 'ratio', type: 'number', required: true, default: null, enum: null,
      description: '高/宽比（正有限数）；同组所有帧必须与它严格相等，不等抛错' },
    { name: 'snap', type: 'boolean', required: false, default: true, enum: null,
      description: '是否开启 scroll-snap 吸附' },
    { name: 'showScrollbar', type: 'boolean', required: false, default: false, enum: null,
      description: '是否显示横向滚动条（默认藏掉）' },
  ],
  'tap-slider': [
    { name: 'images', type: 'array', required: true, default: null, enum: null,
      description: '图片列表，每项 {src,alt,bg}，至少 2 张（少 2 张组件抛错）' },
    { name: 'height', type: 'number', required: false, default: 600, enum: null,
      description: '画布高度（用户单位，677 画布下的设计高度）' },
    { name: 'transition', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '切帧淡入时长（秒）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍（借微信双击点赞刷互动数据）' },
    { name: 'dotColor', type: 'string', required: false, default: 'token:color.media', enum: null,
      description: '指示器圆点颜色，照片上要高对比' },
  ],
  'tap-switch': [
    { name: 'items', type: 'array', required: true, default: null, enum: null,
      description: '内容列表，每项 {lines|src|html,size,color,bg}，至少 2 项（少 2 项组件抛错）' },
    { name: 'images', type: 'array', required: false, default: null, enum: null,
      description: 'items 的旧参数名（图片简写）；给 items 时以 items 为准' },
    { name: 'height', type: 'number', required: false, default: 600, enum: null,
      description: '画布高度（用户单位，677 画布下的设计高度）' },
    { name: 'transition', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '切帧淡入时长（秒）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍（借微信双击点赞刷互动数据）' },
    { name: 'dotColor', type: 'string', required: false, default: 'token:color.media', enum: null,
      description: '指示器圆点颜色，照片上要高对比' },
  ],
  'reveal': [
    { name: 'coverLines', type: 'array', required: false, default: null, enum: null,
      description: '封面文案，每行一句（封面是点击热区，缺省它且没有 coverText/coverHtml 时组件抛错）' },
    { name: 'coverText', type: 'string', required: false, default: null, enum: null,
      description: '封面文案的一段文字（按字数粗切成行，与 coverLines 二选一）' },
    { name: 'coverHtml', type: 'string', required: false, default: null, enum: null,
      description: '封面文案的老写法（剥标签后按字数粗切，保留只为兼容已有 spec）' },
    { name: 'bodyLines', type: 'array', required: false, default: null, enum: null,
      description: '展开后正文，每行一句（缺省它且没有 bodyText/bodyHtml/bodyRaw 时组件抛错）' },
    { name: 'bodyText', type: 'string', required: false, default: null, enum: null,
      description: '展开后正文的一段文字（按字数粗切成行）' },
    { name: 'bodyHtml', type: 'string', required: false, default: null, enum: null,
      description: '展开后正文的老写法（剥标签后粗切；bodyRaw 才是「原样透穿」的那个）' },
    { name: 'bodyRaw', type: 'string', required: false, default: null, enum: null,
      description: '原样透穿的正文 HTML（一个字符不改，用于往里嵌另一个组件）' },
    { name: 'charsPerLine', type: 'number', required: false, default: 20, enum: null,
      description: '按字数粗切时每行几个字（只对 coverText/bodyText/bodyHtml 生效）' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.dur.expand', enum: null,
      description: '展开动画时长（秒）' },
    { name: 'easing', type: 'boolean', required: false, default: true, enum: null,
      description: '是否用贝塞尔缓动（false = 线性）' },
    { name: 'collapsedHeight', type: 'number', required: false, default: null, enum: null,
      description: '折叠段高度（px）；不传按封面行数 × 行高 + 上下内边距算' },
    { name: 'expandedHeight', type: 'number', required: false, default: null, enum: null,
      description: '正文段高度（px）；不传按正文行数 × 行高 + 上下内边距算' },
    { name: 'pad', type: 'number', required: false, default: 'token:space.xl', enum: null,
      description: '封面上下内边距（px）' },
    { name: 'coverBg', type: 'string', required: false, default: 'token:color.night.bg', enum: null,
      description: '封面底色（深底一族）' },
    { name: 'coverColor', type: 'string', required: false, default: 'token:color.night.ink', enum: null,
      description: '封面文字颜色' },
    { name: 'coverSize', type: 'number', required: false, default: 'token:type.lead.size', enum: null,
      description: '封面字号（px，1:1 画布下即最终视觉字号）' },
    { name: 'bodyBg', type: 'string', required: false, default: 'token:color.paper.bg', enum: null,
      description: '正文段底色' },
    { name: 'bodyColor', type: 'string', required: false, default: 'token:color.paper.ink', enum: null,
      description: '正文文字颜色' },
    { name: 'bodySize', type: 'number', required: false, default: 'token:type.para.size', enum: null,
      description: '正文字号（px，贴近微信正文的 15–16px）' },
    { name: 'bounce', type: 'boolean', required: false, default: false, enum: null,
      description: '展开到位后是否过冲一截再落回（回弹）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'card-flip': [
    { name: 'cards', type: 'array', required: false, default: null, enum: null,
      description: '牌列表，每项 {frontLines,backLines}；不给它时必须用 frontLines + backLines 这一对' },
    { name: 'frontLines', type: 'array', required: false, default: null, enum: null,
      description: '正面文案，每行一句（与 backLines 成对给出）' },
    { name: 'frontText', type: 'string', required: false, default: null, enum: null,
      description: '正面文案的一段文字（按字数粗切成行）' },
    { name: 'frontHtml', type: 'string', required: false, default: null, enum: null,
      description: '正面文案的老写法（剥标签后粗切）' },
    { name: 'backLines', type: 'array', required: false, default: null, enum: null,
      description: '背面（答案）文案，每行一句' },
    { name: 'backText', type: 'string', required: false, default: null, enum: null,
      description: '背面文案的一段文字（按字数粗切成行）' },
    { name: 'backHtml', type: 'string', required: false, default: null, enum: null,
      description: '背面文案的老写法（剥标签后粗切）' },
    { name: 'charsPerLine', type: 'number', required: false, default: 20, enum: null,
      description: '按字数粗切时每行几个字' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '正面渐隐时长（秒）' },
    { name: 'width', type: 'number', required: false, default: 677, enum: null,
      description: '牌面宽度（用户单位；画布宽固定 677，一般不用改）' },
    { name: 'height', type: 'number', required: false, default: 400, enum: null,
      description: '每张牌的高度（px），多张牌等高竖排' },
    { name: 'pad', type: 'number', required: false, default: 'token:space.2xl', enum: null,
      description: '文字块的垂直居中内边距基准（px）' },
    { name: 'frontBg', type: 'string', required: false, default: 'token:color.night.bg', enum: null,
      description: '正面底色（深底一族）' },
    { name: 'backBg', type: 'string', required: false, default: 'token:color.paper.bg', enum: null,
      description: '背面底色（浅底一族）' },
    { name: 'frontColor', type: 'string', required: false, default: 'token:color.night.ink', enum: null,
      description: '正面文字颜色' },
    { name: 'backColor', type: 'string', required: false, default: 'token:color.paper.ink', enum: null,
      description: '背面文字颜色' },
    { name: 'frontSize', type: 'number', required: false, default: 'token:type.title.size', enum: null,
      description: '正面字号（px）' },
    { name: 'backSize', type: 'number', required: false, default: 'token:type.lead.size', enum: null,
      description: '背面字号（px）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'layer-reveal': [
    { name: 'layers', type: 'array', required: true, default: null, enum: null,
      description: '层列表，每项 {lines|src|html,size,color,bg}，至少 2 层（少 2 层组件抛错）' },
    { name: 'height', type: 'number', required: false, default: 400, enum: null,
      description: '每层高度（px），所有层等高叠在同一位置' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '揭一层动画的时长（秒）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'wipe-reveal': [
    { name: 'bands', type: 'number', required: false, default: 3, enum: null,
      description: '不透明带条数（≥1，非法值组件抛错）；点一次擦掉一条' },
    { name: 'content', type: 'object', required: true, default: null, enum: null,
      description: '被擦出来的内容 {lines|src|html,size,color,bg}；什么都不给组件抛错' },
    { name: 'cover', type: 'string', required: false, default: 'token:color.night.bg', enum: null,
      description: '遮盖带的底色' },
    { name: 'height', type: 'number', required: false, default: 600, enum: null,
      description: '画布高度（px）' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '擦一条的时长（秒）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'frame-anim': [
    { name: 'frames', type: 'array', required: true, default: null, enum: null,
      description: '帧列表，每项 {lines|src|html,size,color,bg}，至少 2 帧（少 2 帧组件抛错）' },
    { name: 'height', type: 'number', required: false, default: 600, enum: null,
      description: '画布高度（px）' },
    { name: 'perFrame', type: 'number', required: false, default: 0.5, enum: null,
      description: '每帧停留秒数，一圈 = 帧数 × 本值' },
    { name: 'loop', type: 'boolean', required: false, default: true, enum: null,
      description: '是否循环播放（false = 只播一遍）' },
    { name: 'begin', type: 'string', required: false, default: '0s', enum: null,
      description: '动画起始时刻（SMIL begin 写法，如 "0s" / "click"）' },
  ],
  'popup-card': [
    { name: 'coverLines', type: 'array', required: true, default: null, enum: null,
      description: '封面文案，每行一句（封面是点击热区，缺省组件抛错）' },
    { name: 'popupLines', type: 'array', required: false, default: null, enum: null,
      description: '弹窗内容，每行一句；不传就是一块纯色弹窗' },
    { name: 'height', type: 'number', required: false, default: 800, enum: null,
      description: '封面与弹窗同高（px）' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '弹出/收回动画时长（秒）' },
    { name: 'pad', type: 'number', required: false, default: 'token:space.2xl', enum: null,
      description: '文字块垂直居中的内边距基准（px）' },
    { name: 'coverBg', type: 'string', required: false, default: 'token:color.night.bg', enum: null,
      description: '封面底色' },
    { name: 'coverColor', type: 'string', required: false, default: 'token:color.night.ink', enum: null,
      description: '封面文字颜色' },
    { name: 'coverSize', type: 'number', required: false, default: 'token:type.title.size', enum: null,
      description: '封面字号（px）' },
    { name: 'popupBg', type: 'string', required: false, default: 'token:color.paper.bg', enum: null,
      description: '弹窗底色' },
    { name: 'popupColor', type: 'string', required: false, default: 'token:color.paper.ink', enum: null,
      description: '弹窗文字颜色' },
    { name: 'popupSize', type: 'number', required: false, default: 'token:type.lead.size', enum: null,
      description: '弹窗字号（px）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'nested-reveal': [
    { name: 'inner', type: 'object', required: true, default: null, enum: null,
      description: '内层块规格（目前仅支持 type:"reveal"），缺省或类型不对组件抛错' },
    { name: 'coverLines', type: 'array', required: false, default: null, enum: null,
      description: '外层封面文案，每行一句（缺省且没有 coverText 时组件抛错）' },
    { name: 'coverText', type: 'string', required: false, default: null, enum: null,
      description: '外层封面文案的一段文字（按字数粗切成行）' },
    { name: 'charsPerLine', type: 'number', required: false, default: 20, enum: null,
      description: '按字数粗切时每行几个字' },
    { name: 'collapsedHeight', type: 'number', required: false, default: null, enum: null,
      description: '外层封面段高度（px）；不传按封面行数 × 行高 + 上下内边距算' },
    { name: 'coverSize', type: 'number', required: false, default: 'token:type.lead.size', enum: null,
      description: '外层封面字号（px），必须与 reveal 的同名默认值逐位相同否则展开时错位' },
    { name: 'pad', type: 'number', required: false, default: 'token:space.xl', enum: null,
      description: '外层封面上下内边距（px）' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.dur.expand', enum: null,
      description: '展开动画时长（秒），透传给内层 reveal' },
    { name: 'easing', type: 'boolean', required: false, default: true, enum: null,
      description: '是否用贝塞尔缓动，透传给内层 reveal' },
    { name: 'bounce', type: 'boolean', required: false, default: false, enum: null,
      description: '展开到位后是否过冲一截再落回，透传给内层 reveal' },
    { name: 'coverBg', type: 'string', required: false, default: 'token:color.night.bg', enum: null,
      description: '外层封面底色，透传给内层 reveal' },
    { name: 'coverColor', type: 'string', required: false, default: 'token:color.night.ink', enum: null,
      description: '外层封面文字颜色，透传给内层 reveal' },
    { name: 'bodyBg', type: 'string', required: false, default: 'token:color.paper.bg', enum: null,
      description: '外层正文段底色，透传给内层 reveal' },
    { name: 'bodyColor', type: 'string', required: false, default: 'token:color.paper.ink', enum: null,
      description: '外层正文文字颜色，透传给内层 reveal' },
    { name: 'bodySize', type: 'number', required: false, default: 'token:type.para.size', enum: null,
      description: '外层正文字号（px），透传给内层 reveal' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'parallax-scroll': [
    { name: 'layers', type: 'array', required: true, default: null, enum: null,
      description: '层列表，每项 {src,html,bg,speed}，至少 2 层（少 2 层组件抛错）' },
    { name: 'height', type: 'number', required: false, default: 500, enum: null,
      description: '画布高度（px）' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.pace.parallax', enum: null,
      description: '基准一圈时长（秒）；speed=1 的那层用这个时长' },
    { name: 'tilt', type: 'number', required: false, default: 0, enum: null,
      description: 'skewX 倾斜角度（度，往复扫）；宜小（≤2°），大了会在视口两侧露底' },
  ],
  'motion-in': [
    { name: 'items', type: 'array', required: true, default: null, enum: null,
      description: '内容列表，每项 {lines|src|html,size,color,bg,width}，至少 1 项（空组件抛错）' },
    { name: 'effect', type: 'string', required: false, default: 'slide-up',
      enum: ['rotate', 'slide-up', 'slide-left', 'zoom', 'fade'],
      description: '入场动效种类；非法值组件抛错' },
    { name: 'trigger', type: 'string', required: false, default: 'loop',
      enum: ['loop', 'load', 'click', 'touch'],
      description: '触发时机；click 模式下 stagger 不级联（点第 1 项只触发第 1 项）' },
    { name: 'stagger', type: 'number', required: false, default: 'token:motion.stagger.item', enum: null,
      description: '每项的错峰起步间隔（秒）' },
    { name: 'cycle', type: 'number', required: false, default: 6, enum: null,
      description: 'loop 模式下一轮的时长（秒）；入场段占其中 2%–50%' },
    { name: 'dur', type: 'number', required: false, default: 0.8, enum: null,
      description: '入场动画时长（秒），loop 模式下按它与 cycle 的比例算相位' },
    { name: 'gap', type: 'number', required: false, default: 'token:space.xl', enum: null,
      description: '各项之间的横向间距（px）' },
    { name: 'height', type: 'number', required: false, default: 400, enum: null,
      description: '画布高度（px）' },
  ],
  'auto-motion': [
    { name: 'items', type: 'array', required: true, default: null, enum: null,
      description: '内容列表，每项 {lines|src|html,size,color,bg}，至少 1 项；switch 恰好 2 项（空 / 数量不符组件抛错）' },
    { name: 'effect', type: 'string', required: false, default: 'scale-in',
      enum: ['scale-in', 'scale-out', 'center-shrink', 'rotate-out', 'slide-out',
        'shake-out', 'stamp-in', 'limited', 'switch'],
      description: '动效预设；非法值组件抛错' },
    { name: 'trigger', type: 'string', required: false, default: 'auto',
      enum: ['auto', 'click'],
      description: 'auto 加载即播；click 每个 item 的动画 g 内自带全舞台透明热区' },
    { name: 'mode', type: 'string', required: false, default: 'scale',
      enum: ['scale', 'rotate', 'fade'],
      description: 'switch 专用：A 层退场变换（scale / rotate / fade）；底层 B 始终静态' },
    { name: 'dur', type: 'number', required: false, default: 0.8, enum: null,
      description: '单次动画时长（秒）；switch 默认 token:motion.dur.switch，且只控制 A 的淡出段' },
    { name: 'delay', type: 'number', required: false, default: 0, enum: null,
      description: '整体起步延迟（秒，非负）；item.delay 可逐项覆盖' },
    { name: 'hold', type: 'number', required: false, default: 2, enum: null,
      description: 'limited 的停留时长；switch 中 A 淡出到 0 后停多久再开始淡回（秒，switch 可为 0）' },
    { name: 'cycle', type: 'number', required: false, default: 6, enum: null,
      description: 'loop 一轮时长；switch 为 A→B→A 总时长，必须大于 dur + hold（否则组件抛错）；A 的淡回时长 = cycle - dur - hold' },
    { name: 'loop', type: 'boolean', required: false, default: false, enum: null,
      description: 'true 时 repeatCount=indefinite；switch 点击启动后循环，其余 click+loop 抛错' },
    { name: 'stagger', type: 'number', required: false, default: 'token:motion.stagger.item', enum: null,
      description: '非 switch 多 item 的逐项起步间隔（秒，非负）' },
    { name: 'easing', type: 'boolean', required: false, default: true, enum: null,
      description: 'true = calcMode="spline" + token 曲线；false = linear 且不带 keySplines' },
    { name: 'direction', type: 'string', required: false, default: 'left',
      enum: ['left', 'right', 'up', 'down'],
      description: 'slide-out 的位移方向；非法值组件抛错' },
    { name: 'distance', type: 'number', required: false, default: 677, enum: null,
      description: 'slide-out 的位移距离（px，正数）；item.distance 可覆盖' },
    { name: 'angle', type: 'number', required: false, default: -180, enum: null,
      description: 'rotate-out 的终点角度（度）；switch rotate 默认 -90；item.angle 可覆盖' },
    { name: 'from', type: 'number', required: false, default: null, enum: null,
      description: 'scale 类起点；按 effect 取默认（scale-in 0.6 / scale-out 1 / center-shrink 1 / stamp-in 2 / switch 1）' },
    { name: 'to', type: 'number', required: false, default: null, enum: null,
      description: 'scale 类终点；按 effect 取默认（scale-in 1 / scale-out 0.6 / center-shrink 0.8 / stamp-in 1 / switch 1.2）' },
    { name: 'height', type: 'number', required: false, default: 500, enum: null,
      description: '画布高度（px，正数）；同时写进 viewBox 与 height 属性' },
    { name: 'width', type: 'number', required: false, default: 677, enum: null,
      description: '画布宽度（px，正数）；同时写进 viewBox 与 width 属性' },
  ],
  'danmaku': [
    { name: 'items', type: 'array', required: true, default: null, enum: null,
      description: '弹幕列表，每项 {text,bg,color,size}，至少 1 条（空组件抛错，text 为空也抛错）' },
    { name: 'src', type: 'string', required: false, default: null, enum: null,
      description: '底图地址；不给就是一块纯色底' },
    { name: 'height', type: 'number', required: false, default: 500, enum: null,
      description: '画布高度（px）' },
    { name: 'tracks', type: 'number', required: false, default: 4, enum: null,
      description: '轨道数（≥1，非法值组件抛错）；第 i 条占第 i%tracks 条轨道' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.pace.danmaku', enum: null,
      description: '基准时长（秒）；每条按 0.8–1.2 倍抖动，节奏不整齐' },
    { name: 'bg', type: 'string', required: false, default: 'token:color.night.bg', enum: null,
      description: '底色' },
    { name: 'color', type: 'string', required: false, default: 'token:color.night.ink', enum: null,
      description: '弹幕文字颜色' },
    { name: 'size', type: 'number', required: false, default: 'token:type.lead.size', enum: null,
      description: '弹幕字号（px），气泡宽度按字数 × 字号算' },
  ],
  'svg-card': [
    { name: 'items', type: 'array', required: true, default: null, enum: null,
      description: '条目列表，每项 {text,size,color}，至少 1 条（空或某条 text 为空组件抛错）' },
    { name: 'title', type: 'string', required: false, default: null, enum: null,
      description: '卡片标题；不给就没有标题行' },
    { name: 'height', type: 'number', required: false, default: 720, enum: null,
      description: '卡片高度（px）；内容装不下时组件抛错' },
    { name: 'bg', type: 'string', required: false, default: 'token:color.paper.bg', enum: null,
      description: '卡片底色' },
    { name: 'image', type: 'string', required: false, default: null, enum: null,
      description: '背景图地址；给了则底色透出、图片做卡片底' },
    { name: 'imageBg', type: 'string', required: false, default: 'token:color.placeholder', enum: null,
      description: '背景图未加载时的占位底色' },
    { name: 'scrim', type: 'string', required: false, default: null, enum: null,
      description: '图上的遮罩色（压在图上让文字可读）；只在有 image 时才生效' },
    { name: 'rx', type: 'number', required: false, default: 'token:radius.card', enum: null,
      description: '卡片圆角（用户单位）' },
    { name: 'stroke', type: 'string', required: false, default: null, enum: null,
      description: '卡片描边色；不给就不描边' },
    { name: 'dash', type: 'string', required: false, default: null, enum: null,
      description: '描边的虚线样式（如 "4 2"）' },
    { name: 'titleSize', type: 'number', required: false, default: 'token:type.title.size', enum: null,
      description: '标题字号（px）' },
    { name: 'titleColor', type: 'string', required: false, default: 'token:color.paper.ink', enum: null,
      description: '标题文字颜色' },
    { name: 'dur', type: 'number', required: false, default: 'token:motion.pace.cardReveal', enum: null,
      description: '逐条点亮的共享时钟周期（秒）' },
    { name: 'dim', type: 'number', required: false, default: 0.25, enum: null,
      description: '未点亮条目的暗度（0–1）' },
    { name: 'loop', type: 'boolean', required: false, default: true, enum: null,
      description: '点亮动画是否循环播放' },
    { name: 'pad', type: 'number', required: false, default: 'token:space.4xl', enum: null,
      description: '卡片上下留白（px）' },
    { name: 'gap', type: 'number', required: false, default: 'token:space.lg', enum: null,
      description: '标题与各条目之间的行间距（px）' },
  ],
  'image-card': [
    { name: 'src', type: 'string', required: true, default: null, enum: null,
      description: '图片地址（https / dataURL / mmbiz 都行）；缺省组件抛错' },
    { name: 'ratio', type: 'number', required: false, default: null, enum: null,
      description: '高/宽比；与 height **二选一**（都给或都不给组件抛错）' },
    { name: 'height', type: 'number', required: false, default: null, enum: null,
      description: '画布高度（px）；与 ratio **二选一**（都给或都不给组件抛错）' },
    { name: 'carrier', type: 'string', required: false, default: 'fo', enum: ['fo', 'svg'],
      description: '承载路线：fo = foreignObject 背景图（真机验证过，默认）；svg = 根 svg 扛背景图（需显式 opt-in）' },
    { name: 'alt', type: 'string', required: false, default: '插图', enum: null,
      description: '无障碍替代文字（落在最外层 svg 的 aria-label 上）' },
    { name: 'bg', type: 'string', required: false, default: 'token:color.placeholder', enum: null,
      description: '图片未加载时的占位底色' },
    { name: 'seam', type: 'string', required: false, default: null, enum: null,
      description: '负 margin 拼缝（如 "-0.33vw"），多卡叠放时互相咬合用' },
    { name: 'radius', type: 'number', required: false, default: null, enum: null,
      description: '圆角；**当前收下但不实现**（传了会被忽略）' },
  ],
  'ghost-links': [
    { name: 'src', type: 'string', required: true, default: null, enum: null,
      description: '底图地址（图标全画在这张图里）；缺省组件抛错' },
    { name: 'height', type: 'number', required: true, default: null, enum: null,
      description: '底图高（= viewBox 高，调用方按设计稿比例算好）；缺省或非有限数组件抛错' },
    { name: 'links', type: 'array', required: true, default: null, enum: null,
      description: '隐形外链列表，每项 {href,target,x,y,width,height}，1–8 条（超量组件抛错）' },
    { name: 'columns', type: 'string', required: false, default: 'auto', enum: ['auto'],
      description: '列宽分配方式；只支持 auto（按 links 数量均分），其它值组件抛错' },
  ],
  'zone-flip': [
    { name: 'states', type: 'array', required: true, default: null, enum: null,
      description: '状态图列表，每项 {src}，至少 2 个（少于 2 个组件抛错）' },
    { name: 'zones', type: 'array', required: true, default: null, enum: null,
      description: '图上热区列表，每项 {x,y,width,height,target}；空组件抛错，几何重叠也抛错' },
    { name: 'height', type: 'number', required: true, default: null, enum: null,
      description: '画布高（= viewBox 高，调用方按设计稿比例算好）；缺省或非有限数组件抛错' },
    { name: 'fade', type: 'number', required: false, default: 'token:motion.pace.zoneFade', enum: null,
      description: '态切换的渐变时长（秒）' },
    { name: 'once', type: 'boolean', required: false, default: false, enum: null,
      description: '点过的热区是否灭区（点一次即失效）' },
    { name: 'float', type: 'object', required: false, default: null, enum: null,
      description: '轻摇参数 {axis,dx,dy,dur}；不给就不摇' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'clip-reveal': [
    { name: 'coverSrc', type: 'string', required: true, default: null, enum: null,
      description: '折叠态露出的封面图地址；缺省组件抛错' },
    { name: 'fullSrc', type: 'string', required: true, default: null, enum: null,
      description: '展开后露出的全图地址；缺省组件抛错' },
    { name: 'coverH', type: 'number', required: true, default: null, enum: null,
      description: '封面高（px，677 画布下的设计高度）；缺省或非正数组件抛错' },
    { name: 'fullH', type: 'number', required: true, default: null, enum: null,
      description: '全图高（含封面那一段，px）；缺省或非正数组件抛错' },
    { name: 'coverW', type: 'number', required: false, default: null, enum: null,
      description: '封面宽；给了必须等于 677（画布宽），其它值组件抛错' },
    { name: 'fullW', type: 'number', required: false, default: null, enum: null,
      description: '全图宽；给了必须等于 677（画布宽），其它值组件抛错' },
    { name: 'dur', type: 'any', required: false, default: 'token:motion.dur.open', enum: null,
      description: '展开的**有效**时长（秒，数字或 "1.2s" 字符串）' },
    { name: 'easing', type: 'any', required: false, default: 'token:motion.curve.inOut', enum: null,
      description: '缓动曲线字符串（贝塞尔四值）或 false 关闭缓动' },
    { name: 'gapTop', type: 'number', required: false, default: 0, enum: null,
      description: '封面与全图之间的拼缝微调（px，非负）' },
    { name: 'gapBottom', type: 'number', required: false, default: 0, enum: null,
      description: '裁剪窗底边再收的量（px，非负）' },
    { name: 'hotzone', type: 'string', required: false, default: 'auto', enum: ['auto'],
      description: 'auto = 组件生成灭区热区；null = 调用方自己给热区' },
    { name: 'once', type: 'boolean', required: false, default: true, enum: null,
      description: '展开是否一次性（true = 误触第二次无反应）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'dismiss-overlay': [
    { name: 'src', type: 'string', required: true, default: null, enum: null,
      description: '浮层底图地址；缺省组件抛错' },
    { name: 'viewH', type: 'number', required: true, default: null, enum: null,
      description: '浮层卡高（px，677 画布下的设计高度）；缺省或非正数组件抛错' },
    { name: 'viewW', type: 'number', required: false, default: 677, enum: null,
      description: '浮层卡宽；给了必须等于 677（画布宽），其它值组件抛错' },
    { name: 'growPct', type: 'number', required: true, default: null, enum: null,
      description: '放大量（**倍数**口径，6.969 = 696.9%）；缺省或非正数组件抛错' },
    { name: 'growDur', type: 'number', required: false, default: 'token:motion.dur.grow', enum: null,
      description: '放大的有效时长（秒）' },
    { name: 'fadeDur', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '渐隐时长（秒）' },
    { name: 'slideX', type: 'number', required: true, default: null, enum: null,
      description: '左移量（用户单位，负数向左）；缺省或非有限数组件抛错' },
    { name: 'slideDelay', type: 'number', required: false, default: 'token:motion.dur.switch', enum: null,
      description: '淡出结束后多久开始左移（秒，非负）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍' },
  ],
  'spacer-collapse': [
    { name: 'height', type: 'number', required: false, default: 100000, enum: null,
      description: '占位高度（用户单位，正有限数）——先按它把版面撑开' },
    { name: 'delay', type: 'number', required: false, default: 0.3, enum: null,
      description: '加载后多久开始塌陷（秒，非负）' },
    { name: 'dur', type: 'any', required: false, default: '0.01s', enum: null,
      description: '塌陷时长（数字或 "0.01s" 字符串）；默认极短，读者看不到动画' },
  ],
  'door-reveal': [
    { name: 'src', type: 'string', required: true, default: null, enum: null,
      description: '底图地址（门滑走后露出的图）；缺省组件抛错' },
    { name: 'leftSrc', type: 'string', required: false, default: null, enum: null,
      description: '左门图地址；缺省 = src。两扇门各用整图尺寸裁自己那一半' },
    { name: 'rightSrc', type: 'string', required: false, default: null, enum: null,
      description: '右门图地址；缺省 = src' },
    { name: 'height', type: 'number', required: true, default: null, enum: null,
      description: '画布高（= viewBox 高，底图与两扇门共用）；缺省或非有限正数组件抛错' },
    { name: 'bg', type: 'string', required: false, default: 'token:color.placeholder', enum: null,
      description: '图片未加载时的占位底色' },
    { name: 'alt', type: 'string', required: false, default: '双开门揭晓', enum: null,
      description: '无障碍替代文字（落在最外层 svg 的 aria-label 上）' },
    { name: 'dur', type: 'number', required: false, default: 0.6, enum: null,
      description: '单扇门滑走时长（秒，有限正数）；左门 -677、右门 +677' },
    { name: 'easing', type: 'any', required: false, default: 'token:motion.curve.inOut', enum: null,
      description: '缓动曲线字符串（贝塞尔四值，calcMode="spline"）或 false（linear，不带 keySplines）' },
    { name: 'trigger', type: 'string', required: false, default: 'click', enum: ['click', 'dblclick', 'touchstart'],
      description: '触发方式；dblclick = 拍一拍，touchstart = 按下即触发' },
    { name: 'mode', type: 'string', required: false, default: 'independent', enum: ['independent'],
      description: '两扇门各自独立点击（SMIL 无 id 时单点双开不可行，详见组件头注释）；其它值抛错' },
  ],
  'layout-box': [
    { name: 'items', type: 'array', required: true, default: null, enum: null,
      description: '图卡列表，每项 {src,alt,bg,href,target,title,text}，2–6 项（少于 2 / 多于 6 组件抛错）' },
    { name: 'columns', type: 'number', required: false, default: null, enum: null,
      description: '等分列数（2–4 的整数）。静态布局（scroll:false）必须等于 items.length（不传 = min(items.length, 4)；5–6 项静态放不下，需用 scroll:true）；scroll:true 时可不传（= min(items.length, 2)）且可小于 items.length；非法值组件抛错' },
    { name: 'gap', type: 'number', required: false, default: 2, enum: null,
      description: '格间距（容器宽百分比，0–20）；最后一格不带 margin-right，总宽恰好 100%' },
    { name: 'height', type: 'number', required: true, default: null, enum: null,
      description: '图片高度（px，有限正数）；图片 object-fit:cover 铺满格子' },
    { name: 'scroll', type: 'boolean', required: false, default: false, enum: null,
      description: '是否开容器内横向滚动（overflow-x:scroll + scroll-snap）。默认 false = 静态等分一行，此时 columns 必须等于 items.length；5–6 项或列数少于项数时必须开 scroll:true' },
    { name: 'snap', type: 'boolean', required: false, default: null, enum: null,
      description: 'scroll 时是否吸附到整格（默认 true）；不传时跟着 scroll 走' },
    { name: 'showScrollbar', type: 'boolean', required: false, default: false, enum: null,
      description: 'scroll 时是否显示横向滚动条（默认藏掉）' },
    { name: 'caption', type: 'boolean', required: false, default: true, enum: null,
      description: '是否渲染每格的 title/text 标题说明（false = 纯图墙）' },
  ],
};

// 每个组件的**最小可渲染**示例（必须能过 renderBlock）。
//
// 为什么要有：能力清单是给 Agent 照着抄的，一个不能跑的示例比没有示例更糟。
// 所以每个 example 都会被 tests/t_skill_capabilities.js 真渲染一遍。
const EXAMPLES = {
  'drag-carousel': { type: 'drag-carousel', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], height: 400 },
  'swipe-gallery': { type: 'swipe-gallery', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], height: 500 },
  'auto-carousel': { type: 'auto-carousel', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], height: 500 },
  'snap-gallery': { type: 'snap-gallery', frames: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], ratio: 0.75 },
  'tap-slider': { type: 'tap-slider', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], height: 400 },
  'tap-switch': { type: 'tap-switch', items: [{ lines: ['一'] }, { lines: ['二'] }], height: 400 },
  'reveal': { type: 'reveal', coverLines: ['封面'], bodyLines: ['正文'] },
  'card-flip': { type: 'card-flip', cards: [{ frontLines: ['问'], backLines: ['答'] }] },
  'layer-reveal': { type: 'layer-reveal', layers: [{ lines: ['一'] }, { lines: ['二'] }] },
  'wipe-reveal': { type: 'wipe-reveal', content: { lines: ['内容'] }, bands: 2 },
  'frame-anim': { type: 'frame-anim', frames: [{ lines: ['一'] }, { lines: ['二'] }] },
  'popup-card': { type: 'popup-card', coverLines: ['封面'], popupLines: ['弹窗'] },
  'nested-reveal': { type: 'nested-reveal', coverLines: ['外层'], inner: { type: 'reveal', coverLines: ['内层封面'], bodyLines: ['内层正文'] } },
  'parallax-scroll': { type: 'parallax-scroll', layers: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }] },
  'motion-in': { type: 'motion-in', items: [{ lines: ['一'] }, { lines: ['二'] }] },
  'auto-motion': { type: 'auto-motion', effect: 'scale-in', items: [{ lines: ['一'] }] },
  'danmaku': { type: 'danmaku', items: [{ text: '第一条弹幕' }] },
  'svg-card': { type: 'svg-card', title: '标题', items: [{ text: '一' }, { text: '二' }] },
  'image-card': { type: 'image-card', src: 'https://mmbiz.qpic.cn/a.png', height: 300 },
  'ghost-links': { type: 'ghost-links', src: 'https://mmbiz.qpic.cn/a.png', height: 200, links: [{ href: 'https://example.com' }] },
  'zone-flip': {
    type: 'zone-flip',
    states: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }],
    zones: [{ x: 0, y: 0, width: 100, height: 100, target: 1 }],
    height: 400,
  },
  'clip-reveal': {
    type: 'clip-reveal',
    coverSrc: 'https://mmbiz.qpic.cn/a.png',
    coverH: 120,
    fullSrc: 'https://mmbiz.qpic.cn/b.png',
    fullH: 800,
  },
  'dismiss-overlay': {
    type: 'dismiss-overlay',
    src: 'https://mmbiz.qpic.cn/a.png',
    viewH: 600,
    growPct: 2,
    slideX: -200,
  },
  'spacer-collapse': { type: 'spacer-collapse', height: 1000 },
  'door-reveal': {
    type: 'door-reveal',
    src: 'https://mmbiz.qpic.cn/a.png',
    height: 400,
  },
  'layout-box': {
    type: 'layout-box',
    items: [
      { src: 'https://mmbiz.qpic.cn/a.png', title: '一' },
      { src: 'https://mmbiz.qpic.cn/b.png', title: '二' },
    ],
    height: 240,
  },
};

// 一句话说明（CLI 表格与 JSON 的 summary 字段用）。
// 写的是「这个组件解决什么问题」，不是「它是干什么的」——后者等于复述中文名。
const SUMMARIES = {
  'drag-carousel': '正文流里真手指拖拽的图册（横向/纵向原生滚动 + 吸附 + 多帧/预感应，零 JS）',
  'swipe-gallery': 'SVG 内的自动渐现渐隐图册（SMIL 模拟，需嵌在 SVG 里时用）',
  'auto-carousel': 'SMIL 自动轮播（可逐帧外链）；seamless:false 时当序列帧走带自播',
  'snap-gallery': '标题/画布钉住 + 透明滑帧手滑的共享画布轮播',
  'tap-slider': '点底部指示器切帧的图片切换（tap-switch 的图片简写）',
  'tap-switch': '点热区切换任意内容（文字 / 图片 / 自定义 HTML）',
  'reveal': '点击展开/收起：正文自上而下揭开，把下方内容推下去',
  'card-flip': '正面渐隐露出答案（答题 / 翻牌场景）',
  'layer-reveal': 'N 层内容叠放，点一次揭一层',
  'wipe-reveal': '内容上盖 N 条不透明带，点一次擦掉一条',
  'frame-anim': '序列帧自播（GIF 替代，微信不压 GIF 质）',
  'popup-card': '封面盖着，点一下弹出海报，点返回区收回',
  'nested-reveal': '外层展开后里面还能再展开一次（两层各自独立）',
  'parallax-scroll': '多层以不同速度自动平移，制造景深',
  'motion-in': '内容旋转 / 滑出 / 淡入 / 缩放着进来',
  'auto-motion': '9 种自动编排动效：缩放 / 旋转 / 位移 / 抖动 / 盖章 / 限时 / 切层（switch 为点击后自动回位：A 淡出 dur 秒 + 停 hold 秒 + 淡回 cycle − dur − hold 秒）',
  'danmaku': '文字气泡从右往左飘过，叠在底图上',
  'svg-card': '纯 SVG 图解卡：逐条点亮、定时循环、零点击',
  'image-card': '通栏长图 / 全宽图块（图占满正文框）',
  'ghost-links': '尾部一张底图 + 若干隐形外链热区',
  'zone-flip': '点图上不同区域切到对应状态图，N 态互斥',
  'clip-reveal': '折叠露封面，点击后超慢 width 扩张把长图展开',
  'dismiss-overlay': '大负 margin 盖住第一屏，点击后 zoom+slide+fade 退场',
  'spacer-collapse': '先撑开版面再收掉占位高度，锁滚动位置防内容跳动',
  'door-reveal': '两扇半门盖住底图，点哪扇哪扇滑走（两扇各点一次）',
  'layout-box': '2–6 张图卡按等分列宽排一行，可横向滑动 / 吸附，带标题说明与外链',
};

// ── 主题 schema ──
//
// tokens 取自 T.BASE 的**可主题化根**，逐个深拷贝——深拷贝是为了不带进
// getter / 函数（否则 JSON.stringify 会炸或把不可枚举的控制面混进去）。
//
// 「fixedRoots」写的是**不可主题化**的根：article（画布与平台几何）与
// shell（预览外壳）。它们与 themeableRoots 一起构成「哪些根能改」的完整答案。
function themeSchema() {
  const tokens = {};
  for (const root of T.THEMEABLE_ROOTS) {
    tokens[root] = JSON.parse(JSON.stringify(T.BASE[root]));
  }
  return {
    themeableRoots: T.THEMEABLE_ROOTS.slice(),
    fixedRoots: T.FIXED_ROOTS.slice(),
    tokens: tokens,
    notes: 'theme 只接受这 5 个根；article（画布与平台几何）与 shell（预览外壳）是硬约束，改了直接报 THEME_NOT_ALLOWED。'
      + '颜色不校验格式（#hex / rgba(...) / var(--x) 都放行），只校验值的类型。'
      + 'tokens 里的值是**基准值**（T.BASE），传进 theme 时按路径深合并，'
      + '未提及的键保持基准值。',
  };
}

// ── 块级 schema ──
//
// fields 直接来自 render.js 的 RESERVED_KEYS（import，不复制）。
// precedence 是 props 的五层覆盖顺序（低 → 高）。
// errors 是这一层可能抛出的错误码全集。
function blockSchema() {
  return {
    fields: R.RESERVED_KEYS.slice(),
    precedence: ['component-default', 'alias-preset', 'preset', 'props', 'overrides'],
    raw: {
      fields: ['rawHtml', 'rawSvg'],
      conflictWith: ['type', 'preset', 'overrides'],
    },
    style: {
      maxLength: R.STYLE_MAX_LEN,
      escaped: true,
    },
    errors: [
      'THEME_INVALID',
      'THEME_NOT_ALLOWED',
      'THEME_UNKNOWN_PATH',
      'THEME_TYPE_MISMATCH',
      'PRESET_TYPE_MISMATCH',
      'PRESET_INVALID',
      'OVERRIDES_INVALID',
      'STYLE_INVALID',
      'RAW_CONFLICT',
      'RAW_INVALID',
    ],
  };
}

// 单个组件的能力对象。
function componentOf(type) {
  const meta = A.COMPONENT_META[type] || {};
  const al = A.aliasesOf(type);
  return {
    type: type,
    displayName: meta.displayName || type,
    summary: SUMMARIES[type] || '',
    freedom: meta.freedom || 'medium',
    aliases: {
      names: al.names.slice(),
      ids: al.ids.slice(),
      en: al.en.slice(),
    },
    props: JSON.parse(JSON.stringify(PROPS[type] || [])),
    example: JSON.parse(JSON.stringify(EXAMPLES[type] || null)),
  };
}

// 完整能力清单。
//
// 组件顺序 = R.listComponents() 的字典序（稳定输出）。
function capabilities() {
  return {
    version: 1,
    generatedBy: 'mp-wechat-layout',
    theme: themeSchema(),
    block: blockSchema(),
    components: R.listComponents().map(componentOf),
  };
}

// 单个组件的能力对象。
//
// input 接受三种写法（与 type 字段完全一致）：
//   · 英文 canonical type（'image-card'）
//   · 清单里的中文名（'通栏图卡'）
//   · 清单编号（1）
//
// 未知 / planned / unsupported 一律**抛别名层的错误**（带 code、suggestions 与
// 「已登记但未实现 / 平台不支持」的说明）——不静默降级，也不自己另造一套错误。
function capabilitiesFor(input) {
  const resolved = A.resolveType(input);
  return componentOf(resolved.type);
}

module.exports = {
  capabilities,
  capabilitiesFor,
  themeSchema,
  blockSchema,
  componentOf,
};
