// 图片链路端到端验收：分类 → 上传映射 → 替换成 CDN 地址。
//
// 2026-10 真机发现的问题：插件的 classifyImages 与 replaceImageUrls 都**只认
// <img src>**，而外来 HTML 也可能把图放在 background-image:url(…) 里。
//
// 后果：整套「下载 → 上传 → 换 CDN 地址」的流程**从未真正执行过**，
// 外链图原样以第三方域名进微信。
//
// 2026-10 更新：skill 的图片已统一走 HTML <img>（包在 <span leaf=""> 里），
// 所以本 suite 现在盯两条链路：
//   ① <img src>          —— skill 产物与外来 HTML 的主路径
//   ② background-image  —— 外来 HTML 的次路径
//
// 单元测试与本地 E2E 都发现不了——它们用的要么是 <img>，要么不看 URL 替换。
// 这个 suite 专门盯这条链路。
'use strict';
const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURES = path.join(__dirname, '..', 'fixtures');

// 公开导出不带排版渲染层。正文夹具（含两个被测图片 URL）由 mpdesign 渲染层
// 一次性生成后冻结，见 tests/fixtures/article-body.html 的文件头。
function articleBody() {
  return fs.readFileSync(path.join(FIXTURES, 'article-body.html'), 'utf8');
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}

const CORE = '/tmp/mp-core-verify16.js';
execFileSync('node', [path.join(ROOT, 'tools', 'build-core-script.js'), CORE]);
const CORE_SRC = fs.readFileSync(CORE, 'utf8');

// ★ 抽取完整性 ★
//
// tools/build-core-script.js 以前自带一份不认正则字面量的扫描器，
// 抽 replaceImageUrls 时报 "unbalanced"（正则 /("[^"]*"|…)/i 里有三个
// 双引号，把引号状态卡死）。改成走 tests/extract.js 之后抽得出来了，
// 但**抽出来的函数可能缺依赖**（少抽一个 → 真机上 "xxx is not defined"，
// 这正是本文件开头那段历史：_extracted.js 悄悄丢了 escapeHtml）。
// 所以这里盯一眼：core 里该有的函数都在。
const CORE_FUNCS = ['convertStylesToInline', 'sanitizeSVG', 'classifyImages',
  'escapeHtml', 'unescapeHtml', 'warnSVGPitfalls', 'checkLocalCompliance',
  'findEditor', 'injectHTML', 'findTitleEl', 'findTitleEditor', 'setTitle',
  'replaceBgImageUrls', 'replaceImageUrls'];

const REMOTE = 'https://picsum.photos/seed/verify16/750/500';
const MM = 'https://mmbiz.qpic.cn/skipme/640';
const CDN = 'https://mmbiz.qpic.cn/mmbiz_png/cdn/UP1/640?wx_fmt=png&from=appmsg';

