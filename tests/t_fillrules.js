// 规则引擎（plugin/background/fill-rules.js）的回归。
//
// 为什么有这些测试：填充规则（标题/封面/标签/图片/xhs 纯文本的推导与回退）
// 全部写死在插件里、本地确定性计算——Agent 只产 JSON，不做任何填充决策
// （设计文档 §6）。规则一旦回归（回退顺序错了、截断长度变了、相对路径图片
// 被静默丢掉），用户侧表现为「填进去的标题/封面莫名其妙」，且很难追到是
// 哪条规则错的，所以每条回退链都要有断言锁死。
//
// 抽取方式：fill-rules.js 由 service worker 用 importScripts 加载，没有
// module.exports，node 里没法直接 require。这里复用 t_sw_import.js 的括号
// 配对抽取器把顶层函数抽出来 eval——规则引擎全是纯函数、不碰 DOM，
// 不需要 jsdom。抽取本身就是契约的一部分：函数必须顶层具名，否则 SW
// importScripts 后也调不到。
const fs = require('fs');
const H = require('./harness.js');

const SRC = fs.readFileSync(__dirname + '/../plugin/background/fill-rules.js', 'utf8');

// 抽出函数源码，供 eval。
// 截取用括号配对，不能用「找下一个注释」这种标记法——那会切在收尾 '}' 之前，
// 得到半截函数。字符串与注释都要跳过：函数体里文案带的 '{' 会把深度带偏，
// 正则字面量里的引号会把字符串状态带偏（所以实现里也刻意不在正则内写字面量引号）。
function extractFn(name) {
  let s = SRC.indexOf('function ' + name + '(');
  if (s < 0) throw new Error('not found: ' + name);
  const open = SRC.indexOf('{', s);
  if (open < 0) throw new Error('no brace: ' + name);
  let depth = 0, quote = '', i = open;
  for (; i < SRC.length; i++) {
    const ch = SRC[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === SQ) { quote = ch; continue; }
    if (ch === '/' && SRC[i + 1] === '/') { while (i < SRC.length && SRC[i] !== '\n') i++; continue; }
    if (ch === '/' && SRC[i + 1] === '*') { const e2 = SRC.indexOf('*/', i + 2); i = e2 === -1 ? SRC.length : e2 + 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) break; }
  }
  if (depth !== 0) throw new Error('unbalanced: ' + name);
  return SRC.slice(s, i + 1);
}
const SQ = String.fromCharCode(39);

