// 发布前检查器：回答「这篇文章现在能发布吗？卡住的是什么？」
//
// 与 validate.js 的分工：
//   validate.js 查「这段 HTML 在微信里会不会生效」——渲染层，纯字符串规则。
//   本文件查「这篇文章作为一篇公众号图文，够不够发布条件」——发布层，看标题、
//   正文结构、图片来源、组件参数、产物页自包含性。
//   渲染层合规不在本文件重写：checkArticle 直接吃 validate() 的结果，error 升级为
//   blocking、warning 保持 warning，避免同一规则出现两份会漂移的实现。
//
// 阈值的出处纪律：微信官方的标题/正文字数上限在调研资料里找不到出处，
// 因此一律从 shared/wechat-limits.json 的 publishLimits 读，并在那里标注
// 「约定值，需人工确认」——不要在本文件里写成「微信规定」。
'use strict';

const L = require('./limits.js');
const V = require('./validate.js');
const R = require('./render.js');
// 别名解析层：组件类型可以是英文 canonical type，也可以是清单里的中文名或编号。
// 检查器认的始终是 canonical type —— 别名只在这一层归一化一次。
const A = require('./aliases.js');
// push.js 持有协议层的正文边界（<!--pv-body-->）与标题规则——检查与投递必须
// 用同一套规则，否则「检查过的稿子」和「投出去的稿子」会不一致。
const P = require('./push.js');

// 兜底值与 shared/wechat-limits.json publishLimits 同源（tests/t_skill_check.js 断言一致）。
// 放在这里只是为了让 check.js 在旧版 limits 文件缺失 publishLimits 时不至于崩，
// 阈值本身仍以 JSON 为准。
const DEFAULT_PUBLISH_LIMITS = {
  titleMaxLength: 64,
  bodyMaxLength: 20000,
};

// 组件参数契约。只登记「参数本身就让文章没法发布」的必填项；
// 其余细节（height 范围、dotColor 格式等）交给组件自身的渲染期校验，
// 这里再抄一遍只会变成第二份真相源。
// 注意：组件渲染一遍就会抛错，所以 check(doc) 不需要为了验证参数去渲染两次——
// 渲染失败本身就是 blocking，下面 SPEC_RENDER_FAILED 那条覆盖了全部组件参数错误。
const COMPONENT_REQUIREMENTS = {
  'drag-carousel': { minImages: 2 },
  'swipe-gallery': { minImages: 2 },
  'auto-carousel': { minImages: 2 },
  'tap-slider': { minImages: 2 },
  // reveal：现行 API 是 coverLines / bodyLines（每行一句的字符串数组）。
  // coverText / coverHtml 是组件层仍兼容的老写法，这里只登记现行名——
  // 「缺必填仍报」的判据保留，只是报的对象从旧名换成新名。
  // htmlPropsExample 是报缺字段时给的值样例：这两个 prop 收的是行数组，
  // 不是 HTML 串，样例写错形状会把人带偏。
  'reveal': {
    htmlProps: ['coverLines', 'bodyLines'],
    htmlPropsExample: '["第一行", "第二行"]（每行一句）',
    // 报缺新名时顺手告诉写的人老写法叫什么（组件层仍兼容，见 reveal.js 的
    // resolveLines）：coverText / coverHtml、bodyText / bodyHtml 都是旧名。
    htmlPropsRenamedFrom: { coverLines: 'coverHtml', bodyLines: 'bodyHtml' },
  },
  'card-flip': { cardFlip: true },
  // svg-card 没有必填项可登记：items 为空在渲染期抛错，已被 SPEC_RENDER_FAILED
  // 覆盖；给一个空 entry 只是让它不再被报「未知组件类型」。
  'svg-card': {},
  // image-card 同理：src 空、ratio|height 二选一都由渲染期抛错覆盖
  // （SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  'image-card': {},
  // ghost-links：src/height 空、links 空或超 8 条都由渲染期抛错覆盖
  // （SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  'ghost-links': {},
  // zone-flip：states < 2 / zones 空 / target 越界 / 热区几何重叠都由渲染期抛错
  // 覆盖（SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  'zone-flip': {},
  // clip-reveal：coverSrc/fullSrc/coverH/fullH 空或非正、coverW/fullW ≠ 677、
  // dur/gap/easing/hotzone 非法都由渲染期抛错覆盖（SPEC_RENDER_FAILED）；
  // 空 entry 只为消掉「未知组件类型」。
  'clip-reveal': {},
  // dismiss-overlay：src/viewH/growPct/growDur/fadeDur/slideX/slideDelay 空或
  // 非法、viewW ≠ 677、trigger 非法都由渲染期抛错覆盖（SPEC_RENDER_FAILED）；
  // 空 entry 只为消掉「未知组件类型」。
  'dismiss-overlay': {},
  // spacer-collapse：height 非正/非数、delay 负、dur 非正都由渲染期抛错覆盖
  // （SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  'spacer-collapse': {},
  // snap-gallery：ratio 缺失/非正、frames < 2、帧缺 src、帧 ratio 与顶层不一致
  // 都由渲染期抛错覆盖（SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  // 不登记 minImages：它的图在 frames 里不在 images 里，minImages 查不到。
  'snap-gallery': {},
  // 以下 9 个是 P1/P2 批建成的组件：必填项全部由渲染期抛错覆盖
  // （SPEC_RENDER_FAILED），空 entry 只为消掉「未知组件类型」。
  // layer-reveal：layers < 2、每层缺 lines/src/html 之一
  'layer-reveal': {},
  // wipe-reveal：bands < 1、content.lines 为空（且没给 content.src）
  'wipe-reveal': {},
  // tap-switch：items < 2、每项缺 lines/src/html 之一
  'tap-switch': {},
  // frame-anim：frames < 2、每帧缺 lines/src/html 之一
  'frame-anim': {},
  // popup-card：coverLines 为空（封面层是点击热区）
  'popup-card': {},
  // nested-reveal：缺 inner、inner.type 非 reveal、外层 coverLines 为空
  'nested-reveal': {},
  // parallax-scroll：layers < 2
  'parallax-scroll': {},
  // motion-in：items 为空、effect / trigger 非法
  'motion-in': {},
  // auto-motion：items 为空、switch 非 2 项、effect / trigger / mode / direction
  // 非法、dur / delay / hold / cycle 等数值非法都由渲染期抛错覆盖
  // （SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  'auto-motion': {},
  // danmaku：items 为空、tracks < 1、items[i].text 为空
  'danmaku': {},
  // door-reveal：src/height 空、height 非正、dur/easing/trigger/mode 非法
  // 都由渲染期抛错覆盖（SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  'door-reveal': {},
  // layout-box：items < 2 / > 6、height 空、columns/gap 非法、item.src 空
  // 都由渲染期抛错覆盖（SPEC_RENDER_FAILED）；空 entry 只为消掉「未知组件类型」。
  'layout-box': {},
};

