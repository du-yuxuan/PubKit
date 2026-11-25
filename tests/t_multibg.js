// Regression: 多背景声明（background-image:url(封面),url(全图)）里第二个 url
// 没被换成 CDN 地址 → 注入前守卫误拦（明明 13 张图全传成功，却报「1 处图片
// 未上传成功（还是 data: 地址），已停止注入」）。
//
// 根因：replaceBgImageUrls 的正则要求每个 url( 前面**紧挨着**
// background-image:，而多背景声明只有第一个 url 满足；第二个前面是 "),"。
// 漏网的 data: 地址留在最终 HTML 里，被 findLeftoverDataUris 数到 1 处。
//
// 这里钉住修复后的行为：
//   1. 逐个 url(…) 查表替换 —— 单/双/单引号、多背景、逗号与空白形态都换；
//   2. 查表未命中（url(#fragment)、普通外链、url() 空值）原样不动；
//   3. 上传失败的那一段被涂成 url()，元素与第一段保留；
//   4. CDN 里的 & 仍做实体转义、$& 不被 String.replace 展开；
//   5. 端到端：替换完成后 findLeftoverDataUris 返回 null（就是本 bug 的回归点）；
//   6. 守卫文案带上首个残留处的前文片段（好定位），但不含 data URI 本身。
const fs = require('fs');
const path = require('path');
const { makeDom, load, check, checkTrue, summary } = require('./harness.js');
const { extractFunctions } = require('./extract.js');

const SRC = path.join(__dirname, '..', 'plugin', 'content', 'content.js');
const src = fs.readFileSync(SRC, 'utf8');

const w = makeDom();
load(w, SRC);

const fnSrc = extractFunctions(src, [
  'escapeHtml', 'unescapeHtml',
  { name: 'replaceBgImageUrls', indent: true },
  { name: 'replaceImageUrls', indent: true },
  { name: 'findLeftoverDataUris', indent: true }
]);

// ── 测试用的小体积 data URI（不必造兆级）──
const A = 'data:image/png;base64,AAAA';
const B = 'data:image/png;base64,BBBB';
const C = 'data:image/png;base64,CCCC';
const RAW_A = 'https://mmbiz.qpic.cn/a/640?wx_fmt=png&wxfrom=5';
const RAW_B = 'https://mmbiz.qpic.cn/b/640?wx_fmt=png&wxfrom=5';
const RAW_C = 'https://mmbiz.qpic.cn/c/640?wx_fmt=png&wxfrom=5';
// 插入形态（& 实体转义后的样子，见 t_datauri.js / t_dollar.js）
const CDN_A = RAW_A.replace(/&/g, '&amp;');
const CDN_B = RAW_B.replace(/&/g, '&amp;');
const CDN_C = RAW_C.replace(/&/g, '&amp;');

// 走真实查表路径：注入 uploadedUrlMap / uploadedFailed，与插件里同构。
function run(htmlIn, okMap, failSet) {
  const script = [
    '(function () {',
    '  var uploadedUrlMap = new Map(' + JSON.stringify(okMap) + ');',
    '  var uploadedFailed = new Set(' + JSON.stringify(failSet) + ');',
    fnSrc,
    '  return replaceImageUrls(' + JSON.stringify(htmlIn) + ');',
    '})()'
  ].join('\n');
  return w.eval(script);
}

// 直接跑 replaceBgImageUrls（不经过两张表），用来单独验证正则形态。
function runBg(htmlIn, replacerBody) {
  const script = [
    '(function () {',
    fnSrc,
    '  return replaceBgImageUrls(' + JSON.stringify(htmlIn) + ', ' + replacerBody + ');',
    '})()'
  ].join('\n');
  return w.eval(script);
}

// 跑 findLeftoverDataUris。
function guard(htmlIn) {
  return w.eval([
    '(function () {',
    fnSrc,
    '  return findLeftoverDataUris(' + JSON.stringify(htmlIn) + ');',
    '})()'
  ].join('\n'));
}

// ── 1. 多背景双段都被替换（本 bug 的正主）──
const r1 = run('<section style="background-image:url(' + A + '),url(' + B + ')"></section>',
  [[A, RAW_A], [B, RAW_B]], []);
