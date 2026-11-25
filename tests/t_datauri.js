// Regression: the "正在注入..." forever hang (2026-11-06).
//
// Root cause: replaceImageUrls used to embed each original image url into a
// RegExp (new RegExp(attr(escapeRe(orig)))). With the data-URI inlined import
// file, the biggest original (mpdesign-dark-shows.png, 723KB) base64s to
// ~964KB — attr() triples it, and V8 throws
// "SyntaxError: Invalid regular expression" on .replace(). The call site sat
// OUTSIDE the click handler's try/catch, so the async function rejected
// unhandled, hideProgress() never ran, and the progress panel stuck at
// "正在注入..." permanently.
//
// This test pins the fixed behaviour: megabyte data URIs in both <img src>
// and background-image:url() forms must be replaced (or dropped, when the
// upload failed) without throwing, and the replacement must be byte-exact.
//
// 注意插入的 CDN 地址永远带 &amp; 实体转义（旧代码的同款正确行为，
// t_dollar.js 也钉着这条）——期望值里必须写转义形态。
const fs = require('fs');
const { makeDom, load, check, checkTrue, summary } = require('./harness.js');

const SRC = '../plugin/content/content.js';
const w = makeDom();
load(w, SRC);

const src = fs.readFileSync(SRC, 'utf8');
const { extractFunctions } = require('./extract.js');

// unescapeHtml 是这次修复新加的顶层帮手，抽取清单里必须有它。
const fnSrc = extractFunctions(src, ['escapeHtml', 'unescapeHtml',
  { name: 'replaceBgImageUrls', indent: true },
  { name: 'replaceImageUrls', indent: true }]);

// 两个体量不同的 data URI：小的（img 卡，~50KB）和大的（通栏展示图，
// base64 后约 964KB —— 旧写法在这一条上抛 Invalid regular expression）。
const SMALL = 'data:image/png;base64,' + 'A'.repeat(60000);
const BIG = 'data:image/png;base64,' + 'B'.repeat(964000);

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

// 0. 证明用例确实踩在旧写法的雷区里：旧式 attr() 正则对大 data URI 会抛。
const DQ = String.fromCharCode(34), SQ = String.fromCharCode(39);
const oldAttr = (v) => 'src\\s*=\\s*(?:' + DQ + v + DQ + '|' + SQ + v + SQ + '|' + v + ')';
let oldThrew = false;
try {
  w.eval('(function(){ var re = new RegExp(' + JSON.stringify(oldAttr(BIG)) + ' + "(?=[\\\\s>])", "g");'
    + ' return "<img src=\\"x\\">".replace(re, "y"); })()');
} catch (e) { oldThrew = true; }
checkTrue('old-style regex with 964KB data URI throws (雷区确认)', oldThrew, '');

// 插入形态：& 实体转义后才是正确的插入形态（见 t_dollar.js）。
const CDN_S = 'https://mmbiz.qpic.cn/small/640?wx_fmt=png&wxfrom=5'.replace(/&/g, '&amp;');
const CDN_B = 'https://mmbiz.qpic.cn/big/640?wx_fmt=png&wxfrom=5'.replace(/&/g, '&amp;');
const RAW_S = 'https://mmbiz.qpic.cn/small/640?wx_fmt=png&wxfrom=5';
const RAW_B = 'https://mmbiz.qpic.cn/big/640?wx_fmt=png&wxfrom=5';

// 1. 上传成功：<img src="data:…">（大小两个都要）
const htmlImg = '<img src="' + SMALL + '" alt="a"><img src="' + BIG + '" alt="b">';
const r1 = run(htmlImg, [[SMALL, RAW_S], [BIG, RAW_B]], []);
check('img data URIs replaced (small + 964KB)',
  r1,
  '<img src="' + CDN_S + '" alt="a"><img src="' + CDN_B + '" alt="b">');

// 2. 上传成功：background-image:url(data:…)（无引号形态，skill 产物走这条；
//    sanitizeSVG 会把带引号的形态统一剥成无引号，所以无引号是实际形态）
const htmlBg = '<section style="background-image:url(' + BIG + ')"></section>'
  + '<section style="background-image:url(' + SMALL + ')"></section>';