function publishLimits() {
  const raw = (L.RAW && L.RAW.publishLimits) || {};
  const pick = function (key) {
    const item = raw[key];
    const value = item && typeof item === 'object' ? item.value : item;
    return typeof value === 'number' && value > 0 ? value : DEFAULT_PUBLISH_LIMITS[key];
  };
  return {
    titleMaxLength: pick('titleMaxLength'),
    bodyMaxLength: pick('bodyMaxLength'),
  };
}

function issue(code, level, title, detail, fix, where) {
  return {
    code: code,
    level: level,
    title: title,
    detail: detail || '',
    fix: fix || '',
    where: where || '',
  };
}

// 去掉标签、style 内容、mp-style-type 之后的可见字数。
// 用字符数而不是字节：微信编辑器按字数计，按字节计会让中文文章凭空膨胀三倍。
function visibleText(html) {
  return String(html)
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, 'x') // 实体折算成 1 个字符，避免 &amp; 之类被拆成多个
    .replace(/\s+/g, '');
}

// ── 标题 ──
function checkTitle(title, limits) {
  const out = [];
  if (typeof title !== 'string') {
    out.push(issue('TITLE_MISSING', 'blocking', '缺少标题',
      'doc.title 不是字符串（' + typeof title + '）。公众号图文没有标题不能发布。',
      '在 spec.json 顶层加 "title": "你的标题"。', 'doc.title'));
    return out;
  }
  if (!title.trim()) {
    out.push(issue('TITLE_EMPTY', 'blocking', '标题为空',
      '标题只有空白字符或长度为零，公众号编辑器不接受无标题图文。',
      '在 spec.json 顶层写一个非空标题，例如 "title": "文章标题"。', 'doc.title'));
    return out;
  }
  if (title !== title.trim()) {
    out.push(issue('TITLE_WHITESPACE', 'warning', '标题首尾有空白',
      '标题以空白字符开头或结尾（已渲染为「' + title.trim() + '」）。空白不会报错，但会让列表页排版不整齐。',
      '删掉 title 首尾的空格/换行。', 'doc.title'));
  }
  if (title.length > limits.titleMaxLength) {
    out.push(issue('TITLE_TOO_LONG', 'warning', '标题过长',
      '标题 ' + title.length + ' 字，超过约定的 ' + limits.titleMaxLength + ' 字上限'
        + '（该数字是工程约定值，需人工确认，见 shared/wechat-limits.json publishLimits.titleMaxLength）。',
      '把标题压到 ' + limits.titleMaxLength + ' 字以内；删掉「重磅」「必看」之类的修饰词通常就够。',
      'doc.title'));
  }
  if (/[\r\n]/.test(title)) {
    out.push(issue('TITLE_MULTILINE', 'warning', '标题含换行',
      '标题里有换行符，公众号标题框是单行的，换行会被折叠或截断。',
      '把多行标题合并成一行。', 'doc.title'));
  }
  return out;
}

