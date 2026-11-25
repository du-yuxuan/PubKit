// 把组件规格数组渲染成「单文件 HTML 文章页」。
//
// 这一层是三段架构的中枢：上游吃 skill/lib 的组件产物，下游产出**自包含的
// 本地预览页**。投递到插件走 native messaging + spool v2 协议（见
// docs/PUBKIT_PROTOCOL.md），正文边界由 <!--pv-body--> 标记划定——
// push / check 都按它切正文。
//
// 设计取向：
//   1. 文章页自包含——零外链 CSS/JS/字体，双击即可打开
//   2. 正文直嵌在预览容器里：正文就是要投进微信的产物，不走 JSON 转义再回填
//      （转义那套是旧交接的残留，见下）
//   3. validate 在这一层跑，把 errors/warnings 一并写进 payload，让调用方
//      在投递之前就能看到合规结果——问题前置到生成期
//
// 2026-11：旧交接（页面内嵌 <script type="application/json" id="mp-injector-payload">
// + 页内「导入微信公众号」按钮 + bridge.js）已整体移除。文章页现在**只做本地
// 预览**：正文直嵌、自包含、零外链。注入编辑器走插件侧入口（侧边栏「稿件预览」
// 卡 / popup 快速注入），Agent 侧用 `cli.js push` 投 spool。
'use strict';

const V = require('./validate.js');
const { PV_BODY_START, PV_BODY_END, PV_PLATFORM_META } = require('./push.js');
const T = require('./tokens.js');
const A = require('./aliases.js');

const PAYLOAD_VERSION = 1;

// 组件注册表：spec.type -> 组件函数。新增组件只需在此登记，render 无需改动。
const REGISTRY = {
  // 真正的左右滑动：纯 CSS 横向滚动 + scroll-snap，手指可拖。优先用它。
  'drag-carousel': require('../components/drag-carousel.js'),
  // 以下三个是 SMIL 模拟，用于不支持横向滚动的极端场景（如嵌套在 SVG 内）
  'swipe-gallery': require('../components/swipe-gallery.js'),
  'auto-carousel': require('../components/auto-carousel.js'),
  // 共享画布轮播（a4 carousel 模式）：第一帧不透明图进 height:0 壳当画布，
  // 其余透明帧进 scroll-snap 横滚条与画布同 y 同高叠上去——标题钉住 + 卡片可滑
  'snap-gallery': require('../components/snap-gallery.js'),
  'tap-slider': require('../components/tap-slider.js'),
  // 点击切换任意内容（图片/文字/HTML 通用）——tap-slider 是它的图片简写
  'tap-switch': require('../components/tap-switch.js'),
  'reveal': require('../components/reveal.js'),
  'card-flip': require('../components/card-flip.js'),
  // 逐层点击揭晓（N 层叠放，点一次揭一层）
  'layer-reveal': require('../components/layer-reveal.js'),
  // 逐条擦除揭晓（N 条不透明带，点一次擦一条）
  'wipe-reveal': require('../components/wipe-reveal.js'),
  // 序列帧动画（GIF 替代，微信会压 GIF 质）
  'frame-anim': require('../components/frame-anim.js'),
  // 弹出海报 / 点击返回
  'popup-card': require('../components/popup-card.js'),
  // 展开套展开（外层 reveal 里嵌一个内层 reveal）
  'nested-reveal': require('../components/nested-reveal.js'),
  // 自动视差 / 倾斜视差（多层不同速度平移）
  'parallax-scroll': require('../components/parallax-scroll.js'),
  // 入场动效（旋转 / 滑出 / 淡入 / 放大）
  'motion-in': require('../components/motion-in.js'),
  // 自动编排动效（缩放 / 旋转 / 位移 / 抖动 / 盖章 / 限时 / 切层）
  'auto-motion': require('../components/auto-motion.js'),
  // 图片弹幕（文字气泡从右往左飘过）
  'danmaku': require('../components/danmaku.js'),
  // 纯 SVG 图解卡片（E2 流派：原生 text + 逐条点亮，零 foreignObject 文字、零点击）
  'svg-card': require('../components/svg-card.js'),
  // 纯图卡：通栏长图/全宽图块，双 carrier
  'image-card': require('../components/image-card.js'),
  // 尾部隐形外链阵列（a1 效果 8）：底图 + 每条外链一个透明热区
  'ghost-links': require('../components/ghost-links.js'),
  // 图上热区切态（a1 效果 1）：N 态叠放 + 透明热区 begin=click，任意时刻只有目标态可见
  'zone-flip': require('../components/zone-flip.js'),
  // 超慢 width 扩张展开（a6 效果 ④）：折叠态露封面图，点击后把裁剪窗口从封面高撑到全图高
  'clip-reveal': require('../components/clip-reveal.js'),
  // 全屏浮层点击退场（a6 效果 ⑤）：大负 margin-top 盖住第一屏，点击后 zoom+fade+slide
  'dismiss-overlay': require('../components/dismiss-overlay.js'),
  // 占位塌陷（a1 效果 6）：百万像素级 svg 先把版面撑开，0.3s 后 10ms 内 height 打到 0
  // 并冻结——编辑器排版工具手法，读者不可见，防图片未加载完成时内容跳动
  'spacer-collapse': require('../components/spacer-collapse.js'),
  // 双开门揭晓：两扇半宽门板盖住底图，点哪扇哪扇滑走（两扇各点一次，见组件头注释）
  'door-reveal': require('../components/door-reveal.js'),
  // 等分布局盒：2–6 张图卡按等分列宽排一行，可选横向滑动 / 吸附 / 标题说明 / 外链
  'layout-box': require('../components/layout-box.js'),
};