check('multi-background: both urls replaced',
  r1,
  '<section style="background-image:url(' + CDN_A + '),url(' + CDN_B + ')"></section>');

// ── 2. 带引号的多背景（引号形态原样保留）──
// 外层属性用单引号，内层用双引号 —— 这才是 HTML 里能出现的形态；
// &quot; 实体形态到不了这里（sanitizeSVG 会把 url("…") 的引号剥掉，
// 见 t_datauri.js 的同款说明）。
const r2 = run("<section style='background-image:url(\"" + A + "\"),url(\"" + B + "\")'></section>",
  [[A, RAW_A], [B, RAW_B]], []);
check('multi-background with double quotes: both replaced, quote form kept',
  r2,
  "<section style='background-image:url(\"" + CDN_A + "\"),url(\"" + CDN_B + "\")'></section>");

// ── 2b. 混合引号形态（裸 CSS 片段，查表路径只按字符串走）──
const r2b = run('background-image:url(\'' + A + '\'),url("' + B + '")',
  [[A, RAW_A], [B, RAW_B]], []);
check('multi-background with mixed single/double quotes: both replaced',
  r2b,
  'background-image:url(\'' + CDN_A + '\'),url("' + CDN_B + '")');

// ── 2c. 单引号形态 ──
const r2c = run("<section style=\"background-image:url('" + A + "'),url('" + B + "')\"></section>",
  [[A, RAW_A], [B, RAW_B]], []);
check('multi-background with single quotes: both replaced',
  r2c,
  "<section style=\"background-image:url('" + CDN_A + "'),url('" + CDN_B + "')\"></section>");

// ── 3. 逗号 / 空白 / 换行形态 ──
const r3 = run('<section style="background-image:url(' + A + ') , url( ' + B + ' )"></section>',
  [[A, RAW_A], [B, RAW_B]], []);
check('multi-background with spaces around comma: both replaced',
  r3,
  '<section style="background-image:url(' + CDN_A + ') , url( ' + CDN_B + ' )"></section>');

const r3b = run('<section style="background-image:url(\n  ' + A + '\n),\nurl(\n  ' + B + '\n)"></section>',
  [[A, RAW_A], [B, RAW_B]], []);
checkTrue('multi-background across newlines: both replaced',
  r3b.indexOf(CDN_A) >= 0 && r3b.indexOf(CDN_B) >= 0 && r3b.indexOf('base64,') < 0,
  r3b.slice(0, 200) + '…');

// ── 4. 查表未命中的 url 原样保留 ──
const UNTOUCHED = '<section style="background-image:url(#frag)"></section>'
  + '<img src="https://example.com/x.png" style="background:url(https://example.com/y.png)">';
const r4 = run(UNTOUCHED, [[A, RAW_A]], []);
check('unmatched url(#fragment) / external url untouched', r4, UNTOUCHED);

const EMPTY_URL = '<section style="background-image:url()"></section>';
const r4b = run(EMPTY_URL, [[A, RAW_A]], []);
check('empty url() untouched', r4b, EMPTY_URL);

// ── 5. 第二个 url 上传失败 → 涂成 url()，元素与第一段保留 ──
const r5 = run('<section style="background-image:url(' + A + '),url(' + B + ')"></section>',
  [[A, RAW_A]], [B]);
check('failed second url blanked, first segment kept',
  r5,
  '<section style="background-image:url(' + CDN_A + '),url()"></section>');
checkTrue('failed case keeps the element itself', r5.indexOf('<section') >= 0, r5.slice(0, 120) + '…');

// ── 6. & 实体转义 + $& 不被 String.replace 展开 ──
const r6 = run('<section style="background-image:url(' + A + '),url(' + B + ')"></section>',
  [[A, 'https://cdn/a.png?x=1&y=2'], [B, 'https://cdn/b$&c.png']], []);
checkTrue('cdn amp escaped in the SECOND segment of a multi-background',
  r6.indexOf('url(https://cdn/a.png?x=1&amp;y=2)') >= 0, r6.slice(0, 200) + '…');
checkTrue('cdn $& inserted verbatim (not expanded by String.replace)',
  r6.indexOf('url(https://cdn/b$&amp;c.png)') >= 0, r6.slice(0, 200) + '…');