// ── 正文结构 ──
function checkBody(html, limits) {
  const out = [];
  const body = String(html || '');
  if (!body.trim()) {
    out.push(issue('BODY_EMPTY', 'blocking', '正文为空',
      '待注入的正文 HTML 为空，导入后公众号编辑器里什么都没有。',
      '在 spec.json 的 blocks 里至少加一个组件。', 'payload.html'));
    return { issues: out, stats: { bodyChars: 0, blockCount: 0 } };
  }

  const blockCount = (body.match(/<section\b[^>]*\bdata-block\s*=/gi) || []).length;
  if (blockCount < 1) {
    out.push(issue('NO_BLOCKS', 'blocking', '没有可注入的正文块',
      '正文里找不到任何 <section data-block="N">——它不是 render.js 产出的结构，'
        + '插件按块处理，没有块等于导入空内容。',
      '用 `node cli.js build <spec.json>` 重新生成，不要手改 payload.html。',
      'payload.html'));
  }

  const text = visibleText(body);
  if (!text) {
    // 警告而非阻断：纯图册（只有 SVG 图形、没有一个可见文字）是**合法**的
    // 公众号图文——图册本身就是内容。判阻断会把这类正常文章挡在门外。
    // 但它值得提醒：说明文字写在 SVG 里微信不会排进正文，纯图册没有导语，
    // 读者可能不知道图之外还有什么。
    out.push(issue('BODY_TEXT_EMPTY', 'warning', '正文没有任何可见文字',
      '正文 ' + blockCount + ' 个块里一个可见字符都没有。纯图册本身可以发布，'
        + '但注意：写在 SVG 里的文字微信不会排进正文，读者只能看到图形。',
      '若希望有导语，给某个组件补上文字内容（如 reveal 的 coverLines/bodyLines，每行一句），'
        + '或另加一段说明文字。', 'payload.html'));
  } else if (text.length > limits.bodyMaxLength) {
    out.push(issue('BODY_TOO_LONG', 'warning', '正文过长',
      '正文可见文字 ' + text.length + ' 字，超过约定的 ' + limits.bodyMaxLength + ' 字'
        + '（该数字是工程约定值，需人工确认，见 shared/wechat-limits.json publishLimits.bodyMaxLength）。',
      '拆成上下篇，或删减到 ' + limits.bodyMaxLength + ' 字以内。', 'payload.html'));
  }

  return {
    issues: out,
    stats: { bodyChars: text.length, blockCount: blockCount },
  };
}

