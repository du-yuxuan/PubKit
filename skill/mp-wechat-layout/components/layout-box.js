// 等分布局盒（layout-box）—— 2–6 张图卡按等分列宽排一行，可横向滑动。
//
// 出处：清单第 38 项「等分容器滑动」、第 773/912 项「非全屏容器滑动 / 吸附滑动」。
// 与 drag-carousel 的分工：drag-carousel 是「一屏一帧」的整屏图册；layout-box
// 是「一个容器里并排 N 个等分格子」，每格是一张图 + 可选标题/说明/外链，
// 默认静态排布，`scroll:true` 时变成容器内横向滑动。
//
// ── 两种模式（列数契约）──
//
// 静态（默认，scroll:false）：格子必须恰好排满一行且不滚动，所以
// `columns` 必须等于 `items.length`（不传 = `min(items.length, 4)`）。
// columns 上限 4，因此静态布局最多 4 项；5–6 项必须开 `scroll:true`
// （排成可横滑的单行）或拆成多个 layout-box，否则组件抛错。
// 横滑（scroll:true）：列数 2–4、项数 2–6，`columns` 可以小于
// `items.length`（不传时沿用旧默认 `min(items.length, 2)`）——一行总宽
// 超过 100%，超出的部分正是横向滚动的来源。
//
// ── 结构（复用 drag-carousel 的 proven path）──
//
//   <section style="display:block;width:100%;white-space:nowrap;…">
//     <section style="display:inline-block;vertical-align:top;white-space:normal;
//                     width:32%;margin-right:2%;scroll-snap-align:start;…">
//       <span leaf=""><img …/></span>
//       <p style="…"><span leaf="">标题</span></p>
//       <p style="…"><span leaf="">说明</span></p>
//     </section>
//     …
//   </section>
//
// 格子宽 = `(100 - gap × (columns - 1)) / columns` **百分比**，格间距 = `gap%`，
// 最后一格不带 margin-right——单屏 columns 格相加恰好 100%。静态模式下
// columns === items.length，整行恰好 100%、不会横向溢出；scroll 模式下
// 多出的格子落在容器外，由横向滚动查看。三者相加不依赖 flex-basis / calc /
// float / position（微信对这几项的支持有缺口，见 drag-carousel 文件头）。
// 外层 `white-space:nowrap` 让 inline-block 格子排成一行，格子自己
// `white-space:normal` 让标题/说明正常换行。
//
// ── 外链 ──
//
// item.href 存在时，整格包在 HTML `<a href target>` 里（`display:inline-block`
// 的锚点，几何与普通格子完全一致）。**微信外链注意**：正文里的外部链接可能被
// 平台改写或只放行白名单域名，`href` 是尽力而为；发布前务必真机点一次。
// 这里不把 href 写进 SVG（本组件是纯 HTML，没有 SVG 图层），所以不受插件
// sanitizeSVG 的 href 剥除影响。
//
// ── 图片与文字 ──
//
// 图片走 P.leafImg（`<span leaf="">` 包裹是 ProseMirror 的硬要求；不包会被
// 踢出容器、排布塌成竖排）。`height` 是图片高度（px），`object-fit:cover`
// 让不同比例的图都铺满格子。标题/说明走 P.leafLine（HTML 段落 + leaf span），
// 颜色取 token（paper.ink / paper.muted）。注意 P.textLeaf 是 SVG `<text>`
// 专用，不能用在 HTML 正文里，所以这里不用它。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

const MIN_ITEMS = 2;
const MAX_ITEMS = 6;

// 百分比数值格式化：去掉浮点尾差（32.00000000000001 → 32），默认路径
// 也不出现多余的 ".0"。与 drag-carousel 的 frameWidth 同一条收敛规则。
function pct(n) {
  return String(Math.round(n * 1e6) / 1e6);
}

