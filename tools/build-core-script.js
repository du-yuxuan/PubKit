// 把插件的核心处理逻辑（CSS 内联 + SVG 净化 + 合规检查）打成一段可在页面里跑的脚本。
//
// 复用真实的 plugin/content/content.js 源码，不重写实现——测的就是线上那套代码。
//
// 函数来源只有一条：tests/extract.js 的抽取器（认正则字面量、字符串、注释；
// {indent:true} 还能抽 IIFE 内部的函数）。本文件曾经自带一份 grab()
// 扫描器（只认字符串/注释，**不认正则字面量**），2026-11-13 已删——
// 它的配平逻辑被 replaceImageUrls 里的 /\ssrc\s*=\s*("[^"]*"|…)/i
// 打崩（三个双引号把引号状态卡死），报 "unbalanced: replaceImageUrls"。
//
// 为什么不读磁盘上那份 tests/_extracted.js：它是**生成物**，不能手工维护——
// 它曾经被用旧的抽取命令覆盖过，悄悄丢了 escapeHtml，真实后台验收脚本
// 一跑就抛 "escapeHtml is not defined"。所以这里**每次都自己重新抽取**。
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CONTENT = path.join(ROOT, 'plugin/content/content.js');
const OUT = process.argv[2] || '/tmp/inject-core.js';

const src = fs.readFileSync(CONTENT, 'utf8');

// 走 tests/extract.js 的抽取器（顶格声明）。
const TOP_LEVEL_FUNCS = [
  'convertStylesToInline', 'parseCSSRules', '_parseRuleList', '_skipBlock',
  '_splitNestedBody', '_findBlockOpen', '_atSelectorStart', '_skipCssNoise',
  '_parseDeclarations', '_splitDeclarations', '_serializeStyles',
  '_parseDeclarationsWithFlags', '_splitTopLevel', '_expandShorthand',
  '_selectorSpecificity', 'sanitizeSVG', 'scrubBannedAttrs', 'classifyImages',
  'escapeHtml', 'escapeRe',
];

const { extractFrom } = require(path.join(ROOT, 'tests', 'extract.js'));
const core0 = TOP_LEVEL_FUNCS.map(function (n) { return extractFrom(src, n); }).join('\n\n');

// 抽 UI 层的函数（IIFE 内部，带缩进）—— 走 tests/extract.js 的抽取器。
//
// ★ 为什么不再自带一份扫描器 ★（2026-11-13 修）
//
// 原来的 grab() 是一份「字符串/注释/花括号」配平器，**不认正则字面量**。
// plugin/content/content.js 的 replaceImageUrls 里有这个正则：
//
//   /\ssrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i
//
// 它一共有**三个**双引号（分组开头的 `"`、`[^"]` 字符类里的那个、
// 字符类后面的那个）。配平器把第一个当字符串开头、第二个当结尾、
// 第三个又当开头 → 引号状态再也关不上 → 后面所有花括号都被当成
// 字符串内容 → 扫到文件尾也配不平 → 报 "unbalanced: replaceImageUrls"。
//
// tests/extract.js 的抽取器本来就认正则字面量（转义、字符类都处理），
// 而且带 {indent:true}（允许带缩进的声明）——当初写这份 grab() 的唯一
// 理由（「extract.js 只认顶格，抽不了 IIFE 内部的函数」）早就不成立了。
// 两份扫描器并存本身就是漂移源：一份认正则一份不认，于是同一批函数
// 走两条路、两种结果。现在统一走 extract.js。
function grab(name) {
  const code = extractFrom(src, name, { indent: true });
  // 自检：抽出来的必须是能独立解析的代码。抽歪了（正则里的引号、
  // 字符串里的花括号…）在这里就炸，而不是等真机脚本跑到一半才报
  // "xxx is not defined"——那才是最难查的那种错。
  try {
    new Function(code); // eslint-disable-line no-new-func
  } catch (e) {
    throw new Error('grab(' + name + ') 抽出来的不是合法 JS：' + e.message);
  }
  // extract.js 不认模板串（反引号）。真出现模板串时配平**可能**悄悄切错，
  // 至少喊一声，别让它变成浏览器里更难查的错。
  if (code.indexOf('`') >= 0) {
    console.warn('警告：' + name + ' 里有模板串（`），extract.js 的抽取器不认模板串，请人工确认抽取结果');
  }
  return code;
}