// ── 7. 端到端：替换完成后守卫放行（本 bug 的回归点）──
const finalHtml = run('<section style="background-image:url(' + A + '),url(' + B + ')"></section>',
  [[A, RAW_A], [B, RAW_B]], []);
check('final html has no leftover data: uri', guard(finalHtml), null);

// 旧行为对照：只替换第一段时守卫会拦住（证明这条断言真的有区分力）。
const halfFixed = '<section style="background-image:url(' + CDN_A + '),url(' + B + ')"></section>';
checkTrue('guard still blocks when a data: uri survives',
  typeof guard(halfFixed) === 'string' && guard(halfFixed).indexOf('1 处') >= 0,
  String(guard(halfFixed)));

// ── 8. 守卫文案：带首个残留处的前文片段，但不含 data URI 本身 ──
// 只留 1 处 data: —— 真机报的就是「1 处」。
const g = guard('<section style="background-image:url(' + A + ')"></section>');
checkTrue('guard message is a string', typeof g === 'string', String(g));
checkTrue('guard message keeps the count prefix', g.indexOf('1 处') >= 0, String(g));
checkTrue('guard message keeps 已停止注入', g.indexOf('已停止注入') >= 0, String(g));
checkTrue('guard message carries the preceding context', g.indexOf('background-image') >= 0, String(g));
checkTrue('guard message carries the section context', g.indexOf('<section') >= 0, String(g));
checkTrue('guard message does not leak the data uri body', g.indexOf('base64,AAAA') < 0, String(g));
checkTrue('guard message does not leak any base64 marker', g.indexOf('base64,') < 0, String(g));

// 计数逻辑与原来一致：两处还是报 2 处（t_upload_stage.js 同款断言）。
const g2 = guard('<section style="background-image:url(' + A + ')"></section>'
  + '<section style="background-image:url(' + B + ')"></section>');
checkTrue('guard still counts multiple leftovers', g2.indexOf('2 处') >= 0, String(g2));

// 折叠空白：上下文里的换行被压成单空格，日志不会撑成多行。
const gMulti = guard('<section\n  style="background-image:url(' + A + ')"></section>');
checkTrue('guard context collapses whitespace',
  gMulti.indexOf('\n') < 0, JSON.stringify(gMulti));

// ── 9. clip-reveal 真实形态回归 ──
const clipReveal = '<section style="display:block;overflow:hidden;line-height:0;font-size:0;'
  + 'border-radius:8px;box-shadow:inset 0 0 0 2px rgba(0,0,0,.2);'
  + 'background-image:url(' + A + '),url(' + B + ')"></section>';
const r9 = run(clipReveal, [[A, RAW_A], [B, RAW_B]], []);
checkTrue('clip-reveal real form: both segments replaced',
  r9.indexOf('url(' + CDN_A + '),url(' + CDN_B + ')') >= 0
  && r9.indexOf('base64,') < 0, r9.slice(0, 240) + '…');
check('clip-reveal real form passes the guard', guard(r9), null);

// ── 10. replaceBgImageUrls 直接调用：replacer 返回 null 时原样返回匹配串 ──
const r10 = runBg('<section style="background-image:url(' + A + '),url(' + B + ')"></section>',
  'function (v) { return null; }');
check('replacer returning null keeps the html verbatim', r10,
  '<section style="background-image:url(' + A + '),url(' + B + ')"></section>');

// replacer 返回 ''（上传失败）→ 涂空
const r10b = runBg('<section style="background-image:url(' + A + ')"></section>',
  'function (v) { return ""; }');
check('replacer returning empty string blanks the url',
  r10b, '<section style="background-image:url()"></section>');

// ── 11. 三段背景（clip 之外更长的多背景链）──
const r11 = run('<section style="background-image:url(' + A + '),url(' + B + '),url(' + C + ')"></section>',
  [[A, RAW_A], [B, RAW_B], [C, RAW_C]], []);
check('three-segment multi-background: all replaced',
  r11,
  '<section style="background-image:url(' + CDN_A + '),url(' + CDN_B + '),url(' + CDN_C + ')"></section>');

summary();
