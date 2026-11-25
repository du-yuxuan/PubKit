// 尾部隐形外链阵列（ghost-links）——a1 效果 8 的复刻。
//
// 出处：立项调研资料：案例分析-a1-大疆MicMini2S.md §效果 8（位于全文
// 98.1%–99.8%）。底部一张画好了社媒图标的整图，上面盖几条透明热区，
// 读者看到的是完整底图、点到的是隐形外链（`opacity:0` 不阻止点击——
// pointer-events 仍是 auto）。
//
// ── 与 a1 的差异（三句，效果等价、机制不同）──
//
//   ① a1 用 flex 三列（`display:flex;justify-content:center` + 每列
//      `width:33%`）做相对布局，热区是「整列」；本项目用**绝对坐标**的
//      foreignObject 热区（每条 link 自带 x/y/width/height）——编辑器排版
//      工具的 flex 列宽依赖容器宽度换算，绝对坐标在 677 画布上是一比一的。
//      效果等价：点图标所在区域跳转。
//   ② a1 每列内是 `<span leaf=""><a href><img></a></span>`（图标由图里那张
//      底图提供，热区里还挂一张 img）；本项目每链一个 foreignObject 内的
//      `<a>` + 一个占位 section，**不挂 img**——图标全画在底图里，热区只是
//      一个透明可点的盒子（少一层图片，也少一次图片上传）。
//   ③ **href 必须落在 foreignObject 内**：插件 sanitizeSVG 剥 svg 内非 fo
//      元素的 href（SVG_BANNED_ATTRS 含 href，content.js:696、:839-848），
//      但用 `!el.closest('foreignObject')` 把 fo 里的 HTML 整棵排除在 scrub
//      之外（content.js:869-884）——fo 是外链在编辑器注入链路唯一可能存活的
//      载体。**不写 xmlns**：fo 内是 **HTML 解析上下文**，`<a>` 天生就是
//      HTML anchor，不需要命名空间声明来纠偏——a1 写 `xmlns="…xhtml"` 是
//      **它**的解析上下文需要（在 SVG 上下文里把 <a> 强制成 XHTML 元素）。
//      （注意：`xmlns="…"`（无冒号）**不会**被插件剥掉，被剥的是
//      `xmlns:xlink` 这类带冒号的前缀——旧注释在这里写错过，fix round 2 订正。）
//
// ── 结构：底图 svg + 热区 fo 块在**同一个 svg 内** ──
//
// 外层 section 是 `height:0px`（不占布局高度，底图与热区都溢出可见——尾部
// 阵列不该把后面的内容推下去），里面是**一个** svg：
//
//   <section style="height:0px;isolation:isolate">
//     <svg viewBox="0 0 677 500" width="677" …>
//       … 底图的背景图（根 svg 自己扛 background-image）…
//       <foreignObject x="80" y="380" width="160" height="120">
//         <a href="…" target="_blank" style="display:block;width:100%;height:100%;opacity:0">
//           <section style="width:100%;height:100%"></section></a>
//       </foreignObject>
//       …
//     </svg>
//   </section>
//
// 热区用 **foreignObject 自己的几何属性**定位（x/y/width/height 是 SVG 用户
// 单位，与底图同一套坐标系）——热区与图标严格对齐，不靠 margin 推算。
// `<a>` 自己撑满 fo 视口（`width:100%;height:100%`）+ `display:block`，
// 否则锚点是行内盒、点不到整个热区；`opacity:0` 让它隐形，
// 但**不关 pointer-events**——opacity:0 不阻止点击（a1 效果 8 同款）。
//
// 画布高兜底：svg 默认 overflow:hidden，热区底边超出 viewBox 会被裁掉
// （看不见也点不着）。正常用法里热区都压在底图上（y+h ≤ 底图高）；
// 有人把热区放到图外时，这里自动把画布撑高，而不是静默裁掉。
//
// ── 为什么 fo 内可以写 href（校验器与插件对齐后）──
//
// 插件 sanitizeSVG 对 svg 根 + 全部后代剥 id/class/defs/href/xlink:*
// （content.js:696、:839-848），但用 `!el.closest('foreignObject')` 把 fo 里的
// HTML 整棵排除在 scrub 之外（:869-884）——fo 是外链在编辑器注入链路唯一
// 可能存活的载体。
//
// **不写 xmlns** 的理由是**解析上下文**，不是「会被剥掉」：fo 内是 HTML 解析
// 上下文，`<a>` 天生就是 HTML anchor，不需要命名空间声明来纠偏——a1 写
// `xmlns="http://www.w3.org/1999/xhtml"` 是**它**的解析上下文需要（在 SVG
// 上下文里把 <a> 强制成 XHTML 命名空间元素）。
// （事实澄清：`xmlns="…"`（无冒号）**不会**被插件剥掉——被剥的是
// `xmlns:xlink` 这类**带冒号**的前缀。旧注释在这里写错过，fix round 2 订正。）
//
// 校验器侧同步（2026-11-01 fix round 1，controller 裁定）：validate 检查③
// 原本把 svg 块内任何元素的禁用属性都判 BANNED_ATTR_IN_SVG、没有 fo 例外，
// 与插件不对称——它禁掉的正是插件明确允许、且本组件依赖的载体。③ 已加上
// fo 例外（与 content.js 同语义），本组件因此可以按 brief 的原形态
// （热区在 svg 内、纯绝对坐标）落地。
//
// ── columns ──
//
// 只支持 `'auto'`（默认）：按 links 数量把 677 画布均分列宽
// （`P.splitZones(n, 677)`，末段吸收取整残余，总和恰好 677）。
// link 未显式给 x/width 时按列补（x = 列起点、width = 列宽），y 未给默认 0、
// height 未给默认底图高——即「整列热区」，正是 a1 的 3×33% 形态。
// 显式给了 x/y/width/height 的一律以显式值为准
// （测试与 demo 都走显式坐标）。columns 是 a1 相对布局的残留入口，
// 保留它只为让「不想算坐标」的调用方有一条路；其余值抛错，不静默降级。
//
// 抛错：src 空、height 空或非有限数值、links 空、links 超过 8（尾部社媒行是有限的，
// 超量不是排版需求而是滥用）、columns 非 'auto'、单条 link 缺 href。
'use strict';