function listComponents() {
  return Object.keys(REGISTRY).sort();
}

// ── 块级自由度：保留键与四层覆盖 ──
//
// 保留键是 render 层的**控制面**，不是组件 props：
//   type      —— 组件类型（英文 canonical / 清单中文名 / 清单编号）
//   preset    —— 这一块要套的默认 props（对象，或清单写法）
//   overrides —— 最后一层覆盖
//   style     —— 包裹层 <section> 的行内样式
//   rawHtml   —— 逃生舱：直接给成品 HTML
//   rawSvg    —— 逃生舱：直接给成品 SVG
//
// 保留键**不进组件 props**：组件不该看见「怎么渲染它」的控制信息，
// 也不该有能力改写包裹层。
const RESERVED_KEYS = ['type', 'preset', 'overrides', 'style', 'rawHtml', 'rawSvg'];

// props 优先级（低 → 高）：
//   ① 组件自身默认值（组件内部兜底，这里什么都不传就是默认）
//   ② 别名 preset（resolveType 带回来的那份）
//   ③ spec.preset
//   ④ spec 顶层显式 props
//   ⑤ spec.overrides
//
// 覆盖顺序就是「谁更具体谁赢」：默认值最泛，别名 preset 是清单那一项的推荐值，
// spec.preset 是这一块的定制，spec 顶层是这一次的显式指定，overrides 是
// 「我就是要改这一项」的最后一道闸。

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function blockError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// 键是否「在场」。null 与 undefined 都算不在场（JSON 里写 null 通常是
// 「我没填」，不是「我填了个 null」）。
function present(spec, key) {
  return spec[key] !== undefined && spec[key] !== null;
}