function layoutBox(props) {
  props = props || {};

  const items = props.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('layout-box: items 不能为空（等分布局盒至少 ' + MIN_ITEMS + ' 项）');
  }
  if (items.length < MIN_ITEMS) {
    throw new Error('layout-box: items 至少 ' + MIN_ITEMS + ' 项（当前 ' + items.length + ' 项）');
  }
  if (items.length > MAX_ITEMS) {
    throw new Error('layout-box: items 最多 ' + MAX_ITEMS + ' 项（当前 ' + items.length +
      ' 项）。超过 6 项不是等分布局，改用 drag-carousel');
  }

  const height = props.height;
  if (height === undefined || height === null || height === '') {
    throw new Error('layout-box: height 不能为空（图片高度 px）');
  }
  if (!(typeof height === 'number' && isFinite(height) && height > 0)) {
    throw new Error('layout-box: height 必须是有限正数（当前 ' + JSON.stringify(height) + '）');
  }

  const scroll = props.scroll === true;
  // 静态布局必须让所有格子恰好排满一行：默认列数 = 项数（封顶 4）。
  // 横滑布局沿用旧默认 min(items.length, 2)——一行放不下时横向滚动即可。
  const defaultColumns = scroll ? Math.min(items.length, 2) : Math.min(items.length, 4);
  const columns = props.columns === undefined ? defaultColumns : props.columns;
  if (!(typeof columns === 'number' && isFinite(columns) &&
    Math.floor(columns) === columns && columns >= 2 && columns <= 4)) {
    throw new Error('layout-box: columns 必须是 2–4 的整数（当前 ' +
      JSON.stringify(props.columns) + '）' +
      (!scroll && items.length > 4
        ? '；items 为 5–6 项时静态布局放不下，请用 scroll:true（或拆成多个 layout-box）'
        : ''));
  }
  // 静态布局没有横向滚动：列数少于项数会横向溢出，多于项数会留下空列。
  // 两种错法都直接抛错，并给出两条可执行的出路。
  if (!scroll && columns !== items.length) {
    throw new Error('layout-box: 静态布局要求 columns === items.length（当前 columns=' +
      columns + '，items=' + items.length + '）。静态布局的等分格排成一行且不滚动，' +
      '列数与项数不等会横向溢出或留下空列；' +
      (items.length > 4
        ? 'items 超过 4 项时请用 scroll:true 排成可横滑的单行，或拆成多个 layout-box'
        : '请把 columns 设为 ' + items.length + '，或用 scroll:true 排成可横滑的单行'));
  }

  const gap = props.gap === undefined ? 2 : props.gap;
  if (!(typeof gap === 'number' && isFinite(gap) && gap >= 0 && gap <= 20)) {
    throw new Error('layout-box: gap 必须是 0–20 的数值（容器宽百分比，当前 ' +
      JSON.stringify(props.gap) + '）');
  }

  // snap 不传时跟着 scroll 走（scroll 默认吸附；静态布局没有 snap 语义）。
  const snap = props.snap === undefined ? scroll : props.snap !== false;
  const showScrollbar = props.showScrollbar === true;
  const caption = props.caption !== false;

  // 等分宽度：columns 格 + (columns-1) 个 gap 恰好 100%。
  const cellPct = (100 - gap * (columns - 1)) / columns;
  const cellWidth = pct(cellPct) + '%';
  const gapWidth = pct(gap) + '%';

  // 逐项校验：src 必填；href 给了必须是非空字符串；target 给了必须是字符串。
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    if (typeof it.src !== 'string' || !it.src.trim()) {
      throw new Error('layout-box: 第 ' + (i + 1) + ' 项的 src 不能为空（图片地址）');
    }
    if (it.href !== undefined && it.href !== null) {
      if (typeof it.href !== 'string' || !it.href.trim()) {
        throw new Error('layout-box: 第 ' + (i + 1) + ' 项的 href 必须是非空字符串（当前 ' +
          JSON.stringify(it.href) + '）');
      }
    }
    if (it.target !== undefined && it.target !== null && typeof it.target !== 'string') {
      throw new Error('layout-box: 第 ' + (i + 1) + ' 项的 target 必须是字符串（当前 ' +
        JSON.stringify(it.target) + '）');
    }
  }

  // 外层容器：nowrap 行内格式化上下文；scroll 时开横向滚动 + 吸附。
  // 非 scroll 不写 overflow（等分格恰好占满 100%，没有可滚内容）。
  const outerStyle = [
    'display:block',
    'width:100%',
    'white-space:nowrap',
    scroll ? 'overflow-x:scroll' : '',
    scroll ? 'overflow-y:hidden' : '',
    scroll ? '-webkit-overflow-scrolling:touch' : '',
    scroll ? (snap ? 'scroll-snap-type:x mandatory' : 'scroll-snap-type:none') : '',
    scroll && !showScrollbar ? 'scrollbar-width:none' : '',
    scroll && !showScrollbar ? '-ms-overflow-style:none' : '',
    'line-height:0',
  ].filter(Boolean).join(';');

  const captionHtml = function (it) {
    if (!caption) return '';
    const title = it.title === undefined || it.title === null ? '' : String(it.title);
    const text = it.text === undefined || it.text === null ? '' : String(it.text);
    let out = '';
    if (title) {
      out += P.leafLine({
        text: title,
        style: 'margin:' + T.space.sm + 'px 0 0;font-size:' + T.type.item.size +
          'px;line-height:' + T.type.item.leading + ';color:' + T.color.paper.ink +
          ';font-weight:600',
      });
    }
    if (text) {
      out += P.leafLine({
        text: text,
        style: 'margin:' + T.space.xs + 'px 0 0;font-size:' + T.type.hint.size +
          'px;line-height:' + T.type.hint.leading + ';color:' + T.color.paper.muted,
      });
    }
    return out;
  };

  const cells = items.map(function (it, i) {
    const cellStyle = [
      'display:inline-block',
      'vertical-align:top',
      'white-space:normal',
      'width:' + cellWidth,
      i < items.length - 1 && gap > 0 ? 'margin-right:' + gapWidth : '',
      scroll && snap ? 'scroll-snap-align:start' : '',
      'line-height:0',
    ].filter(Boolean).join(';');

    const imgHtml = P.leafImg({
      src: it.src,
      alt: it.alt || '',
      width: '100%',
      height: height,
      style: 'object-fit:cover;background-color:' + (it.bg || T.color.placeholder),
    });
    const inner = imgHtml + captionHtml(it);

    if (it.href !== undefined && it.href !== null && it.href !== '') {
      // 整格可点：锚点自己承担 inline-block 几何（width/margin/snap 与普通
      // 格子逐项相同），里面的 section 只负责 display:block 撑满。
      const target = it.target === undefined ? '_blank' : it.target;
      let aAttrs = ' href="' + P.escAttr(it.href) + '"';
      if (target !== undefined && target !== null && target !== '') {
        aAttrs += ' target="' + P.escAttr(target) + '"';
      }
      return '<a' + aAttrs + ' style="' + P.escAttr(cellStyle + ';color:inherit;text-decoration:none') + '">' +
        '<section style="display:block;width:100%">' + inner + '</section>' +
        '</a>';
    }
    return '<section style="' + cellStyle + '">' + inner + '</section>';
  }).join('');

  return '<section style="' + outerStyle + '">' +
    cells +
    '</section>' + P.mpStyleType();
}

module.exports = layoutBox;