// ── 图片 ──
// validate.classifyImages 只认 <img src>，但 drag-carousel 把图放在
// style="background-image:url(...)" 里（微信里比 <img> 更稳，见组件注释）。
// 只统计 <img> 会让图册类组件在报告里显示「图片 0」，作者没法据此判断上传量。
// 这里把 url(...) 里的地址也并进来，按 src 去重。
function collectImageSrcs(html) {
  const body = String(html || '');
  const imgStats = V.classifyImages(body);

  // <img> 的来源判定直接复用 classifyImages：它只收录有 src 的 <img>。
  //
  // 空 src 与缺 src 在发布结果上完全一样（都是缺图），要单独数出来。
  // 这里**逐个 <img> 标签直接判定 src 是否为空**，不再用
  // 「img 标签数 - classifyImages 列表长度」做减法：classifyImages 按地址去重
  // （同一张图出现在 <img> 与 background-image 里只算一张），还把
  // background-image:url(...) 并进列表，两个维度都会让减法把「重复地址」
  // 误算成空 src（重复 URL 的图册会凭空多出一条 IMG_LOCAL_SRC）。
  //
  // 纯空白 src（src="   "）在 classifyImages 里会作为一条 needsUpload 记录留下，
  // 但它实际缺图：先从分类列表里剔掉，再按标签补一条空 src，
  // 保证这类标签只报一次。
  const list = imgStats.list.filter(function (item) {
    return String(item.src == null ? '' : item.src).trim() !== '';
  });
  const imgTagRe = /<img\b[^>]*>/gi;
  let tag;
  while ((tag = imgTagRe.exec(body)) !== null) {
    const attrs = V.parseAttrs(tag[0]);
    let src = '';
    for (const a of attrs) {
      if (a.name.toLowerCase() === 'src') {
        src = String(a.value == null ? '' : a.value).trim();
        break;
      }
    }
    if (!src) list.push({ src: '' });
  }

  // url(...) 里的地址：drag-carousel 把图放在 background-image 里，
  // 只统计 <img> 会让图册在报告里显示「图片 0」。与已有 src 去重，避免同一张图算两次。
  // 标签扫描用 validate 导出的解析器，不自己写 <img> 正则——自写的可选组
  // 会让匹配在 src 处退化成「只吞到 src」，后半截再被当成新标签匹配一次。
  const seen = {};
  for (const item of list) if (item.src) seen[item.src] = true;
  const urlRe = /url\(\s*([^)'"\s]+)\s*\)/gi;
  let m;
  while ((m = urlRe.exec(body)) !== null) {
    const src = m[1];
    if (seen[src]) continue;
    seen[src] = true;
    list.push({ src: src });
  }
  return list;
}

// 来源判定必须和插件实际行为一致（plugin/content/content.js classifyImages）：
//   data:            → 插件上传到素材库，可用
//   http(s)://、//   → 插件下载后上传，可用（// 会被补成 https）
//   其它（相对路径、file:、ftp:）→ 插件归入 local，需用户在面板里手动选文件，
//                                   一键导入的结果就是缺图，所以判 blocking
//
// 组件层（checkComponentSpecs）与渲染层（checkImages）共用这个判定，
// 否则「spec 有结构问题 → 跳过渲染」时本地图片这条会被遮蔽。
function classifySrc(src) {
  const s = String(src || '').trim();
  if (!s) return 'local';
  if (/mmbiz/i.test(s)) return 'mmbiz';
  if (/^data:/i.test(s)) return 'dataURL';
  if (/^(https?:)?\/\//i.test(s)) return 'needsUpload';
  return 'local';
}

function checkImages(html) {
  const out = [];
  const srcs = collectImageSrcs(html);
  const stats = { total: srcs.length, mmbiz: 0, needsUpload: 0, dataURL: 0, list: [] };
  const local = [];

  for (const item of srcs) {
    const src = String(item.src || '').trim();
    const cat = classifySrc(src);
    stats[cat] = (stats[cat] || 0) + 1;
    stats.list.push({ src: src, category: cat });
    if (cat === 'local') local.push({ src: src, index: stats.list.length });
  }

  for (const item of local) {
    const shown = String(item.src).trim() || '(空 src)';
    out.push(issue('IMG_LOCAL_SRC', 'blocking', '图片是本地路径，发布必然缺图',
      'src="' + shown.slice(0, 80) + '" 不是 http(s)/data URL，插件无法上传，'
        + '注入后这张图会消失（content.js 把这类 src 归为 local，只能手动选文件）。',
      '把图片换成 https 外链、data:image/... 内嵌，或先传到公众号素材库再用 mmbiz.qpic.cn 地址。',
      '图片 #' + item.index));
  }

  if (stats.total > 0 && stats.needsUpload === stats.total && stats.total >= 10) {
    out.push(issue('IMG_ALL_NEED_UPLOAD', 'warning', '所有图片都要上传',
      stats.total + ' 张图片全部需要插件下载后上传，导入耗时会明显变长，任一上传失败都会让排版缺图。',
      '频繁复用的图片先放进公众号素材库，spec 里直接写 mmbiz.qpic.cn 地址可以跳过上传。',
      '全部图片'));
  }

  return {
    issues: out,
    stats: {
      imageCount: stats.total,
      mmbiz: stats.mmbiz,
      needsUpload: stats.needsUpload,
      dataURL: stats.dataURL,
      local: local.length,
    },
  };
}

// ── 微信特有机制（渲染层也查，这里只补 validate 管不到的角度）──
// mp-style-type 的「存在」由 validate ⑧ 覆盖；「唯一」不在它职责内，由这里补。
// viewBox 宽度同样由 validate ⑥ 覆盖，这里只在没有 svg 时提示一句，
// 因为 validate ⑥ 对「零个 svg」是静默通过的。
function checkMechanisms(html) {
  const out = [];
  const body = String(html || '');
  const mpCount = (body.match(/<mp-style-type\b/gi) || []).length;
  if (mpCount > 1) {
    out.push(issue('MP_STYLE_TYPE_DUPLICATE', 'blocking', 'mp-style-type 重复',
      '正文里有 ' + mpCount + ' 个 <mp-style-type>。render.js 只保留全文末尾一份，'
        + '多份通常来自手写 HTML 或把组件产物直接拼进正文，会让微信的特殊渲染开关行为不确定。',
      '只保留文末那一个 <mp-style-type data-value="10000"></mp-style-type>，其余删掉。',
      'mp-style-type ×' + mpCount));
  }
  const svgCount = (body.match(/<svg\b/gi) || []).length;
  if (svgCount === 0) {
    out.push(issue('NO_SVG', 'warning', '正文里没有 SVG',
      '全文 ' + (body.match(/<section data-block=/gi) || []).length + ' 个块都不含 SVG。纯 HTML 也能发布，'
        + '但本 skill 的滑动/展开/翻牌效果都依赖 SVG + SMIL。',
      '如果本来就不需要交互动效，忽略这条；需要的话检查组件 type 是否写对。',
      'payload.html'));
  }
  return { issues: out, stats: { svgCount: svgCount, mpStyleTypeCount: mpCount } };
}

// ── 渲染层合规：吃 validate() 的结果 ──
// error → blocking（在微信里不生效，等于白做）；warning → warning（能发但建议改）。
// 不做例外：check 不替作者判断「哪条 error 可以忍」，要放宽只能改 validate 本身。
function checkCompliance(html) {
  const v = V.validate(String(html || ''));
  const issues = [];
  for (const e of v.errors) {
    issues.push(issue(
      'RENDER_' + e.code,
      'blocking',
      '渲染层不合规：' + e.code,
      e.why,
      fixForRenderCode(e),
      e.snippet ? '片段 ' + e.snippet : ''
    ));
  }
  for (const w of v.warnings) {
    issues.push(issue(
      'RENDER_' + w.code,
      'warning',
      '渲染层警告：' + w.code,
      w.why || '',
      fixForRenderCode(w),
      w.snippet ? '片段 ' + w.snippet : ''
    ));
  }
  return { issues: issues, validate: v };
}

// validate 的 why 已经说清「为什么会失效」，fix 只补「怎么改」，
// 不重复 why 的内容——否则同一句话在报告里出现两遍。
const RENDER_FIX = {
  BANNED_ELEMENT: '删掉该元素：<script>/<embed> 换成 SMIL，<style> 改成内联 style，<defs> 用叠色 rect 替代。',
  BANNED_ON_ATTR: '删掉 on* 属性，交互改用 SMIL 的 begin="click" 等事件。',
  BANNED_ATTR_IN_SVG: '删掉 SVG 内的 id/class/defs/href/xlink:*；需要复用就把图形复制多份。',
  URL_QUOTED: '把 url("...") / url(\'...\') 改成 url(...)，不加引号。',
  MAX_WIDTH: '把具体值的 max-width 换成写死的像素 width；只有 max-width:none !important 是允许的。',
  IMG_MAX_WIDTH: '给 <img> 的 style 补 max-width:none !important（组件侧用 primitives.img / leafImg，已统一加）。',
  NEG_MARGIN_LEFT: '不要用负 margin-left，改用 transform: translate 或重算布局。',
  POSITION_NO_FLEX: '给该元素或其祖先补 display:flex，position/z-index 才生效。',
  PERCENT_WIDTH: '把 width="100%" 换成写死的像素宽（画布基准 677）。',
  WH_INDEFINITE: 'width/height 动画改成有限次数 + fill="freeze"，不要用 repeatCount="indefinite"。',
  VIEWBOX_WIDTH: '顶层 svg 的 viewBox 宽改成与 width 属性一致（正文容器 677），即 viewBox="0 0 677 高度"。',
  NO_MP_STYLE_TYPE: '在正文最末尾追加 <mp-style-type data-value="10000"></mp-style-type>（render.js 会自动加，别手删）。',
  TEXT_NO_TSPAN_LEAF: '把 <text> 里的文字包进 <tspan leaf="">…</tspan>（SVG <text> 本身合法——viewBox 组件唯一可靠的文字写法，见 WECHAT_LIMITS §3.5）。',
  NO_LEAF_SPAN: '把行内文字与图片包进 <span leaf="">…</span>：文字写成 <p><span leaf="">文字</span></p>，图片写成 <span leaf=""><img …/></span>。组件侧用 primitives.leafLine / leafImg。',
  STYLE_BUDGET: '压缩内联 style：合并重复声明、删掉不生效的属性，或减少组件数量。',
  MEDIA_QUERY: '把 @media 断点里的规则按目标视口直接内联，删掉断点外壳。',
  SMIL_BAD_ATTRIBUTE_NAME: '把 attributeName 改成 transform，变换种类写到 type。',
  SMIL_MISSING_TYPE: '给 <animateTransform> 补 type（translate/scale/rotate/skewX/skewY）。',
  SMIL_TYPE_NOT_ALLOWED: 'type 换成白名单内的一种：translate/scale/rotate/skewX/skewY。',
  SMIL_UNEXPECTED_ATTRIBUTE_NAME: '去掉 animateMotion 上的 attributeName，轨迹写到 path。',
  SMIL_MOTION_ATTR_NOT_ALLOWED: 'animateMotion 只支持 path 属性。',
  SMIL_ATTR_NOT_ALLOWED: '换成白名单内的属性（见 shared/wechat-limits.json smilAnimatable）。',
};

function fixForRenderCode(e) {
  return RENDER_FIX[e.code] || '按 shared/wechat-limits.json 的白名单改写。';
}

// raw 块的名字（raw-html / raw-svg），不是 raw 块就返回空串。
// 与 render.js 的 componentNameOf 同义：清单页与检查报告都要认得它。
function rawBlockName(b) {
  if (!b || typeof b !== 'object') return '';
  if (b.rawHtml !== undefined && b.rawHtml !== null) return 'raw-html';
  if (b.rawSvg !== undefined && b.rawSvg !== null) return 'raw-svg';
  return '';
}

// ── 组件参数 ──
// 只做「渲染前就能看出来」的显式检查（images 少于 2、reveal 缺字段等），
// 用来给出比组件抛错更具体的 where；渲染本身失败时由 SPEC_RENDER_FAILED 兜底。
function checkComponentSpecs(blocks) {
  const out = [];
  if (!Array.isArray(blocks)) return out;
  blocks.forEach(function (b, i) {
    // raw 块（rawHtml / rawSvg）：不走组件注册表，所以**不要求 type**，
    // 也不查 COMPONENT_REQUIREMENTS（那些参数契约对它一条都不适用）。
    //
    // 但 raw **不是免检通道**：内容里的微信禁用构造照旧由 validate 报出
    // （渲染后进 checkCompliance），raw 与 type/preset/overrides 冲突、
    // rawSvg 根不对，照旧由渲染期抛错（SPEC_RENDER_FAILED）。
    const rawName = rawBlockName(b);
    const where = '第 ' + (i + 1) + ' 个组件（' + (rawName || (b && b.type)) + '）';
    if (rawName) return;
    if (!b || typeof b !== 'object' || !b.type) {
      out.push(issue('COMPONENT_NO_TYPE', 'blocking', '组件缺少 type',
        where + ' 没有 type 字段，render 无法判断要渲染什么。',
        '给这个组件补 "type"，取值见 `node cli.js components`。', where));
      return;
    }
    // type 允许三种写法（见 lib/aliases.js）：英文 canonical type /
    // 清单中文名 / 清单编号。先归一化成 canonical type，
    // 后面的参数检查一律按 canonical 走（COMPONENT_REQUIREMENTS 只认 canonical）。
    //
    // ★ 先查 requirements 表，再走别名解析 ★
    // 表里有的（即 canonical type）直接用——这条老路一个字都不改，
    // 现有断言与产物都不受影响；表里没有的才去别名层查中文名/编号，
    // 查不到再报「未知组件类型」。
    let req = COMPONENT_REQUIREMENTS[b.type];
    if (!req) {
      let resolved = null;
      try {
        resolved = A.resolveType(b.type);
      } catch (e) {
        if (e.code === 'ALIAS_NOT_IMPLEMENTED' || e.code === 'ALIAS_UNSUPPORTED') {
          const planned = e.code === 'ALIAS_NOT_IMPLEMENTED';
          out.push(issue(
            planned ? 'COMPONENT_NOT_IMPLEMENTED' : 'COMPONENT_UNSUPPORTED',
            'blocking',
            planned ? '组件已登记但未实现' : '组件平台不支持',
            where + '：' + (e.item ? e.item.name : String(b.type)) +
              (planned ? ' 已登记进 roadmap，但还没有组件能做出它。' :
                ' 依赖微信正文不支持的能力（JS / 随机数 / 真 3D / 音视频自动播放等）。') +
              (e.item ? '（族 ' + e.item.family + '，优先级 ' + e.item.priority + '）' : ''),
            '改用 ' + (e.suggestions || []).map(function (s) { return s.type; }).join(' / ') +
              ' 之一；或者照 roadmap 把这个组件做出来。',
            where));
        } else {
          out.push(issue('COMPONENT_UNKNOWN', 'blocking', '未知组件类型',
            where + ' 的类型不在可用组件列表里。',
            '改成 ' + R.listComponents().join(' / ') + ' 之一' +
              ((e.suggestions || []).length
                ? '；清单里最接近的是 ' + e.suggestions.map(function (s) {
                  return s.name ? ('「' + s.name + '」（第 ' + s.id + ' 项）') : s.type;
                }).join(' / ')
                : ''),
            where));
        }
        return;
      }
      req = COMPONENT_REQUIREMENTS[resolved.type];
      if (!req) {
        out.push(issue('COMPONENT_UNKNOWN', 'blocking', '未知组件类型',
          where + ' 的类型不在可用组件列表里。',
          '改成 ' + R.listComponents().join(' / ') + ' 之一。', where));
        return;
      }
    }
    if (req.minImages) {
      const n = Array.isArray(b.images) ? b.images.length : 0;
      if (n < req.minImages) {
        out.push(issue('COMPONENT_IMAGES', 'blocking', '图片数量不足',
          where + ' 需要至少 ' + req.minImages + ' 张图片，当前 ' + n + ' 张。滑动/轮播少于 '
            + req.minImages + ' 张没有可切换的内容。',
          '给 images 数组补到 ' + req.minImages + ' 项以上，每项形如 {"src":"https://..."}。', where));
      }
      if (Array.isArray(b.images)) {
        b.images.forEach(function (im, k) {
          if (!im || typeof im !== 'object' || !im.src) {
            out.push(issue('COMPONENT_IMAGE_NO_SRC', 'blocking', '图片缺少 src',
              where + ' 的第 ' + (k + 1) + ' 张图片没有 src，渲染出来是空白块。',
              '给该项补 "src"：https 外链、data:image/... 或 mmbiz.qpic.cn 地址。', where));
            return;
          }
          // 本地路径必须在**组件层**就报出来：spec 存在结构问题时渲染会被跳过
          // （结构错误优先，读者先修结构再回来），若只靠渲染后的 HTML 查图，
          // 这类问题会被结构问题遮蔽，作者要来回两轮才发现缺图。
          const cat = classifySrc(im.src);
          if (cat === 'local') {
            out.push(issue('IMG_LOCAL_SRC', 'blocking', '图片是本地路径，发布必然缺图',
              'src="' + String(im.src).trim().slice(0, 80) + '" 不是 http(s)/data URL，插件无法上传，'
                + '注入后这张图会消失（content.js 把这类 src 归为 local，只能手动选文件）。',
              '把图片换成 https 外链、data:image/... 内嵌，或先传到公众号素材库再用 mmbiz.qpic.cn 地址。',
              where + ' 的第 ' + (k + 1) + ' 张图片'));
          }
        });
      }
    }
    if (req.htmlProps) {
      for (const p of req.htmlProps) {
        if (!b[p] || !String(b[p]).trim()) {
          // 旧名迁移提示：老 spec 还在写 coverHtml / bodyHtml（组件层仍兼容），
          // 报缺新名时告诉写的人这两个名字指的是同一处内容。
          const renamedFrom = req.htmlPropsRenamedFrom && req.htmlPropsRenamedFrom[p];
          out.push(issue('COMPONENT_MISSING_PROP', 'blocking', '组件缺少必填字段',
            where + ' 缺少 ' + p + '；该字段为空时组件无法构建可点击的封面/展开层。',
            '给该组件补 "' + p + '": ' + (req.htmlPropsExample || '"<p>内容</p>"') + '。'
            + (renamedFrom ? '（' + renamedFrom + ' 是老写法，已改名为 ' + p + '）' : ''), where));
        }
      }
    }
    if (req.cardFlip) {
      const hasCards = Array.isArray(b.cards) && b.cards.length > 0;
      const hasPair = b.frontLines && b.backLines;
      if (!hasCards && !hasPair) {
        out.push(issue('COMPONENT_MISSING_PROP', 'blocking', '组件缺少必填字段',
          where + ' 既没有 cards 数组，也没有 frontLines + backLines。',
          '用 "cards": [{"frontLines":["封面"],"backLines":["答案"]}]，或补 frontLines + backLines。', where));
      }
      if (Array.isArray(b.cards)) {
        b.cards.forEach(function (c, k) {
          if (!c || !c.frontLines || !c.backLines) {
            out.push(issue('COMPONENT_MISSING_PROP', 'blocking', '翻牌缺正面或背面',
              where + ' 的第 ' + (k + 1) + ' 张牌 frontLines/backLines 不全。',
              '每张牌都要有 "frontLines"（封面）和 "backLines"（答案），各是一组字符串数组。', where));
          }
        });
      }
    }
  });
  return out;
}

// ── 产物页自包含性 ──
// 只看文章页本身：payload 里内嵌的正文会被 JSON 转义成 \u003c，不会误命中。
// 外链 CSS/JS 在预览页能用，但一旦发布（或把正文单独拷走）样式就丢了，
// 所以它是 warning 而不是 blocking——它不影响微信正文，只影响交接页的可信度。
function checkSelfContained(pageHtml) {
  const out = [];
  if (typeof pageHtml !== 'string' || !pageHtml) return out;
  const hits = [];
  const linkRe = /<link\b[^>]*>/gi;
  let m;
  while ((m = linkRe.exec(pageHtml)) !== null) {
    const tag = m[0];
    if (/\brel\s*=\s*["']?stylesheet/i.test(tag) || /\bhref\s*=\s*["']?(https?:)?\/\//i.test(tag)) {
      hits.push({ kind: 'link', tag: tag });
    }
  }
  const scriptRe = /<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]*)/gi;
  while ((m = scriptRe.exec(pageHtml)) !== null) hits.push({ kind: 'script', tag: m[0], src: m[1] });

  for (const h of hits) {
    out.push(issue('PAGE_NOT_SELF_CONTAINED', 'warning', '文章页引用了外部资源',
      h.kind === 'link' ? '产物页有外部 <link>（' + h.tag.slice(0, 80) + '）。'
        : '产物页有外链脚本 <script src="' + String(h.src).slice(0, 80) + '">。',
      '页面样式与脚本必须内联：render.js 已保证这一点，出现外链说明页面被手工改过或用了旧版本产物。',
      h.kind === 'link' ? '<link>' : '<script src>'));
  }
  return out;
}

// 汇总成对外结构。publishable 只看 blocking：warnings 不阻止发布。
function assemble(issues, stats) {
  const blocking = issues.filter(function (i) { return i.level === 'blocking'; });
  const warnings = issues.filter(function (i) { return i.level === 'warning'; });
  const publishable = blocking.length === 0;
  let summary;
  if (publishable) {
    summary = warnings.length > 0
      ? '可以发布（另有 ' + warnings.length + ' 条警告，建议顺手改掉）'
      : '可以发布';
  } else {
    summary = '有 ' + blocking.length + ' 个阻断项，修完才能发布';
    if (warnings.length > 0) summary += '（另有 ' + warnings.length + ' 条警告）';
  }
  return {
    publishable: publishable,
    blocking: blocking,
    warnings: warnings,
    stats: stats,
    summary: summary,
  };
}

// 检查一份渲染产物（payload 或 {payload, html}）。
// 入参可以是：
//   render() 的返回值 {html, payload, compliance, stats}
//   payload 本体 {version, title, html, meta, compliance}
//   别的检查器返回的 {payload:{...}}
// 返回同一套 {publishable, blocking, warnings, stats, summary}。
function checkArticle(rendered) {
  let payload = null;
  let pageHtml = '';
  if (rendered && typeof rendered === 'object') {
    if (rendered.payload && typeof rendered.payload === 'object') {
      payload = rendered.payload;
      pageHtml = typeof rendered.html === 'string' ? rendered.html : '';
    } else if (typeof rendered.html === 'string') {
      payload = rendered;
    }
  }

  if (!payload) {
    return assemble([issue('ARTICLE_INVALID', 'blocking', '不是可识别的渲染产物',
      'checkArticle 需要 render() 的返回值或 payload 对象（含 title 与 html 字段）。',
      '先调用 render(doc) 再把结果传进来，或用 `node cli.js check --html <article.html>`。',
      'rendered')], {});
  }

  const limits = publishLimits();
  const issues = [];
  const titleIssues = checkTitle(payload.title, limits);
  const body = checkBody(payload.html, limits);
  const images = checkImages(payload.html);
  const mech = checkMechanisms(payload.html);
  const comp = checkCompliance(payload.html);
  const page = checkSelfContained(pageHtml);

  issues.push.apply(issues, titleIssues);
  issues.push.apply(issues, body.issues);
  issues.push.apply(issues, images.issues);
  issues.push.apply(issues, mech.issues);
  issues.push.apply(issues, comp.issues);
  issues.push.apply(issues, page);

  const vstats = comp.validate.stats;
  const stats = {
    titleLength: typeof payload.title === 'string' ? payload.title.length : 0,
    blockCount: body.stats.blockCount,
    bodyChars: body.stats.bodyChars,
    bodyHtmlBytes: String(payload.html || '').length,
    svgCount: mech.stats.svgCount,
    imageCount: images.stats.imageCount,
    // 与 stats.images 重复，但平铺一份让 CI 不必往下钻一层就能断言数量。
    mmbiz: images.stats.mmbiz,
    needsUpload: images.stats.needsUpload,
    dataURL: images.stats.dataURL,
    localImages: images.stats.local,
    images: images.stats,
    styleBytes: vstats.styleBytes,
    styleBudgetChars: vstats.styleBudgetChars,
    mpStyleTypeCount: mech.stats.mpStyleTypeCount,
    renderErrors: comp.validate.errors.length,
    renderWarnings: comp.validate.warnings.length,
    limits: limits,
  };
  return assemble(issues, stats);
}

// 检查一份 spec（{title, blocks:[...]}）。
//
// 做法是「先渲染、再查」：组件参数错误在渲染期由组件自己抛，比这里逐条预判更准，
// 也不会出现两份参数校验。渲染都过不了的文章，本来也不可能发布。
// 显式的组件参数检查（checkComponentSpecs）只用来把 where 定位到具体组件序号，
// 并且在渲染失败时给出比异常栈更可操作的 fix。
function check(doc) {
  const limits = publishLimits();
  const structural = [];

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    structural.push(issue('SPEC_INVALID', 'blocking', '规格不是对象',
      'spec 顶层必须是 { title, blocks }。',
      '检查 spec.json 是否只包了一层；数组请用 {"title": "...", "blocks": [...]} 包起来。',
      'spec'));
    return assemble(structural, {});
  }

  // 标题一律在 spec 原文上查：render() 会把首尾空白裁掉、空标题直接抛错，
  // 只看渲染后的 payload 既看不见空白，也拿不到「标题为空」这个具体原因。
  // 渲染后的 payload 不再重复查标题（见下方 fromRender 的过滤）。
  structural.push.apply(structural, checkTitle(doc.title, limits));
  if (!Array.isArray(doc.blocks)) {
    structural.push(issue('SPEC_NO_BLOCKS', 'blocking', '缺少 blocks 数组',
      'spec 里没有 blocks 字段或它不是数组（当前 ' + typeof doc.blocks + '）。',
      '加 "blocks": [ { "type": "reveal", ... } ]。', 'spec.blocks'));
    return assemble(structural, { titleLength: typeof doc.title === 'string' ? doc.title.length : 0 });
  }
  if (doc.blocks.length === 0) {
    structural.push(issue('SPEC_EMPTY_BLOCKS', 'blocking', 'blocks 为空',
      'blocks 是空数组，没有可渲染的组件。',
      '至少加一个组件，可用类型见 `node cli.js components`。', 'spec.blocks'));
  }
  structural.push.apply(structural, checkComponentSpecs(doc.blocks));

  // 结构层已经注定发不了时，跳过渲染：否则组件抛错会盖掉更具体的结构问题，
  // 作者要先修 A 才能看到 B，来回两轮。
  const structuralBlocking = structural.some(function (i) { return i.level === 'blocking'; });
  if (structuralBlocking) {
    return assemble(structural, { titleLength: typeof doc.title === 'string' ? doc.title.length : 0 });
  }

  let rendered;
  try {
    rendered = R.render(doc);
  } catch (e) {
    structural.push(issue('SPEC_RENDER_FAILED', 'blocking', '渲染失败',
      e.message,
      '按错误提示修 spec；组件参数契约见 skill/mp-wechat-layout/SKILL.md 的组件表。',
      '渲染阶段'));
    return assemble(structural, {});
  }

  // checkArticle 也会查标题，但那是渲染后 trim 过的标题，且问题在上面已从 spec
  // 原文报过一份。去掉它的标题条目，避免同一问题在报告里出现两遍。
  const result = checkArticle(rendered);
  const fromRender = result.blocking.concat(result.warnings).filter(function (i) {
    return i.code.indexOf('TITLE_') !== 0;
  });
  return assemble(structural.concat(fromRender), result.stats);
}

// 从已经渲染好的文章页里取出「标题 + 正文」。
//
// 当前格式（2026-11 起）：正文在 <!--pv-body--> 标记内，标题在页头 <h1>。
// 这是 push 用的同一套边界——两边切正文的规则必须一致，否则「检查过的稿子」
// 和「投出去的稿子」会是两篇东西。
//
// 兼容旧产物：老文章页把 payload 内嵌在 <script type="application/json"> 里，
// 那个交接已经移除，但用户手里可能还有历史页面，检查器不该对它们直接罢工。
function extractPayload(pageHtml) {
  const html = String(pageHtml || '');

  const body = P.markedBody(html);
  if (body !== null) {
    return {
      payload: {
        version: 1,
        title: P.firstTitleFromHtml(html),
        html: body,
      },
      pageHtml: html,
    };
  }

  const re = /<script\b[^>]*type\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  let found = null;
  while ((m = re.exec(html)) !== null) {
    let obj;
    try {
      // render.js 会把 < > & 转成 \u003c 等，JSON.parse 会自动还原，不需要额外反转义。
      obj = JSON.parse(m[1]);
    } catch (e) {
      continue;
    }
    if (obj && typeof obj === 'object' && typeof obj.html === 'string') found = obj;
  }
  return { payload: found, pageHtml: html };
}

module.exports = {
  check,
  checkArticle,
  extractPayload,
  checkTitle,
  checkImages,
  checkSelfContained,
  checkComponentSpecs,
  publishLimits,
  visibleText,
  COMPONENT_REQUIREMENTS,
  DEFAULT_PUBLISH_LIMITS,
};