const r2 = run(htmlBg, [[SMALL, RAW_S], [BIG, RAW_B]], []);
checkTrue('bg data URI replaced (unquoted, 964KB)',
  r2.indexOf('url(' + CDN_B + ')') >= 0 && r2.indexOf('url(' + CDN_S + ')') >= 0
  && r2.indexOf('base64,') < 0, r2.slice(0, 120) + '…');

// 3. 带普通双引号的 bg 形态也要认（防御性：sanitizeSVG 之前的手写内容。
//    &quot; 实体引号形态到不了这里——sanitizeSVG 会把 url("…") 统一剥成
//    无引号，见该函数里的 quote-stripping 正则）
const htmlBgQ = '<section style="background-image:url("' + SMALL + '")"></section>';
const r3 = run(htmlBgQ, [[SMALL, RAW_S]], []);
checkTrue('bg data URI replaced (double-quoted, 防御性)',
  r3.indexOf(CDN_S) >= 0 && r3.indexOf('base64,') < 0, r3.slice(0, 120) + '…');

// 4. 上传失败：<img> 整标签删掉；bg 涂成空 url（保留元素与占位底色）
const htmlFail = '<img src="' + BIG + '" alt="x"><section style="background-image:url(' + BIG + ')"></section>';
const r4 = run(htmlFail, [], [BIG]);
checkTrue('failed img tag removed', r4.indexOf('<img') < 0, r4.slice(0, 120) + '…');
checkTrue('failed bg url blanked, element kept',
  r4.indexOf('background-image:url()') >= 0 && r4.indexOf('<section') >= 0, r4.slice(0, 160) + '…');

// 5. CDN 地址里的 & 必须实体转义后插入（旧代码的同款教训不能丢）
const htmlAmp = '<img src="' + SMALL + '">';
const r5 = run(htmlAmp, [[SMALL, 'https://cdn/x.png?a=1&b=2']], []);
check('cdn amp escaped on insert',
  r5,
  '<img src="https://cdn/x.png?a=1&amp;b=2">');

// 6. CDN 地址里的 $& / $1 不被 String.replace 展开（t_dollar 的同款雷区）
const r6 = run(htmlAmp, [[SMALL, 'https://cdn/a$&b.png']], []);
check('cdn $& inserted verbatim', r6, '<img src="https://cdn/a$&amp;b.png">');

// 7. 不在两张表里的 src 原样保留（WeChat CDN 已上传过的图不该被碰）
const KEEP = 'https://mmbiz.qpic.cn/already/640';
const r7 = run('<img src="' + KEEP + '">', [[SMALL, RAW_S]], [BIG]);
check('unknown src untouched', r7, '<img src="' + KEEP + '">');

// 8. 单引号 img + 无引号 src 形态
const r8 = run("<img src='" + SMALL + "'>", [[SMALL, RAW_S]], []);
check('single-quoted img src replaced', r8, "<img src='" + CDN_S + "'>");

// 9. 3.6MB 全量文章（27 处引用）一遍过不能抛，且全部替换到位
const many = Array.from({ length: 27 }, (_, i) =>
  '<section style="background-image:url(' + BIG + ')"></section>').join('');
const r9 = run(many, [[BIG, RAW_B]], []);
checkTrue('27 occurrences of 964KB uri all replaced',
  r9.split('base64,').length - 1 === 0 && r9.split(CDN_B).length - 1 === 27, '');

// 10. 混合批次：成功 + 失败 + 无关图同时存在（真实文章的形态）
const mixed = '<img src="' + SMALL + '">'
  + '<img src="' + BIG + '">'
  + '<img src="https://mmbiz.qpic.cn/keep/640">'
  + '<section style="background-image:url(' + SMALL + ')"></section>'
  + '<section style="background-image:url(' + BIG + ')"></section>';
const r10 = run(mixed, [[SMALL, RAW_S]], [BIG]);
checkTrue('mixed batch: small replaced, big dropped, keep untouched',
  r10.indexOf('src="' + CDN_S + '"') >= 0
  && r10.indexOf('base64,') < 0
  && r10.indexOf('https://mmbiz.qpic.cn/keep/640') >= 0
  && r10.indexOf('url()') >= 0, r10.slice(0, 200) + '…');

summary();