let core = core0;

// UI 层（IIFE 内部）的函数 —— 连同**它们的依赖**一起抽。
//
// 依赖是闭包出来的：injectHTML 那一串要调 probeEditorIsReady / safeJson /
// writeViaOp…，replaceImageUrls 的 lookup 要调 unescapeHtml。
// 少抽一个，脚本在真机上就是 "xxx is not defined"——本文件开头那段历史
// （_extracted.js 悄悄丢了 escapeHtml）就是这么出的。
//
// ⚠ 别在这里加同名函数：core 里同一个名字出现两次 = 脚本执行时语法冲突。
const UI_FUNCS = [
  'warnSVGPitfalls', 'checkLocalCompliance',
  // findEditor / injectHTML 是 web-findEditor 与注入逻辑，真实后台验收必须跑同一份代码：
  // 「写进哪个 ProseMirror」「要不要建选区」正是真实环境才暴露的两个坑。
  'findEditor', 'injectHTML',
  // 标题写入也是真实环境才暴露的问题：textarea#title 是隐藏的，
  // 用户看的是 .title-editor__input 里的另一个 ProseMirror。
  'findTitleEl', 'findTitleEditor', 'setTitle',
  // 图片分类与 URL 替换：2026-10 真机发现它们**只认 <img>**，
  // 而 skill 生成的图片全走 background-image:url(…) —— 于是外链图
  // 从不被上传、也不被换成 CDN 地址。这两个函数必须能被单独验证。
  // classifyImages 已在 core0 里（由 tests/extract.js 从 content.js 抽取），
  // 不要再抽一次——否则 core 里会有两个同名函数，脚本执行时语法冲突。
  'replaceBgImageUrls', 'replaceImageUrls',
  // ↓ 上面这些函数的依赖（少一个就是 "xxx is not defined"）
  'unescapeHtml',
  'safeJson', 'traceJsApi', 'callEditorJsApiViaMain', 'stageOpHtml', 'clearOpStage',
  'callEditorOpViaMain', 'probeEditorIsReady', 'readEditorContent', 'tryInjectViaJsApi',
  'delay', 'hasSvgInteraction', 'readBodySnapshot', 'readLocalSnapshot', 'judgeWrite',
  'describeOpResult', 'writeViaOp', 'collectApiNames', 'countMatches',
  'verifyInjected', 'collectPageApiDump', 'jsApiTraceText',
  // 2026-11-25：verify16 构建期缺依赖——「超时后迟到落地 + 指纹查重」这批新函数。
  // 它们在 content.js 里都是 IIFE 内部的缩进 function 声明（不是顶格、不是箭头），
  // 所以只能走 grab()（extractFrom 的 {indent:true}），不能进 TOP_LEVEL_FUNCS。
  'editorLenNow', 'lateWaitMs', 'waitForLateLanding', 'jsApiTimeoutFor',
  'textOfHtml', 'articleFingerprint', 'fingerprintCopyCount',
  // ↑ 这 7 个的直接依赖（指纹 / 文本归一化），少一个同样构建期炸。
  'editorTextNow', 'normalizeBodyText', 'countOccurrences',
];

