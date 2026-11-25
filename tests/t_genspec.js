// 第六节未处理项：mp-style-type / viewBox 750 / foreignObject 属「生成规范」而非「过滤规则」。
// 本文件把这些决策固化为回归测试：sanitizeSVG 不得破坏它们，warnSVGPitfalls 不得误报。
const H = require('./harness.js');
const fs = require('fs');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const src = fs.readFileSync(__dirname + '/../plugin/content/content.js', 'utf8');
const cs = src.indexOf('const SVG_BANNED_ATTRS');
const ce = src.indexOf('function classifyImages');
H.checkTrue('extract markers found', cs > 0 && ce > cs);
const api = w.eval(['(function () {', src.slice(cs, ce), 'return { sanitize: sanitizeSVG, warn: warnSVGPitfalls };', '})()'].join(String.fromCharCode(10)));
const svg = api.sanitize;
const warn = api.warn;

// ── 1. mp-style-type 必须原样保留 ──
// 微信在文末用 <mp-style-type data-value="10000"/> 启用特殊渲染，display:none 由微信处理。
{
  const html = '<p>正文</p><mp-style-type data-value="10000"></mp-style-type>';
  const out = svg(html);
  H.checkContains('mp-style-type preserved', out, 'mp-style-type');
  H.checkContains('mp-style-type data-value preserved', out, 'data-value=');
  H.check('mp-style-type 不触发 SVG 警告', warn(html).length, 0);
}
{
  // 自闭合写法同样保留
  const out = svg('<section><mp-style-type data-value="10000"/></section>');
  H.checkContains('self-closing mp-style-type preserved', out, 'mp-style-type');
}

// ── 2. viewBox="0 0 750 ..." 不得被改写，也不得误报 ──
{
  const html = '<svg viewBox="0 0 750 400" width="750" height="400"><rect width="100" height="50"/></svg>';
  const out = svg(html);
  H.checkContains('viewBox 750 kept', out, 'viewBox="0 0 750 400"');
  H.checkContains('width=750 kept', out, 'width="750"');
  H.checkContains('height=400 kept', out, 'height="400"');
  H.check('750 画布不触发任何警告', warn(html).length, 0);
}
{
  // 百分比子元素仍要警告（生成规范要求写死像素）
  const r = warn('<svg viewBox="0 0 750 400"><rect width="50%"/></svg>');
  H.check('750 画布内的百分比子元素仍被警告', r.length, 1);
}

// ── 3. foreignObject 是嵌套布局核心，必须完整保留 ──
{
  const html = '<section><section><svg><g><foreignObject><section><p>嵌套正文</p></section></foreignObject></g></svg></section></section>';
  const out = svg(html);
  H.checkContains('foreignObject preserved', out, 'foreignObject');
  H.checkContains('nested section preserved', out, '<section><p>');
  H.check('嵌套结构不触发 SVG 警告', warn(html).length, 0);
}

// ── 4. 三项规范同时出现的真实组合 ──
{
  const html = ['<svg viewBox="0 0 750 1000">',
    '<g><foreignObject><section><p>嵌套内容</p></section></foreignObject></g>',
    '<animate attributeName="opacity" values="1;0" repeatCount="indefinite"/>',
    '</svg>',
    '<mp-style-type data-value="10000"></mp-style-type>'].join('');
  const out = svg(html);
  H.checkContains('combo viewBox kept', out, 'viewBox="0 0 750 1000"');
  H.checkContains('combo foreignObject kept', out, 'foreignObject');
  H.checkContains('combo mp-style-type kept', out, 'mp-style-type');
  H.checkContains('combo animate kept', out, '<animate');
  H.check('combo no warnings', warn(html).length, 0);
  H.checkContains('combo SVG 元素仍加 outline:none', out, 'outline: none');
}

// ── 5. sanitize 不得把未知自定义元素抹掉（白名单之外的保留） ──
{
  const out = svg('<mp-style-type data-value="10000"/><custom-widget a="1">x</custom-widget>');
  H.checkContains('custom element preserved', out, 'custom-widget');
  H.checkContains('custom element attribute preserved', out, 'a=');
}

H.summary();