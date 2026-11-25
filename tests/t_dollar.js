// Verifies replaceImageUrls is safe when a CDN URL contains regex
// replacement metacharacters ($&, $$, $1...).
const fs = require('fs');
const { makeDom, load, checkTrue, summary } = require('./harness.js');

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
const fnSrc = extractFunctions(src, ['escapeHtml', 'escapeRe',
  { name: 'replaceBgImageUrls', indent: true },
  { name: 'replaceImageUrls', indent: true }]);

const HOSTILE = 'https://cdn.com/a$&b.png';
const HTML_IN = '<img src="http://a.com/x.png">';

// Build the eval string with JSON.stringify so no nested quoting is needed.
const script = [
  '(function () {',
  '  var uploadedUrlMap = new Map();',
  '  var uploadedFailed = new Set();',
  '  uploadedUrlMap.set(' + JSON.stringify('http://a.com/x.png') + ', ' + JSON.stringify(HOSTILE) + ');',
  fnSrc,
  '  return replaceImageUrls(' + JSON.stringify(HTML_IN) + ');',
  '})()'
].join('\n');

const out = w.eval(script);

console.log('input : ' + HTML_IN);
console.log('output: ' + out);
// The cdn url is written into an html attribute, so a raw & must be
// entity-escaped to &amp; -- that is exactly what round-trips back to
// the original url once the browser parses the attribute.
checkTrue(
  'CDN url containing $& is inserted verbatim',
  out === "<img src=\"" + HOSTILE.replace(/&/g, '&amp;') + '\">'
);

summary();