(async () => {
  console.log('--- 图片链路：分类与 CDN 替换 ---');

  check('core 脚本抽全了所有被测函数',
    CORE_FUNCS.every(n => CORE_SRC.indexOf('function ' + n + '(') >= 0),
    CORE_FUNCS.filter(n => CORE_SRC.indexOf('function ' + n + '(') < 0).join(','));
  check('core 脚本可独立解析',
    (() => { try { new Function(CORE_SRC); return true; } catch (e) { return e.message; } })() === true,
    (() => { try { new Function(CORE_SRC); return ''; } catch (e) { return e.message; } })());

  const rendered = { payload: { html: articleBody() } };

  // 产物里的图必须是 HTML <img>，且包在 <span leaf=""> 里
  // （微信正文是 ProseMirror，只承认 leaf span 承载行内内容）。
  check('产物用 <img> 承载图片', /<img\b/i.test(rendered.payload.html), false);
  check('产物的 <img> 包在 <span leaf=""> 里',
    /<span leaf="">\s*<img\b/i.test(rendered.payload.html), false);

  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setContent('<!DOCTYPE html><html><body>' +
    '<div class=rich_media_content><div class=ProseMirror contenteditable=true></div></div>' +
    '</body></html>');
  // replaceImageUrls 依赖插件的 uploadedUrlMap —— 这里给一个假的映射。
  await page.addScriptTag({ content: CORE_SRC + '\n' +
    'var uploadedUrlMap = new Map();' +
    'uploadedUrlMap.set("' + REMOTE + '", "' + CDN + '");' +
    'var uploadedFailed = new Set();\n' });

  // 外来 HTML 的 background-image 次路径：插件也必须认到。
  const foreignHtml = '<section><span leaf=""><img src="' + REMOTE + '"/></span>' +
    '<section style="background-image:url(' + REMOTE + ')"></section></section>' +
    '<mp-style-type data-value="10000"></mp-style-type>';

  const r = await page.evaluate((payloadHtml, extraHtml) => {
    var out = window.__mpTest.process(payloadHtml);
    var cls = window.__mpTest.classifyImages(out.sanitized);
    // 主路径：走真实的 replaceImageUrls（它同时处理 <img src> 与 background-image）
    var rep = window.__mpTest.replaceImageUrls(out.sanitized);

    // 次路径：只喂 background-image 那段外来 HTML
    var out2 = window.__mpTest.process(extraHtml);
    var cls2 = window.__mpTest.classifyImages(out2.sanitized);
    var rep2 = window.__mpTest.replaceBgImageUrls(out2.sanitized,
      function (val) {
        return val === 'https://picsum.photos/seed/verify16/750/500'
          ? 'https://mmbiz.qpic.cn/mmbiz_png/cdn/UP1/640?wx_fmt=png&from=appmsg'
          : null;
      });
    var bgs2 = rep2.match(/background-image:url\([^)]*\)/g) || [];

    return {
      remote: cls.remote.map(function (x) { return x.originalSrc; }),
      skip: cls.skip.map(function (x) { return x.originalSrc; }),
      local: cls.local.length,
      picsumGone: rep.indexOf('picsum.photos') < 0,
      cdnPresent: rep.indexOf('mmbiz.qpic.cn/mmbiz_png/cdn/UP1/640') >= 0,
      imgCdn: rep.indexOf('<img') >= 0 &&
        rep.indexOf('src="https://mmbiz.qpic.cn/mmbiz_png/cdn/UP1/640') >= 0,
      // 真实 CDN 地址带查询参数（?wx_fmt=png&from=appmsg），& 必须是实体形态
      ampEscaped: rep.indexOf('wx_fmt=png&amp;from=appmsg') >= 0,
      cdnSnippet: (rep.match(/<img[^>]*>/) || [''])[0],
      // 次路径
      extraRemote: cls2.remote.map(function (x) { return x.originalSrc; }),
      extraBgCount: bgs2.length,
      extraBgReplaced: (rep2.match(/background-image:url\([^)]*\)/g) || [])
        .every(function (u) { return u.indexOf('picsum.photos') < 0; }),
      extraCdnPresent: rep2.indexOf('mmbiz.qpic.cn/mmbiz_png/cdn/UP1/640') >= 0,
      extraAmpEscaped: rep2.indexOf('wx_fmt=png&amp;from=appmsg') >= 0,
      extraSnippet: (rep2.match(/background-image:url\([^)]*\)/) || [''])[0]
    };
  }, rendered.payload.html, foreignHtml);

  console.log('  ' + JSON.stringify(r));
  // ── 主路径：<img src> ──
  check('外链图进 remote（会被下载上传）',
    r.remote.length === 1 && r.remote[0] === REMOTE, JSON.stringify(r.remote));
  check('mmbiz 图进 skip（跳过上传）',
    r.skip.length === 1 && r.skip[0] === MM, JSON.stringify(r.skip));
  check('外链图地址被换成微信 CDN 地址',
    r.picsumGone && r.cdnPresent && r.imgCdn,
    JSON.stringify([r.picsumGone, r.cdnPresent, r.imgCdn]));
  // ── CDN 地址里的 & 必须是 HTML 实体（2026-10 真机：图整块不显示）──
  //
  // 微信 CDN 地址形如 …/640?wx_fmt=png&from=appmsg。裸的 & 放在属性里
  // 会被 HTML 解析器当成实体起始符，微信的解析器可能据此提前截断属性 →
  // 图不显示。sanitizeSVG 那一步会把 & 转成 &，但 URL 替换发生在它之后 ——
  // 直接塞原串会把转义抹掉，所以替换时必须补上转义。
  check('CDN 地址里的 & 已转义成 &', r.ampEscaped === true, r.cdnSnippet);
  // ── 次路径：background-image ──
  check('background-image 里的外链图也进 remote',
    r.extraRemote.length >= 1, JSON.stringify(r.extraRemote));
  check('background-image 的地址被换成 CDN 地址',
    r.extraBgReplaced && r.extraCdnPresent,
    JSON.stringify([r.extraBgReplaced, r.extraCdnPresent]));
  check('background-image 的 CDN 地址 & 已转义',
    r.extraAmpEscaped === true, r.extraSnippet);

  await browser.close();
  console.log('');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error('FATAL', e.message); process.exit(2); });