// 自动收集所有顶层函数名：漏抽一个辅助函数不会在抽取阶段报错，而是在调用时
// 抛 ReferenceError，输出一段堆栈而不是可读的失败清单。
const FN_NAMES = [];
{
  const re = /^function (\w+)\(/gm;
  let m;
  while ((m = re.exec(SRC)) !== null) FN_NAMES.push(m[1]);
}

// 接口面（设计文档 §6 / 计划 Interfaces）：少任何一个都说明规则引擎被改坏了。
const WANT = ['resolveFillPlan', 'truncateTitle', 'extractTags',
  'firstTitleFromHtml', 'collectImgSrcs', 'htmlToPlainText'];
for (const n of WANT) H.check('exports: ' + n, FN_NAMES.indexOf(n) >= 0, true);

const FN_SRC = FN_NAMES.map(extractFn).join('\n\n');
const R = new Function(FN_SRC + '\nreturn {' + FN_NAMES.join(',') + '};')();
const resolveFillPlan = R.resolveFillPlan;
const truncateTitle = R.truncateTitle;
const extractTags = R.extractTags;
const firstTitleFromHtml = R.firstTitleFromHtml;
const collectImgSrcs = R.collectImgSrcs;
const htmlToPlainText = R.htmlToPlainText;
const startsWithLine = R.startsWithLine;

(async () => {
  // ── 1. 标题：显式 → h1/h2 → 正文首句，再按平台截断 ──
  H.check('explicit title wins', resolveFillPlan({version:2, platform:'wechat', title:'显式', html:'<h1>推导</h1>'}).title, '显式');
  H.check('title from h1', resolveFillPlan({version:2, platform:'wechat', title:'', html:'<h1>大标题</h1><p>正文'}).title, '大标题');
  H.check('title from first sentence', resolveFillPlan({version:2, platform:'wechat', html:'<p>第一句在这里。第二句'}).title, '第一句在这里。');
  H.check('xhs title truncated to 20', truncateTitle('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九', 'xhs').length, 20);
  H.check('wechat title truncated to 64', truncateTitle('x'.repeat(100), 'wechat').length, 64);
  // h2 也算标题，且取文档里最先出现的那个（不是 h1 优先）
  H.check('title from h2 when no h1', resolveFillPlan({version:2, platform:'wechat', html:'<h2>二级标题</h2>'}).title, '二级标题');
  H.check('firstTitleFromHtml takes document order', firstTitleFromHtml('<h2>先出现</h2><h1>后出现</h1>'), '先出现');
  H.check('firstTitleFromHtml none', firstTitleFromHtml('<p>没有标题</p>'), '');
  // 短标题不截断；什么都推导不出来时是空串而不是 undefined
  H.check('short title untouched', truncateTitle('短', 'xhs'), '短');
  H.check('no title anywhere', resolveFillPlan({version:2, platform:'wechat', html:''}).title, '');

  // ── 2. 封面：payload.cover → HTML 首图 → images[0] → null + note ──
  H.check('cover from payload', resolveFillPlan({version:2, platform:'wechat', html:'', cover:{path:'/a.png'}, images:[]}).cover, {path:'/a.png'});
  H.check('cover from first img', resolveFillPlan({version:2, platform:'wechat', html:'<img src="/b.png">'}).cover, {path:'/b.png'});
  H.check('cover null noted', resolveFillPlan({version:2, platform:'wechat', html:'<p>x</p>'}).notes.join(), '封面缺失');
  // 远程图封装成 {url}，本地路径封装成 {path}——下游归一靠这个分类分流
  H.check('remote img wrapped as url', resolveFillPlan({version:2, platform:'wechat', html:'<img src="https://x/c.png">'}).cover, {url:'https://x/c.png'});
  // HTML 没有图时才落到 images[0]
  H.check('cover falls back to images[0]', resolveFillPlan({version:2, platform:'wechat', html:'', images:[{path:'/d.png'}]}).cover, {path:'/d.png'});
  H.check('cover is null not undefined', resolveFillPlan({version:2, platform:'wechat', html:'<p>x</p>'}).cover, null);

  // ── 3. 标签：payload.tags → 正文 #token 按出现序去重 ──
  H.check('tags from payload', resolveFillPlan({version:2, platform:'xhs', html:'', tags:['甲']}).tags, ['甲']);
  H.check('tags extracted deduped', extractTags('正文 #甲 中间 #乙 又来 #甲'), ['甲','乙']);
  // 从 HTML 正文里提（先剥成纯文本，不把标签属性里的 # 当话题）
  H.check('tags from html text', resolveFillPlan({version:2, platform:'xhs', html:'<p>今天 #甲 天气 #乙 不错 #甲</p>'}).tags, ['甲','乙']);
  H.check('no tags empty array', resolveFillPlan({version:2, platform:'xhs', html:'<p>没有话题</p>'}).tags, []);

  // ── 4. 图片清单：payload.images → HTML 全部 img src ──
  H.check('images from html', collectImgSrcs('<img src="/a.png"><img src="https://x/b.png">'), ['/a.png','https://x/b.png']);
  H.check('images from payload', resolveFillPlan({version:2, platform:'wechat', html:'<img src="/ignored.png">', images:[{path:'/p.png'}]}).images, [{path:'/p.png'}]);
  // HTML 推导出的图片清单也封装成 {path}/{url}——Task 5 的图片归一按这个形状消费
  H.check('images from html wrapped', resolveFillPlan({version:2, platform:'wechat', html:'<img src="/a.png"><img src="https://x/b.png">'}).images, [{path:'/a.png'},{url:'https://x/b.png'}]);
  // 引号写法 / 大小写 / 属性顺序都不影响抽取
  H.check('single-quoted and uppercase src', collectImgSrcs("<IMG SRC='/a.png'><img alt=\"x\" src=\"/b.png\">"), ['/a.png','/b.png']);
  H.check('unquoted src', collectImgSrcs('<img src=/a.png>'), ['/a.png']);
  H.check('data-src not taken as src', collectImgSrcs('<img data-src="/decoy.png">'), []);
  // 自闭合写法（XHTML 风格，拖拽裸 HTML 会真实带入）：斜杠在引号外，不能进 src
  H.check('self-closing double-quoted src', collectImgSrcs('<img src="/a.png"/>'), ['/a.png']);
  H.check('self-closing single-quoted src', collectImgSrcs("<img src='/a.png'/>"), ['/a.png']);
  H.check('self-closing unquoted src', collectImgSrcs('<img src=/a.png/>'), ['/a.png']);
  // 引号内的尾斜杠是 URL 本身的一部分，不能误剥
  H.check('quoted trailing slash kept', collectImgSrcs('<img src="https://x/a/">'), ['https://x/a/']);
  // 端到端：封面与 notes 都不被污染
  H.check('self-closing cover clean', resolveFillPlan({version:2, platform:'wechat', html:'<img src="./a.png"/>'}).cover, {path:'./a.png'});
  H.check('self-closing relative note clean', resolveFillPlan({version:2, platform:'wechat', html:'<img src="./a.png"/>'}).notes, ['相对路径图片无法定位: ./a.png']);

  // ── 5. xhs 纯文本：剥标签、保留换行、约 1000 字上限；wechat 不产 ──
  H.check('xhs text stripped', htmlToPlainText('<p>第一行</p><p>第二行</p>'), '第一行\n第二行');
  H.check('wechat no text', resolveFillPlan({version:2, platform:'wechat', html:'<p>x</p>'}).text, null);
  H.check('xhs text is plain', resolveFillPlan({version:2, platform:'xhs', html:'<h2>标题</h2><p>甲 &amp; 乙</p>'}).text, '标题\n甲 & 乙');
  H.check('script and style content dropped', htmlToPlainText('<style>.a{color:red}</style><script>var x=1;</script><p>正文</p>'), '正文');
  // ── 5-b. <head>/<title>/doctype/注释 连内容一起删（2026-11-17 真机实测）──
  //
  // 旧实现只删 <script>/<style>，剩下的标签由「整体剥掉」那条正则处理——标签没了，
  // **标签间的内容留下**。于是 <head><title> 的文字以正文第一行的身份漏进纯文本。
  // 真机后果：测试稿 <head><title> 与正文 <h1> 同文，标题在 X 发布框里出现 3 次
  // （1 次 composeText 前插 + h1 + head/title）。
  H.check('head/title content dropped', htmlToPlainText('<html><head><title>文档标题</title></head><body><p>正文</p></body></html>'), '正文');
  H.check('doctype dropped', htmlToPlainText('<!DOCTYPE html><p>正文</p>'), '正文');
  H.check('html comment dropped', htmlToPlainText('<!-- 这是注释 --><p>正文</p>'), '正文');
  // 没有 <head> 包裹的裸 <title>（片段形态）同样要删
  H.check('bare title dropped', htmlToPlainText('<title>文档标题</title><p>正文</p>'), '正文');
  // <title> 里嵌标签也要连内容删掉，不能只删标签留下文字
  H.check('title with inline tags dropped', htmlToPlainText('<head><title>甲<b>乙</b></title></head><p>正文</p>'), '正文');
  // head 里的 meta/style/script 一起没了，正文一个字不受影响
  H.check('head with meta+style dropped', htmlToPlainText('<head><meta charset="utf-8"><style>.a{color:red}</style></head><h1>标题</h1><p>第一段</p>'), '标题\n第一段');
  H.check('br becomes newline', htmlToPlainText('<p>上<br>下</p>'), '上\n下');
  H.check('entities decoded', htmlToPlainText('<p>a&lt;b&gt;c&nbsp;d</p>'), 'a<b>c d');
  H.check('xhs text capped at 1000', resolveFillPlan({version:2, platform:'xhs', html:'<p>' + 'x'.repeat(1500) + '</p>'}).text.length, 1000);

  // ── 6. notes：相对路径图片不静默丢弃 ──
  H.checkContains('relative img noted', resolveFillPlan({version:2, platform:'wechat', html:'<img src="./a.png">'}).notes.join(), './a.png');
  H.check('absolute path not noted', resolveFillPlan({version:2, platform:'wechat', html:'<img src="/a.png">'}).notes, []);
  H.check('remote url not noted', resolveFillPlan({version:2, platform:'wechat', html:'<img src="https://x/a.png">'}).notes, []);
  // 同一相对路径重复出现只记一条（封面与图片清单会指到同一张图）
  H.check('duplicate relative noted once', resolveFillPlan({version:2, platform:'wechat', html:'<img src="./a.png"><img src="./a.png">'}).notes, ['相对路径图片无法定位: ./a.png']);
  // payload.images 里的相对路径同样要警告（拖拽裸 HTML 的常见形态）
  H.checkContains('relative payload image noted', resolveFillPlan({version:2, platform:'wechat', html:'', images:[{path:'./b.png'}]}).notes.join(), './b.png');

  // ── 7. 计划形状与确定性 ──
  {
    const payload = {version:2, platform:'xhs', title:'T', html:'<h1>T</h1><p>#甲</p>', cover:{path:'/c.png'}, images:[{path:'/i.png'}], tags:['甲']};
    const p = resolveFillPlan(payload);
    H.check('plan keys', Object.keys(p).sort().join(','), 'cover,html,images,notes,platform,tags,text,title');
    H.check('plan platform', p.platform, 'xhs');
    H.check('plan html passthrough', p.html, '<h1>T</h1><p>#甲</p>');
    // 同一输入永远同一输出（纯函数：无 Date.now / Math.random 之类不确定源）
    H.check('plan deterministic', JSON.stringify(p), JSON.stringify(resolveFillPlan(payload)));
  }

  // ── 8. startsWithLine：判「标题已经写在正文开头」 ──
  //
  // 用途只有一个：platform-adapters.js 的 composeText 决定 X 的标题要不要
  // 折进正文首行。作者把标题写成正文第一个 <h1> 时不能再折一遍，否则发布框
  // 里有两遍标题（2026-11-17 真机实测踩到）。
  H.check('startsWithLine: 首行相同', startsWithLine('甲\n\n正文', '甲'), true);
  H.check('startsWithLine: 首行不同', startsWithLine('乙\n\n正文', '甲'), false);
  H.check('startsWithLine: 跨过前导空行', startsWithLine('\n\n甲\n正文', '甲'), true);
  H.check('startsWithLine: 块内空白折叠后比', startsWithLine('  甲  乙 \n正文', '甲 乙'), true);
  H.check('startsWithLine: 只是包含不算', startsWithLine('甲甲的', '甲'), false);
  H.check('startsWithLine: 空 lead 恒 false', startsWithLine('甲', ''), false);
  H.check('startsWithLine: 空文本恒 false', startsWithLine('', '甲'), false);
  H.check('startsWithLine: CRLF 同口径', startsWithLine('甲\r\n正文', '甲'), true);

  // ── 9. 源码层锁定：SW 里没有任何 DOM 可用，规则必须纯函数 ──
  H.checkNotContains('src: 不用 DOMParser', SRC, 'DOMParser');
  H.checkNotContains('src: 不碰 document', SRC, 'document.');
  H.checkNotContains('src: 不用 Date.now', SRC, 'Date.now');
  H.checkNotContains('src: 不用 Math.random', SRC, 'Math.random');

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