const P = require('../lib/primitives.js');

// <a> 的属性串。href 过 escAttr（地址里带 & 是常态，例：?a=1&b=2）。
function buildLinkAttrs(href, target, style) {
  const parts = [' href="' + P.escAttr(href) + '"'];
  if (target !== undefined && target !== null && target !== '') {
    parts.push(' target="' + P.escAttr(target) + '"');
  }
  if (style) parts.push(' style="' + P.escAttr(style) + '"');
  return parts.join('');
}

// 尾部社媒行的上限。a1 是 3～4 条；给 8 是留足余量又不至于让人把整页
// 外链都堆成一个隐形阵列（那既不是排版需求，也会把点击区铺满正文）。
const MAX_LINKS = 8;

function ghostLinks(props) {
  props = props || {};

  const src = props.src;
  if (src === undefined || src === null || src === '') {
    throw new Error('ghost-links: src 不能为空（尾部隐形外链阵列的底图地址）');
  }

  const height = props.height;
  if (height === undefined || height === null || height === '') {
    throw new Error('ghost-links: height 不能为空（底图高 = viewBox 高，调用方按设计稿比例算好）');
  }
  // 数值校验（与 clip-reveal 的 coverH/fullH、dismiss-overlay 的 viewH 一致）：
  // 字符串/NaN 会被 Number() 转成 NaN，静默产出 viewBox="0 0 677 NaN"，
  // 宁肯友好抛错。校验后 bgH 即 height 本身。
  if (!(typeof height === 'number' && isFinite(height))) {
    throw new Error('ghost-links: height 必须是有限数值（底图高 = viewBox 高，得到 ' +
      JSON.stringify(height) + '）');
  }
  const bgH = height;

  const links = props.links;
  if (!Array.isArray(links) || links.length === 0) {
    throw new Error('ghost-links: links 不能为空（至少一条隐形外链）');
  }
  if (links.length > MAX_LINKS) {
    throw new Error('ghost-links: links 最多 ' + MAX_LINKS + ' 条（当前 ' + links.length +
      ' 条）。尾部社媒行是有限的，超量不是排版需求而是滥用');
  }

  const columns = props.columns === undefined || props.columns === null ? 'auto' : props.columns;
  if (columns !== 'auto') {
    throw new Error('ghost-links: columns 只支持 "auto"（按 links 数量均分列宽，当前 ' +
      JSON.stringify(props.columns) + '）');
  }

  const n = links.length;
  // 均分列宽走 splitZones（既有真相源）：它让末段吸收取整残余，总和恰好 677。
  // 自己算 round(677/n) 会让末列差出取整残余（2 列时 339+339=678，溢出 1px）。
  const colZones = P.splitZones(n, P.WECHAT_BODY_WIDTH);

  const zones = [];
  let svgH = bgH;
  for (let i = 0; i < n; i++) {
    const link = links[i] || {};
    const href = link.href;
    if (href === undefined || href === null || href === '') {
      throw new Error('ghost-links: 第 ' + (i + 1) + ' 条 link 缺 href（隐形外链的跳转地址）');
    }
    // 显式坐标优先；缺的按 columns:'auto' 的均分列补。
    const x = link.x === undefined || link.x === null ? colZones[i].x : link.x;
    const w = link.width === undefined || link.width === null ? colZones[i].width : link.width;
    const y = link.y === undefined || link.y === null ? 0 : link.y;
    const h = link.height === undefined || link.height === null ? bgH : link.height;
    const target = link.target === undefined ? '_blank' : link.target;

    const px = Number(x);
    const py = Number(y);
    const pw = Number(w);
    const ph = Number(h);

    // 定位交给 foreignObject 自己的几何属性（x/y/width/height 是 SVG 用户单位，
    // 跟底图同一套坐标系）——热区与图标严格对齐，不靠 margin 推算。
    //
    // <a> 自身要 display:block + 撑满 fo 视口（fo 的 HTML 视口宽高就是
    // width/height），否则锚点是行内盒、点不到整个热区。opacity:0 让它隐形，
    // 但**不关 pointer-events**——opacity:0 不阻止点击（a1 效果 8 同款）。
    const aHtml = '<a' + buildLinkAttrs(href, target) +
      ' style="display:block;width:100%;height:100%;opacity:0">' +
      '<section style="width:100%;height:100%"></section></a>';
    zones.push(P.foreignObject({
      x: px, y: py, width: pw, height: ph,
      html: aHtml,
    }));
    // 画布必须装得下所有热区：svg 默认 overflow:hidden，热区底边超出 viewBox
    // 就会被裁掉（看不见也点不着）。正常用法里热区都压在底图上（y+h ≤ 底图高），
    // 这里只是兜底——有人把热区放到图外时，自动把画布撑高而不是静默裁掉。
    if (py + ph > svgH) svgH = py + ph;
  }

  // 底图 svg（svgBgCard）+ 热区 fo 块，**都在同一个 svg 里**。
  // svgBgCard 返回的是零子元素的完整 svg 标签，这里把热区插进它的 </svg> 前。
  // svgH 用撑高后的值：svgBgCard 的 viewBox 高由 height 参数决定，所以先按
  // 最终高度生成再插子元素。
  const bgCard = P.svgBgCard({ src: src, height: svgH });
  const closeAt = bgCard.lastIndexOf('</svg>');
  const bgWithZones = bgCard.slice(0, closeAt) + zones.join('') + bgCard.slice(closeAt);

  return '<section style="height:0px;isolation:isolate">' +
    bgWithZones +
    '</section>' +
    P.mpStyleType();
}

module.exports = ghostLinks;