// ── style：包裹层的行内样式 ──
//
// 微信正文里 style 是唯一的样式载体，所以单块 style 是真有用的自由度；
// 但它同时是**注入面**：脚本、表达式、外部资源都能从 style 里进来。
// 于是只放行「视觉声明」，把可执行的东西挡在外面；长度也封顶（微信正文
// 有整体字节预算）。
const STYLE_MAX_LEN = 2000;
const STYLE_BANNED = [
  { re: /<\s*\/?\s*(script|style|iframe|object|embed|link|meta)\b/i, why: 'style 里不能出现标签' },
  { re: /javascript\s*:/i, why: 'style 里不能有 javascript: 协议' },
  { re: /expression\s*\(/i, why: 'style 里不能有 CSS expression()' },
  { re: /@import/i, why: 'style 里不能有 @import' },
  { re: /behavior\s*:/i, why: 'style 里不能有 behavior:' },
  { re: /-moz-binding/i, why: 'style 里不能有 -moz-binding' },
];

// 返回可用的 style 字符串（空串 = 不写 style 属性）。
function validateStyle(style) {
  if (style === undefined || style === null) return '';
  if (typeof style !== 'string') {
    throw blockError('STYLE_INVALID', 'style 必须是字符串（得到 ' + typeof style + '）');
  }
  if (style.trim() === '') return '';
  if (style.length > STYLE_MAX_LEN) {
    throw blockError('STYLE_INVALID',
      'style 超过 ' + STYLE_MAX_LEN + ' 字符上限（当前 ' + style.length + '）');
  }
  for (const b of STYLE_BANNED) {
    if (b.re.test(style)) {
      throw blockError('STYLE_INVALID',
        'style 里出现被禁的构造（' + b.why + '）：' + style.slice(0, 80));
    }
  }
  return style;
}

// ── raw 块：直接给成品，不走组件注册表 ──
//
// 清单里的 748 项覆盖不了所有需求，Agent 有时需要一块「自己写好的
// HTML/SVG」。但它必须**受约束**：
//   · rawHtml 与 rawSvg 互斥（一块只能一种）；
//   · raw 块不能再带 type/preset/overrides（那是两套语义打架）；
//   · rawSvg 的根必须是 <svg>（微信正文里顶层 svg 才有 viewBox 语义）；
//   · raw 内容**照样过 validate**——逃生舱不是免检通道。
function rawKindOf(spec) {
  const hasHtml = present(spec, 'rawHtml');
  const hasSvg = present(spec, 'rawSvg');
  if (hasHtml && hasSvg) {
    throw blockError('RAW_CONFLICT', 'rawHtml 与 rawSvg 互斥：一块只能给一种 raw 内容');
  }
  if (!hasHtml && !hasSvg) return null;
  const conflicts = ['type', 'preset', 'overrides'].filter(function (k) { return present(spec, k); });
  if (conflicts.length) {
    throw blockError('RAW_CONFLICT',
      'raw 块不能再带 ' + conflicts.join(' / ') + '（raw 内容不走组件注册表，没有 props 可覆盖）');
  }
  return hasHtml ? 'raw-html' : 'raw-svg';
}

// ── spec.preset ──
//
//   对象   → 直接当这一块的默认 props；
//   字符串 / 编号 → 走别名层（清单编号或中文名），解析出的 canonical type
//     必须与本块的 type 相同——跨组件套 preset 是语义错误，宁可报错。
//     这里**复用清单已有的 preset**，不新建第二套 preset 注册表。
function resolveSpecPreset(preset, type) {
  if (preset === undefined) return {};
  if (isPlainObject(preset)) return preset;
  if (typeof preset === 'string' || typeof preset === 'number') {
    const r = A.resolveType(preset);
    if (r.type !== type) {
      throw blockError('PRESET_TYPE_MISMATCH',
        'preset "' + preset + '" 解析到组件 ' + r.type + '，与本块的 ' + type +
        ' 不是同一个组件——preset 只能套在同组件的另一种写法上');
    }
    return r.preset || {};
  }
  throw blockError('PRESET_INVALID',
    'preset 必须是对象、清单编号或清单中文名（得到 ' +
    (Array.isArray(preset) ? '数组' : typeof preset) + '）');
}

// ── spec.overrides ──
//
// 最后一层覆盖，且**不许含保留键**——保留键是控制面，
// 放进 overrides 等于让 props 越权改渲染方式。
function resolveOverrides(overrides) {
  if (overrides === undefined) return {};
  if (!isPlainObject(overrides)) {
    throw blockError('OVERRIDES_INVALID',
      'overrides 必须是对象（得到 ' + (Array.isArray(overrides) ? '数组' : typeof overrides) + '）');
  }
  for (const k of Object.keys(overrides)) {
    if (RESERVED_KEYS.indexOf(k) >= 0) {
      throw blockError('OVERRIDES_INVALID',
        'overrides 里不能有保留键 "' + k + '"（保留键：' + RESERVED_KEYS.join(', ') + '）');
    }
  }
  return overrides;
}

// 把一个组件规格渲染成 HTML。spec = {type, ...props}
//
// type 可以是三种写法（见 lib/aliases.js）：
//   · 英文 canonical type（'drag-carousel'）
//   · 清单里的中文名（'无缝图（深色模式高亮）'）
//   · 清单编号（1）
// 解析在 A.resolveType() 里做，它只把写法归一化成 canonical type，
// 外加一份 preset（该清单项的默认 props）。
//
// ★ preset 是「默认」，显式 props 覆盖它 ★
// preset 先铺底、spec 里显式写的同名 prop 后写，所以
//   {type:'无缝图（深色模式高亮）'}               → seam=-0.33vw
//   {type:'无缝图（深色模式高亮）', seam:'0'}      → seam=0（显式的赢）
// canonical type 走进来时 preset 恒为 null，props 的构造顺序与旧版完全一致——
// 产物逐字节不变（现有 54 个测试文件就是这条不变性的回归网）。
//
// opts.theme（可选）：文档级主题。只包住**组件渲染**——预览外壳
// （renderPage / PAGE_CSS）与主题无关，不参与。
function renderBlock(spec, opts) {
  if (!spec || typeof spec !== 'object') {
    throw new Error('render: 组件规格必须是对象，得到 ' + typeof spec);
  }
  opts = opts || {};
  // style 先在这里校验一次：错了要在这里抛，不能等到拼包裹层时才发现。
  // （真正落到包裹层是 renderBody 的活——renderBlock 只出块内容。）
  validateStyle(spec.style);

  // raw 块：绕过组件注册表，直接出成品。
  const rawKind = rawKindOf(spec);
  if (rawKind === 'raw-html') {
    const html = spec.rawHtml;
    if (typeof html !== 'string' || html.trim() === '') {
      throw blockError('RAW_INVALID', 'rawHtml 必须是非空字符串');
    }
    return html;
  }
  if (rawKind === 'raw-svg') {
    const svg = spec.rawSvg;
    if (typeof svg !== 'string') {
      throw blockError('RAW_INVALID', 'rawSvg 必须是字符串（得到 ' + typeof svg + '）');
    }
    const trimmed = svg.trim();
    if (!/^<svg[\s>]/i.test(trimmed) || !/<\/svg>\s*$/i.test(trimmed)) {
      throw blockError('RAW_INVALID',
        'rawSvg 必须是一个完整的 <svg …>…</svg>（微信正文里顶层 svg 才有 viewBox 语义）');
    }
    return trimmed;
  }

  const resolved = A.resolveType(spec.type);
  const type = resolved.type;
  const fn = REGISTRY[type];
  if (!fn) {
    throw new Error('render: 未知组件类型 "' + spec.type + '"（可用：' + listComponents().join(', ') + '）');
  }
  const props = {};
  // ② 别名 preset
  if (resolved.preset) {
    for (const k of Object.keys(resolved.preset)) props[k] = resolved.preset[k];
  }
  // ③ spec.preset
  const specPreset = resolveSpecPreset(spec.preset, type);
  for (const k of Object.keys(specPreset)) props[k] = specPreset[k];
  // ④ 顶层显式 props（保留键不进 props）
  for (const k of Object.keys(spec)) if (RESERVED_KEYS.indexOf(k) < 0) props[k] = spec[k];
  // ⑤ overrides（最后一层）
  const overrides = resolveOverrides(spec.overrides);
  for (const k of Object.keys(overrides)) props[k] = overrides[k];

  // 主题只包住组件渲染：组件在函数体里读 T.*，此刻拿到的是主题值；
  // 渲染一结束立刻恢复（try/finally 在 withTheme 里）。
  return T.withTheme(opts.theme, function () { return fn(props); });
}

// 渲染正文 HTML：把 specs 数组拼成一篇图文。
//
// mp-style-type 的位置：调研 §六 明确它是「文末追加」以启用微信特殊渲染，
// 且 tests/t_genspec.js 已把「保留它」固化为回归。组件各自也会带一个
// （保证单独用组件时也合规），所以这里要把块内的那个剥掉，只在全文末尾留一份——
// 否则 N 个组件会产出 N 份，既冗余也可能让微信的渲染开关行为不确定。
//
// opts.theme：文档级主题，逐块透传给 renderBlock。
function renderBody(specs, opts) {
  if (!Array.isArray(specs)) throw new Error('render: specs 必须是数组');
  if (specs.length === 0) throw new Error('render: specs 不能为空（没有可渲染的组件）');
  opts = opts || {};
  const blocks = specs.map(function (spec, i) {
    let html;
    try {
      html = renderBlock(spec, opts);
    } catch (e) {
      const err = new Error('render: 第 ' + (i + 1) + ' 个组件（type=' + (spec && spec.type) +
        '）渲染失败：' + e.message);
      // 错误码要透传出去：调用方（cli check / Agent）靠 code 分辨
      // 「主题路径写错了」还是「组件参数不对」。
      if (e.code) err.code = e.code;
      throw err;
    }
    // 单块 style 落在包裹层 <section> 上（微信正文里 style 是唯一载体）。
    const style = validateStyle(spec && spec.style);
    const styleAttr = style ? ' style="' + escapeText(style) + '"' : '';
    return '<section data-block="' + (i + 1) + '"' + styleAttr + '>' + stripMpStyleType(html) + '</section>';
  }).join('\n');
  return blocks + '\n' + MP_STYLE_TYPE;
}

// 剥掉块内的 mp-style-type，只保留全文末尾那一份。
function stripMpStyleType(html) {
  return String(html).replace(MP_STYLE_TYPE_RE, '');
}

const MP_STYLE_TYPE = '<mp-style-type data-value="10000"></mp-style-type>';
const MP_STYLE_TYPE_RE = /<mp-style-type\b[^>]*><\/mp-style-type>/g;

// ── 目标平台 ──
//
// 产物页**自己声明平台**：<head> 里写 <meta name="pubkit-platform">，标题带平台
// 后缀，页头徽章写明目标平台。下游（push / publish / bridge）读这个 meta 当缺省
// 平台来源，不再「猜这是公众号稿」。
//
// 为什么渲染层只声明、不查上限：平台上限的唯一事实源是
// plugin/background/platform-adapters.js（由 skill/pubkit/lib/publish.js 的
// checkLimits 核对）。这里再抄一份上限表就会出现「两处定义漂移」的老毛病，
// 所以本层只回答「这篇稿是给谁的」。
const RENDER_PLATFORMS = ['wechat', 'xhs', 'x'];

// 目标平台 → <title> 后缀。wechat 那一支**逐字不变**（2026-11 之前只有一个平台，
// 产物页标题就是这个字符串；bridge.js 的 document.title 回退也按它剥后缀）。
const PLATFORM_TITLE_SUFFIX = {
  wechat: ' · 公众号排版预览',
  xhs: ' · 小红书排版预览',
  x: ' · X 排版预览',
};

// 目标平台 → 页头徽章里的中文名。
//
// **本地映射，不 require skill/pubkit/lib/platforms.js**：本 skill 是排版线，
// 可能被单独安装（不带发布编排），不该拖着另一个 skill 的模块图走。
// 这里要的只是「给用户看的一个名字」，不是平台契约。
const PLATFORM_LABEL = {
  wechat: '微信公众号',
  xhs: '小红书',
  x: 'X',
};

// 平台归一：undefined / null / 空串 → wechat（历史缺省），只认三个平台，
// 其它抛错。消息风格与 push.js 的 normalizePlatform 一致——Agent 写错平台时要
// 在渲染期就看到「platform 只支持 …」，而不是拿到一篇长得像公众号的小红书稿。
function normalizeRenderPlatform(value) {
  if (value === undefined || value === null || value === '') return 'wechat';
  const v = String(value).trim().toLowerCase();
  if (RENDER_PLATFORMS.indexOf(v) === -1) {
    throw new Error('platform 只支持 ' + RENDER_PLATFORMS.join(' / ') + '（收到 "' + value + '"）');
  }
  return v;
}

// 渲染完整文章页。
// doc = {title, blocks:[{type,...props}], theme?, platform?}
// 返回 {html, payload, compliance, stats}
function render(doc) {
  doc = doc || {};
  const title = String(doc.title === undefined ? '' : doc.title).trim();
  if (!title) throw new Error('render: doc.title 不能为空（公众号文章需要标题）');

  // 平台先归一：写错了要在**任何块渲染之前**就报掉，并且产物页三处输出
  // （meta / 标题后缀 / 页头徽章）都按同一个平台来，不会先渲染完再说。
  const platform = normalizeRenderPlatform(doc.platform);

  // 主题先校验：主题写错了要在渲染**之前**报一次（消息干净、路径明确），
  // 而不是让每个块各报一遍「渲染失败」。
  if (doc.theme !== undefined && doc.theme !== null) {
    T.resolveTheme(doc.theme);
  }

  const body = renderBody(doc.blocks, { theme: doc.theme });
  const compliance = V.validate(body);

  // 有 error 仍继续渲染——让用户在页面上直接看到错在哪，而不是什么都不给。
  // 合规状态在页头横幅上标红，产物照样落盘（作者可能是有意为之）。
  //
  // payload 只在**内存里**返回（不进 HTML）：它是给调用方（check / push）
  // 用的中间结构，页面本身不需要携带它。
  const payload = {
    version: PAYLOAD_VERSION,
    title: title,
    html: body,
    meta: {
      generator: 'mp-wechat-layout',
      components: (doc.blocks || []).map(function (b) { return componentNameOf(b); }),
      generatedAt: new Date().toISOString(),
      styleBytes: compliance.stats.styleBytes,
      svgCount: compliance.stats.svgCount,
      imageCount: compliance.stats.imageCount,
    },
    compliance: {
      errors: compliance.errors.map(function (e) {
        return { code: e.code, why: e.why, snippet: e.snippet };
      }),
      warnings: compliance.warnings.map(function (w) {
        return { code: w.code, why: w.why, snippet: w.snippet };
      }),
    },
  };

  const page = renderPage(title, body, payload, compliance, platform);
  return {
    html: page,
    payload: payload,
    compliance: compliance,
    stats: compliance.stats,
  };
}

// 组件清单里这一块叫什么。raw 块没有组件类型，记成 raw-html / raw-svg——
// 不能记成 undefined（清单页与 check 报告都靠这一列看文章用了什么）。
function componentNameOf(b) {
  if (!b || typeof b !== 'object') return b && b.type;
  if (present(b, 'rawHtml')) return 'raw-html';
  if (present(b, 'rawSvg')) return 'raw-svg';
  return b.type;
}

// 文章页骨架。样式全部内联在 <style> 里（这一层不是微信正文，<style> 可用），
// 但正文预览容器内的内容必须原样呈现，不能被页面样式改写——
// 所以预览容器用 all:initial 隔离，只保留必要的布局属性。
//
// 正文**直嵌**在预览容器里（不再走 JSON script 回填），并在两侧写
// <!--pv-body--> 标记：那是「产物页 → v2 稿件」之间唯一的正文边界，
// push 与 check 都按它切正文。
//
// platform（可选）决定三处输出：<head> 里的平台 meta、<title> 后缀、页头徽章里的
// 目标平台。
//
// ★ 「参数缺席」与「显式传 'wechat'」是两种不同的输入，输出也不同 ★
// 第 5 参 **undefined**（一个都没传）时走 legacy 分支：不发 meta 行、不发徽章前缀
// ——产物页与 2026-11 之前只有一个平台的时代**逐字节相同**。这不是偷懒，是
// landing/posters/article/design/assemble.mjs 直接调 renderPage 四参，而 landing
// 不在本 skill 的发布范围内、不能为它改代码（改一条调用点就要动红线目录）。
// 显式传了值（含 'wechat'）才声明平台：那说明调用方**有**平台概念，产物页该说话。
// <title> 后缀不受门控——wechat 那一支与旧硬编码串逐字相同，由 t_skill_render.js 锁。
function renderPage(title, body, payload, compliance, platform) {
  const errCount = compliance.errors.length;
  const warnCount = compliance.warnings.length;
  // 缺席 → null（legacy 分支）；传了值才归一（null / 空串 → wechat，未知值抛错）。
  const declared = platform === undefined ? null : normalizeRenderPlatform(platform);
  const pid = declared || 'wechat';

  const banner = errCount > 0
    ? '<div class="pv-banner pv-banner-err">合规错误 ' + errCount + ' 条，详见下方列表</div>'
    : (warnCount > 0
      ? '<div class="pv-banner pv-banner-warn">合规警告 ' + warnCount + ' 条，详见下方列表</div>'
      : '<div class="pv-banner pv-banner-ok">合规检查通过</div>');

  const issueList = (errCount + warnCount) > 0
    ? '<div class="pv-issues"><h3>合规明细</h3><ul>' +
      compliance.errors.concat(compliance.warnings).map(function (e) {
        const cls = e.code && /WARN/.test(e.code) ? 'warn' : 'err';
        return '<li class="pv-' + cls + '"><code>' + escapeText(e.code) + '</code> ' +
          escapeText(e.why || '') +
          (e.snippet ? ' <span class="pv-snip">' + escapeText(e.snippet) + '</span>' : '') +
          '</li>';
      }).join('') +
      '</ul></div>'
    : '';

  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // 目标平台声明：push / publish / bridge 以它为缺省平台来源（读标记，不猜）。
    // 只在**显式传了平台**时才写——四参调用（landing）那一支要与旧产物逐字节相同。
    declared === null ? null : ('<meta name="' + PV_PLATFORM_META + '" content="' + declared + '">'),
    '<title>' + escapeText(title) + PLATFORM_TITLE_SUFFIX[pid] + '</title>',
    '<style>',
    PAGE_CSS,
    '</style>',
    '</head>',
    '<body>',
    '<header class="pv-header">',
    '  <h1>' + escapeText(title) + '</h1>',
    '  ' + banner,
    '  <div class="pv-meta">',
    // 徽章前缀同样只在显式声明平台时出现（四参那一支与旧产物逐字节相同）。
    // 前导 4 空格是旧产物就有的缩进，legacy 分支要原样留下。
    '    ' + (declared === null ? '' : '目标平台 ' + PLATFORM_LABEL[declared] + ' · ') +
    '组件 ' + (payload.meta.components.join('、') || '-') +
    ' · SVG ' + payload.meta.svgCount +
    ' · 图片 ' + payload.meta.imageCount +
    ' · 内联样式 ' + payload.meta.styleBytes + ' 字节',
    '  </div>',
    '</header>',
    issueList,
    // 正文预览。
    //
    // 缩放策略：**用 CSS zoom，而不是 transform: scale**。
    //
    // 为什么不能用 transform：transform 只改**视觉**，不改布局。
    // 750 宽的产物 transform 缩到 375 后，元素的布局盒子仍是 750 宽 ——
    // 于是触摸坐标（视觉位置）与滚动容器（布局尺寸）对不上，
    // 真机拖拽测试直接失效（实测：scrollLeft 恒为 0）。
    //
    // 为什么之前那层 transform 是双重缩放：foreignObject 里的 HTML 用的是
    // **真实 CSS px**（也是 750 宽的写法），会被 SVG 视口再缩一次，
    // 于是 SVG 缩 0.5、HTML 又缩 0.5 = 0.25，文字几乎看不见
    // （实测 foreignObject 375 宽、文字只有 120 宽）。
    //
    // zoom 同时改视觉与布局，坐标与滚动值一致；SVG 按 viewBox 缩一次、
    // HTML 按 zoom 缩一次，两边比例相同 —— 与微信里的行为一致。
    //
    // 缩放比例按视口宽度算：产物 750 宽，手机视口 ~390 → 约 0.5。
    // 桌面宽屏时比例是 1（不缩放），保证预览所见即 750 坐标系。
    '<main class="pv-preview" id="pv-preview">',
    '  <div class="pv-zoom" id="pv-zoom">',
    '    <div class="pv-zoom-inner" id="pv-zoom-inner">',
    // 正文边界标记：push / check 按它切正文，标记外的内容（页头、样式、
    // 缩放脚本）都不会进稿件。
    PV_BODY_START,
    body,
    PV_BODY_END,
    '    </div>',
    '  </div>',
    '</main>',
    '<script>',
    // 唯一的脚本：按视口宽度算缩放比例（窄屏时把 677 宽的产物缩到视口内，
    // 宽屏时保持 1:1）。正文是直嵌的，这里只动缩放，不碰内容。
    'function __fitZoom() {',
    '  var inner = document.getElementById("pv-zoom-inner");',
    '  var zoom = document.getElementById("pv-zoom");',
    '  var avail = zoom.clientWidth || 677;',
    '  var ratio = Math.min(1, avail / 677);',
    '  inner.style.zoom = ratio;',
    '  zoom.style.height = "";',
    '}',
    '__fitZoom();',
    'if (window.ResizeObserver) {',
    '  new ResizeObserver(__fitZoom).observe(document.getElementById("pv-zoom"));',
    '}',
    'window.addEventListener("resize", __fitZoom);',
    '</script>',
    '</body>',
    '</html>',
    // legacy 分支（第 5 参缺席）时上面那个 meta 槽是 null，滤掉它——少了这一行
    // 数组里会多一个空行，四参输出就与旧产物差一个 '\n'。
  ].filter(function (line) { return line !== null; }).join('\n');
}

