// Regression: image URLs containing '&' (extremely common in real content,
// e.g. "?wx_fmt=png&wxfrom=5") are HTML-escaped to "&amp;" in the serialized
// html, while DOMParser getAttribute('src') returns the raw "&". replaceImageUrls
// must therefore match the escaped form too.
const fs = require('fs');
const { makeDom, load, checkTrue, check, summary } = require('./harness.js');

const SRC = '../plugin/content/content.js';
const w = makeDom();
load(w, SRC);

const src = fs.readFileSync(SRC, 'utf8');
// 抽取方式：tests/extract.js 的抽取器（能正确处理正则字面量），
// 而不是按源码位置切片 —— escapeHtml / escapeRe 提到顶层后，
// 位置切片会切错范围。
const { extractFunctions } = require('./extract.js');

const start = src.indexOf('function replaceImageUrls');
const end = src.indexOf('function renderImageList');
const fnSrc = extractFunctions(src, ['escapeHtml', 'unescapeHtml', 'escapeRe',
  { name: 'replaceBgImageUrls', indent: true },
  { name: 'replaceImageUrls', indent: true }]);

const cs = src.indexOf('function classifyImages');
const ce = src.indexOf('Upload Cache');
const clsSrc = src.slice(cs, ce);

function run(htmlIn, cdn) {
  const script = [
    '(function () {',
    '  var uploadedUrlMap = new Map();',
    '  var uploadedFailed = new Set();',
    clsSrc,
    fnSrc,
    '  var classified = classifyImages(' + JSON.stringify(htmlIn) + ');',
    '  for (var i = 0; i < classified.remote.length; i++) {',
    '    uploadedUrlMap.set(classified.remote[i].originalSrc, ' + JSON.stringify(cdn) + ');',
    '  }',
    '  for (var j = 0; j < classified.dataUrl.length; j++) {',
    '    uploadedUrlMap.set(classified.dataUrl[j].originalSrc, ' + JSON.stringify(cdn) + ');',
    '  }',
    '  return { out: replaceImageUrls(' + JSON.stringify(htmlIn) + '), classified: classified };',
    '})()'
  ].join('\n');
  return w.eval(script);
}

// 1. plain url still works (no regression)
const r1 = run('<img src="http://a.com/x.png">', 'https://cdn.com/a.png');
check('plain url replaced', r1.out, '<img src="https://cdn.com/a.png">');

// 2. url containing & is escaped in the html source
const AMP = 'https://img.example.com/a.png?wx_fmt=png&wxfrom=5&wx_lazy=1';
const r2 = run('<img src="' + AMP + '">', 'https://cdn.com/z.png');
console.log('  classified: ' + r2.classified.remote[0].originalSrc);
console.log('  output    : ' + r2.out);
checkTrue('amp url replaced in html', r2.out.indexOf('https://cdn.com/z.png') >= 0, r2.out);
checkTrue('amp original fully gone', r2.out.indexOf('a.png?wx_fmt') < 0, r2.out);

// 3. already-escaped amp in the source
const r3 = run('<img src="http://a.com/q.png?a=1&amp;b=2">', 'https://cdn.com/q.png');
console.log('  output    : ' + r3.out);
checkTrue('pre-escaped amp replaced', r3.out.indexOf('https://cdn.com/q.png') >= 0, r3.out);

// 4. single-quoted attribute
const r4 = run("<img src='http://b.com/y.png?a=1&amp;b=2'>", 'https://cdn.com/y.png');
console.log('  output    : ' + r4.out);
checkTrue('single-quoted amp replaced', r4.out.indexOf('https://cdn.com/y.png') >= 0, r4.out);

summary();