for (const name of UI_FUNCS) core += '\n\n' + grab(name);
core += `
window.__mpTest = {
  process: function (html) {
    const inlined = convertStylesToInline(html);
    const sanitized = sanitizeSVG(inlined);
    return {
      inlined: inlined,
      sanitized: sanitized,
      warnings: warnSVGPitfalls(sanitized),
      compliance: checkLocalCompliance(html)
    };
  },
  // 走插件真实的注入路径（含 findEditor 选择 + 选区建立 + 兜底）
  inject: function (html) { return injectHTML(html); },
  findEditor: function () { return findEditor(); },
  setTitle: function (t) { return setTitle(t); },
  classifyImages: function (html) { return classifyImages(html); },
  replaceImageUrls: function (html) { return replaceImageUrls(html); },
  replaceBgImageUrls: function (html, replacer) { return replaceBgImageUrls(html, replacer); }
};
'ready'`;

// 出厂前的最后一道闸：整段脚本必须能独立解析，且**不能漏依赖**。
//
// ① 解析：抽歪了（正则在正则外、字符串里有花括号…）在这里就炸，
//    而不是等真机脚本跑到一半才报 "xxx is not defined"——那才是最难查的错。
// ② 漏依赖：core 里调用了、core 里没定义的名字，如果 content.js 里有同名
//    函数 → 说明这一批**少抽了一个依赖**。同样在构建期炸。
//    （本文件开头那段历史：_extracted.js 悄悄丢了 escapeHtml，
//      真机脚本一跑就抛 "escapeHtml is not defined"。）
try {
  new Function(core); // eslint-disable-line no-new-func
} catch (e) {
  throw new Error('生成的 core 脚本不是合法 JS：' + e.message);
}
assertNoMissingDeps(core);

// 漏依赖自检：core 里调用了、但 core 里没定义的名字 —— 如果 content.js 里有
// 同名函数，就是**少抽了一个依赖**，构建期直接炸。
//
// 判据故意保守：只有在「content.js 确实定义了同名函数」时才报，
// 免得把浏览器全局（document.querySelectorAll 之类）误判成缺依赖。
function assertNoMissingDeps(code) {
  const BROWSER_GLOBALS = new Set([
    'window', 'document', 'console', 'navigator', 'location', 'history',
    'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'RegExp',
    'Date', 'Error', 'TypeError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise',
    'parseInt', 'parseFloat', 'isNaN', 'encodeURIComponent', 'decodeURIComponent',
    'DOMParser', 'Node', 'Element', 'HTMLElement', 'NodeFilter', 'DOMRect',
    'getComputedStyle', 'requestAnimationFrame', 'setTimeout', 'clearTimeout',
    'setInterval', 'clearInterval', 'CustomEvent', 'Event', 'MouseEvent',
    'KeyboardEvent', 'InputEvent', 'MutationObserver', 'ResizeObserver', 'Image',
    'File', 'FileReader', 'Blob', 'URL', 'CSS',
  ]);

  // core 里定义过的名字：函数声明 / const|let|var / 对象字面量的方法
  const defined = new Set();
  for (const m of code.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)) defined.add(m[1]);
  for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) defined.add(m[1]);
  for (const m of code.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*function/g)) defined.add(m[1]);
  // 函数形参（局部变量名，别当成缺依赖）
  for (const m of code.matchAll(/function\s*[A-Za-z_$][\w$]*\s*\(([^)]*)\)/g)) {
    for (const p of m[1].split(',')) {
      const n = p.trim().split(/\s|=/)[0];
      if (/^[A-Za-z_$][\w$]*$/.test(n)) defined.add(n);
    }
  }

  const missing = [];
  for (const m of code.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[2];
    if (defined.has(name) || BROWSER_GLOBALS.has(name)) continue;
    // content.js 里真有同名函数 → 这就是漏抽的依赖
    if (new RegExp('(^|[^\\w$])function\\s+' + name.replace(/\$/g, '\\$') + '\\s*\\(').test(src)) {
      missing.push(name);
    }
  }
  if (missing.length) {
    throw new Error('core 脚本缺依赖（content.js 里有同名函数但没抽进来）：' +
      [...new Set(missing)].join(', '));
  }
}

fs.writeFileSync(OUT, core);
console.log('生成 ' + OUT + '（' + core.length + ' 字节）');