function escapeText(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 预览外壳的样式。**全部来自 design token 的 shell 层**——这一层是浏览器 UI，
// 不进文章正文，所以用 T.BASE.shell.* 而不是 T.color.*：外壳有自己的一套语义色
// （系统提示 ok/warn/err），与文章的深浅色板无关。
//
// ★ 这里显式取 T.BASE 而不是 T.* ★
// 主题（theme）只作用在**正文产物**上，预览外壳不参与——否则深色主题会把
// 预览页的外壳也染黑，而外壳是本地浏览器 UI，不是文章的一部分。
// 显式写 BASE 也顺手挡住一个坑：这份 CSS 是模块加载期求值的常量，
// 万一将来在主题作用域里才 require 本模块，T.* 会拿到主题值。
const PAGE_CSS = [
  '* { box-sizing: border-box; }',
  'body { margin: 0; background: ' + T.BASE.shell.bg + '; color: ' + T.BASE.shell.ink + ';',
  '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }',
  '.pv-header { background: ' + T.BASE.shell.surface + '; border-bottom: 1px solid ' + T.BASE.shell.line +
    '; padding: ' + T.BASE.space.xl + 'px ' + T.BASE.space['2xl'] + 'px; }',
  '.pv-header h1 { margin: 0 0 10px; font-size: ' + T.BASE.shell.type.title + 'px; }',
  '.pv-banner { display: inline-block; padding: ' + T.BASE.space.xs + 'px ' + T.BASE.space.md +
    'px; border-radius: ' + T.BASE.shell.radius.banner + 'px; font-size: ' + T.BASE.shell.type.small + 'px; }',
  '.pv-banner-ok { background: ' + T.BASE.shell.sys.okBg + '; color: ' + T.BASE.shell.sys.ok + '; }',
  '.pv-banner-warn { background: ' + T.BASE.shell.sys.warnBg + '; color: ' + T.BASE.shell.sys.warn + '; }',
  '.pv-banner-err { background: ' + T.BASE.shell.sys.errorBg + '; color: ' + T.BASE.shell.sys.error + '; }',
  '.pv-meta { margin-top: ' + T.BASE.space.sm + 'px; font-size: ' + T.BASE.shell.type.micro +
    'px; color: ' + T.BASE.shell.muted + '; }',
  '.pv-issues { background: ' + T.BASE.shell.surface + '; margin: ' + T.BASE.space.md + 'px ' + T.BASE.space['2xl'] +
    'px; padding: ' + T.BASE.space.md + 'px ' + T.BASE.space.lg + 'px; border-radius: ' + T.BASE.shell.radius.card + 'px;',
  '  border: 1px solid ' + T.BASE.shell.line + '; font-size: ' + T.BASE.shell.type.small + 'px; }',
  '.pv-issues h3 { margin: 0 0 8px; font-size: ' + T.BASE.shell.type.body + 'px; }',
  '.pv-issues ul { margin: 0; padding-left: 18px; }',
  '.pv-issues li { margin-bottom: 6px; line-height: 1.5; }',
  '.pv-issues .pv-err code { color: ' + T.BASE.shell.sys.error + '; }',
  '.pv-issues .pv-warn code { color: ' + T.BASE.shell.sys.warn + '; }',
  '.pv-snip { color: ' + T.BASE.shell.muted + '; font-size: ' + T.BASE.shell.type.micro +
    'px; word-break: break-all; }',
  // 预览区限宽 = 文章画布宽（677）并对中，模拟手机阅读宽度；内容不被页面样式改写。
  '.pv-preview { max-width: ' + T.BASE.article.canvas + 'px; margin: ' + T.BASE.space.lg +
    'px auto; background: ' + T.BASE.shell.surface + ';',
  '  border: 1px solid ' + T.BASE.shell.line + '; border-radius: ' + T.BASE.shell.radius.card + 'px; overflow: hidden; }',
  '.pv-preview section { display: block; }',
  // ── 预览区缩放 ──
  //
  // 用 zoom（同时改视觉与布局），不用 transform: scale（只改视觉）。
  // transform 会让触摸坐标与滚动容器的布局尺寸对不上，真机拖拽测试直接失效
  // （实测 scrollLeft 恒为 0）。zoom 下两边比例一致，与微信里的行为相同。
  //
  // 比例由 JS 按视口宽度算（见 __fitZoom）：窄屏缩到视口内，宽屏保持 1:1。
  '.pv-zoom { width: ' + T.BASE.article.canvas + 'px; max-width: 100%; margin: 0 auto; overflow: hidden; }',
  '.pv-zoom-inner { width: ' + T.BASE.article.canvas + 'px; }',
].join('\n');

module.exports = {
  render,
  renderBody,
  renderBlock,
  renderPage,
  listComponents,
  REGISTRY,
  PAYLOAD_VERSION,
  // 保留键与 style 上限**对外导出**：capabilities.js 直接引用它们，
  // 不复制一份（复制就会出现「两处定义漂移」的老毛病）。
  RESERVED_KEYS,
  STYLE_MAX_LEN,
  // 平台呈现（标题后缀 / 徽章中文名）**对外导出**：bridge.js 是 content script、
  // 没有模块系统，它的 TITLE_SUFFIX 只能手抄，两边靠 tests/t_bridge_page.js
  // 按 key 逐字比对——导出就是为了让那个比对有得可比。
  PLATFORM_TITLE_SUFFIX,
  PLATFORM_LABEL,
  // 渲染侧认可的平台集合。**导出是为了让 PLATFORM_LABEL 有测试可锁**：它和
  // plugin/background/platform-adapters.js 的 PLATFORM_TABLE label 当前恰好一致，
  // 但没有断言——两处各自改一个就静默漂移（t_skill_render.js 按同域逐条比对）。
  RENDER_PLATFORMS,
};
