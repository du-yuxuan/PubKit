// PubKit 共享层 push（skill/pubkit/lib/shared/push.js）的回归。
//
// 为什么单独一份：PubKit 公开仓库不携带 mp-wechat-layout（mpdesign 是外部可选
// 上游），所以 PubKit 的 spool 投递必须用**自包含**的 shared/push.js。这份测试
// 只 require 它，不碰 layout 的 render.js / cli.js——那两件是 mpdesign 的产物链，
// 归 tests/t_skill_push.js。
//
// 覆盖：
//   1. buildPushPayload 纯函数：v2 schema、标题提取、dataURL 落盘与 src 改写、
//      images 分类；路径分隔符必须是正斜杠（Windows 回归闸）。
//   2. 标题优先级：`<!--pv-title:…-->` 先于 h1/h2；标记本身不进正文。
//   3. 平台：产物页 <meta name="pubkit-platform"> 当缺省，显式参数压过它，
//      非法值报错（不静默降级）；x 平台报错指路 skill/pubkit publish。
//   4. 裸 HTML：剥 <head>（meta/title/link/base）但保留 <style>；无标记的
//      片段整篇当正文。
//
// 全程用 mkdtemp 临时目录；不写 ~/.pubkit/spool（run-unit 的家目录守护会抓）。
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');
const os = require('os');

const P = require(path.join(__dirname, '..', 'skill', 'pubkit', 'lib', 'shared', 'push.js'));
const { buildPushPayload, readPlatformFromHtml, stripHead, extractBody } = P;

function writeFiles(files) {
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, f.buffer);
  }
}

// 独立解析 <img> 的 src 属性**值**（不复用被测实现）。只断言「html 含路径」
// 抓不到「src= 被整段吃掉」那类 bug——2026-11-02 修的就是这个。
function imgSrcValues(html) {
  const out = [];
  const tagRe = /<img\b[^>]*>/gi;
  const srcRe = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  let m;
  while ((m = tagRe.exec(String(html))) !== null) {
    const sm = srcRe.exec(m[0]);
    if (!sm) { out.push(null); continue; }
    if (sm[1] !== undefined) out.push(sm[1]);
    else if (sm[2] !== undefined) out.push(sm[2]);
    else {
      let v = sm[3];
      if (v.charAt(v.length - 1) === '/') v = v.slice(0, -1);   // 无引号自闭合尾斜杠
      out.push(v);
    }
  }
  return out;
}

// ── 1. 纯函数基面 + 路径归一 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-push-'));
  const { payload, files } = buildPushPayload(
    '<h1>标题</h1><p>正文 #甲</p><img src="data:image/png;base64,iVBORw0KGgo=">',
    { platform: 'wechat', spoolDir: tmp });
  H.check('version', payload.version, 2);
  H.check('platform', payload.platform, 'wechat');
  H.check('title', payload.title, '标题');
  H.check('images has path', typeof payload.images[0].path, 'string');
  H.check('no data url in payload html', /data:image/.test(payload.html), false);
  H.checkContains('src rewritten', payload.html, payload.images[0].path);
  writeFiles(files);
  H.check('asset written', fs.existsSync(files[0].path), true);
  H.check('tags empty for rules', payload.tags, []);
  H.check('id format', /^\d{8}-\d{6}-[a-z0-9]{2,}$/.test(payload.id), true);

  // v2 schema 字段一个不能少、不能多（native-host 的 draft 帧按这套字段转发）
  H.check('schema keys', Object.keys(payload).sort().join(','),
    'cover,createdAt,html,id,images,platform,tags,title,version');
  H.check('cover null for rules', payload.cover, null);
  H.checkTrue('createdAt is ISO-8601', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(payload.createdAt));
  H.checkContains('body kept', payload.html, '正文 #甲');

  // spool JSON 自身也在 files 清单里（宿主按 *.json 扫描、按 payload.id 转发）
  const spoolFile = files[files.length - 1].path;
  H.check('spool json named id-platform', spoolFile, path.join(tmp, payload.id + '-wechat.json'));
  const onDisk = JSON.parse(fs.readFileSync(spoolFile, 'utf8'));
  H.check('spool json carries id', onDisk.id, payload.id);

  // 资产落在 <spool>/assets/<id>/<n>.<ext>，且分隔符已归一成正斜杠。
  // Windows 的 path.join 产出反斜杠，而反斜杠在 CSS 的 url() 里是转义字符
  // （url(本机路径\…) 被浏览器解成 file:///C:/Users%C2%ADministrator…，图全废），
  // mpdesign 的微信排版边界文档 §3.1 又记着 url() 不能加引号绕过。
  H.check('asset under assets/<id>', files[0].path,
    path.join(tmp, 'assets', payload.id, '1.png').split(path.sep).join('/'));
  H.check('asset path 不含反斜杠', /\\/.test(files[0].path), false);
  H.check('payload html 不含反斜杠路径', /\\/.test(payload.html), false);
  // JSON 与 HTML 必须是同一个串：插件侧 replaceImgSrc 按 src === images[].path
  // 的严格相等回填 dataURL，两边各改一半就对不上。
  H.check('html src 串 === images[].path',
    payload.html.indexOf(payload.images[0].path) >= 0, true);

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 2. 标题：pv-title 标记优先，其次 h1/h2 文档序 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-push-title-'));
  const push = (html) => buildPushPayload(html, { platform: 'wechat', spoolDir: tmp }).payload;
  H.check('title: h2 兜底', push('<h2>二级题</h2><p>x</p>').title, '二级题');
  H.check('title: 文档序优先（h2 在 h1 前）', push('<h2>先</h2><h1>后</h1>').title, '先');
  H.check('title: 空 h1 跳过取下一个', push('<h1> </h1><h1>真</h1>').title, '真');
  H.check('title: 行内标签剥离 + 实体解码', push('<h1>甲 <em>乙</em> &amp; 丙 &lt;丁&gt;</h1>').title, '甲 乙 & 丙 <丁>');
  let threw = null;
  try { push('<p>没有标题的文章</p>'); } catch (e) { threw = e.message; }
  H.checkTrue('title: 取不到标题抛错', typeof threw === 'string' && threw.length > 0);

  // pv-title 优先：h1 可能是两个 display:block 的 span，cleanText 会把块级分行
  // 连同标点黏成一句；构建期写下的标记是唯一确定性的标题来源。
  const marked = push('<!--pv-title:显式标题--><h1>h1 标题</h1><p>正文</p>');
  H.check('title: pv-title 压过 h1', marked.title, '显式标题');
  H.checkNotContains('title: pv-title 标记不进正文', marked.html, 'pv-title');
  H.checkContains('title: 标记外的 h1 仍留在正文', marked.html, '<h1>h1 标题</h1>');
  H.check('title: 标记大小写/空白容忍',
    push('<!--  PV-TITLE :  带空格  --><h1>后备</h1>').title, '带空格');
  H.check('title: 标记里的标签与实体同样清洗',
    push('<!--pv-title:甲 &amp; <em>乙</em>-->').title, '甲 & 乙');
  H.check('title: 空标记回落到 h1',
    push('<!--pv-title:--><h1>后备</h1>').title, '后备');
  // 标记落在 pv-body 边界内时，正文走标记内分支，标记仍需被剥掉。
  const inBody = push('<!--pv-body--><!--pv-title:内标题--><h1>正文题</h1><!--/pv-body-->');
  H.check('title: pv-body 内的 pv-title 也认', inBody.title, '内标题');
  H.checkNotContains('title: pv-body 内的标记也被剥掉', inBody.html, 'pv-title');

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 3. 图片处理：dataURL 落盘、src 改写、images 分类 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-push-img-'));
  const push = (html) => buildPushPayload(html, { platform: 'wechat', spoolDir: tmp });
  // 分隔符已归一，按 '/' 认；正则两种平台都成立。
  const assets = (r) => r.files.filter(f => /[\\/]assets[\\/]/.test(f.path));

  const multi = push('<h1>多图</h1>'
    + '<img src="data:image/png;base64,AA==">'
    + '<img src="data:image/jpeg;base64,BB==">');
  H.check('img: 两张 dataURL 两个资产', assets(multi).length, 2);
  H.check('img: 编号 1.png', path.basename(assets(multi)[0].path), '1.png');
  H.check('img: 编号 2.jpeg（ext 从 mime 取）', path.basename(assets(multi)[1].path), '2.jpeg');
  H.check('img: images 两条 path', multi.payload.images.length, 2);
  writeFiles(multi.files);
  H.checkTrue('img: 资产内容真的落盘', fs.statSync(assets(multi)[0].path).size > 0);

  // 同一 dataURL 出现两次：只落一份资产、只记一条 images，但两处 src 都改写
  const dup = push('<h1>同图</h1>'
    + '<img src="data:image/png;base64,AA=="><img src="data:image/png;base64,AA==">');
  H.check('img: 同 src 只落一份资产', assets(dup).length, 1);
  H.check('img: 同 src 只记一条 images', dup.payload.images.length, 1);
  H.check('img: 两处 src 都改写', dup.payload.html.split(dup.payload.images[0].path).length - 1, 2);

  const noMime = push('<h1>无mime</h1><img src="data:;base64,AA==">');
  H.check('img: 无 mime 兜底 png', path.basename(assets(noMime)[0].path), '1.png');

  // 非 dataURL：src 原样保留，按 {url}/{path} 记入 images
  const remote = push('<h1>外链</h1><img src="https://mmbiz.qpic.cn/a.png">');
  H.check('img: https 记 {url}', remote.payload.images, [{ url: 'https://mmbiz.qpic.cn/a.png' }]);
  H.checkContains('img: 外链 src 原样保留', remote.payload.html, 'https://mmbiz.qpic.cn/a.png');
  H.check('img: 绝对路径记 {path}', push('<h1>本地</h1><img src="/abs/a.png">').payload.images, [{ path: '/abs/a.png' }]);
  H.check('img: 相对路径原样记 {path}（插件侧记 notes）', push('<h1>相对</h1><img src="./a.png">').payload.images, [{ path: './a.png' }]);
  H.check('img: http 记 {url}', push('<h1>http</h1><img src="http://x/a.png">').payload.images, [{ url: 'http://x/a.png' }]);

  // src 属性值必须整体等于资产绝对路径——三种引号形态与多行标签逐一钉住。
  const eqCases = [
    ['双引号', '<h1>双</h1><img src="data:image/png;base64,AA==" style="display:block">', true],
    ['单引号', '<h1>单</h1><img src=\'data:image/png;base64,AA==\' style="display:block">', false],
    ['无引号', '<h1>无</h1><img src=data:image/png;base64,AA== style="display:block">', false],
    ['多行标签', '<h1>多行</h1><img\n  src="data:image/png;base64,AA=="\n  style="display:block">', false],
    ['自闭合', '<h1>自闭合</h1><img src="data:image/png;base64,AA=="/>', true],
  ];
  for (const c of eqCases) {
    const r = push(c[1]);
    H.check('img: ' + c[0] + ' src 值 = 资产绝对路径', imgSrcValues(r.payload.html), [r.payload.images[0].path]);
    if (c[2]) H.check('img: ' + c[0] + ' 标签仍带 src 属性', /<img\b[^>]*\bsrc\s*=/i.test(r.payload.html), true);
  }

  // 端到端：模拟 SW replaceImgSrc 的严格相等匹配
  {
    const r = push('<h1>回填</h1><img src="data:image/png;base64,AA==" style="display:block">');
    const asset = r.payload.images[0].path;
    const hits = imgSrcValues(r.payload.html).filter(v => v === asset).length;
    H.check('img: SW replaceImgSrc 能按 src===path 命中', hits, 1);
  }

  // background-image:url() 同规则——组件的图大量走背景图承载
  const bgData = push('<h1>背图</h1><div style="background-image:url(data:image/png;base64,AA==)"></div>');
  H.check('img: 背景图 dataURL 也解码', bgData.payload.images.length, 1);
  H.checkNotContains('img: 背景图不再有 dataURL（零 Base64）', bgData.payload.html, 'data:image');
  H.checkContains('img: 背景图 src 改写为绝对路径', bgData.payload.html, bgData.payload.images[0].path);
  const bgRemote = push('<h1>背图外链</h1><div style="background-image:url(https://mmbiz.qpic.cn/a.png)"></div>');
  H.check('img: 背景图外链记 {url}', bgRemote.payload.images, [{ url: 'https://mmbiz.qpic.cn/a.png' }]);

  H.check('img: 空 src 跳过', push('<h1>空</h1><img src="">').payload.images, []);

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 4. platform 与 spool 目录约定 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-push-plat-'));
  const xhs = buildPushPayload('<h1>小红书稿</h1><p>正文</p>', { platform: 'xhs', spoolDir: tmp });
  H.check('xhs: platform 透传', xhs.payload.platform, 'xhs');
  H.check('xhs: 文件名带 -xhs', path.basename(xhs.files[xhs.files.length - 1].path).endsWith('-xhs.json'), true);
  H.check('xhs: 默认 platform 是 wechat',
    buildPushPayload('<h1>默认</h1>', { spoolDir: tmp }).payload.platform, 'wechat');
  let bad = null;
  try { buildPushPayload('<h1>x</h1>', { platform: 'zhihu', spoolDir: tmp }); } catch (e) { bad = e.message; }
  H.checkTrue('xhs: 非法 platform 抛错', typeof bad === 'string');

  // PUBKIT_SPOOL_DIR 优先（与宿主 agent/native-host.mjs 同一约定）
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-push-env-'));
  const saved = process.env.PUBKIT_SPOOL_DIR;
  let fromEnv;
  try {
    process.env.PUBKIT_SPOOL_DIR = envDir;
    fromEnv = buildPushPayload('<h1>走环境变量</h1>', { platform: 'wechat' });
  } finally {
    if (saved === undefined) delete process.env.PUBKIT_SPOOL_DIR;
    else process.env.PUBKIT_SPOOL_DIR = saved;
  }
  H.check('spool: PUBKIT_SPOOL_DIR 优先生效',
    fromEnv.files[fromEnv.files.length - 1].path,
    path.join(envDir, fromEnv.payload.id + '-wechat.json'));

  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(envDir, { recursive: true, force: true });
}

// ── 4b. 产物页自带平台标记（readPlatformFromHtml）──
//
// 优先级：显式 opts.platform > meta > wechat 缺省。meta 里写了非法值必须报错
// （"platform 只支持 wechat / xhs"）——静默降级等于把小红书稿投到公众号。
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-push-meta-'));
  // 与真实产物页同构：meta 在 <head> 之前/之内都行，标题 h1 在正文标记外。
  const wrap = (head) => '<h1>标题</h1>' + head + '<!--pv-body--><p>正文</p><!--/pv-body-->';
  const meta = (content) => '<meta name="pubkit-platform" content="' + content + '">';
  const platOf = (html, opts) => buildPushPayload(html,
    Object.assign({ spoolDir: tmp }, opts)).payload.platform;

  H.check('meta: 没有 meta → 空串（调用方走缺省）', readPlatformFromHtml(wrap('')), '');
  H.check('meta: 读得到 xhs', readPlatformFromHtml(wrap(meta('xhs'))), 'xhs');
  H.check('meta: content 大写 → 归一成小写', readPlatformFromHtml(wrap(meta('XHS'))), 'xhs');
  H.check('meta: content 前后空白被吃掉', readPlatformFromHtml(wrap(meta('  xhs  '))), 'xhs');
  H.check('meta: name 大写也认',
    readPlatformFromHtml(wrap('<META NAME="pubkit-platform" CONTENT="xhs">')), 'xhs');
  H.check('meta: 单引号形态',
    readPlatformFromHtml(wrap("<meta name='pubkit-platform' content='xhs'>")), 'xhs');
  H.check('meta: 无引号形态',
    readPlatformFromHtml(wrap('<meta name=pubkit-platform content=xhs>')), 'xhs');
  H.check('meta: 多个 meta 取第一个',
    readPlatformFromHtml(wrap(meta('xhs') + meta('wechat'))), 'xhs');
  H.check('meta: 别的 meta 不干扰',
    readPlatformFromHtml(wrap('<meta name="viewport" content="width=device-width">'
      + '<meta charset="UTF-8">')), '');
  H.check('meta: 非字符串输入不炸', readPlatformFromHtml(null), '');

  H.check('push: meta 声明 xhs → 缺省平台跟着变', platOf(wrap(meta('xhs'))), 'xhs');
  H.check('push: 没 meta 仍是 wechat', platOf(wrap('')), 'wechat');
  H.check('push: 显式 platform 压过 meta',
    platOf(wrap(meta('xhs')), { platform: 'wechat' }), 'wechat');
  H.check('push: 显式空 platform 不算显式（仍走 meta）',
    platOf(wrap(meta('xhs')), { platform: '' }), 'xhs');
  const viaMeta = buildPushPayload(wrap(meta('xhs')), { spoolDir: tmp, id: 'FIX-META' });
  H.check('push: meta 决定的平台进 payload', viaMeta.payload.platform, 'xhs');
  H.check('push: 文件名跟着 meta 走',
    path.basename(viaMeta.files[viaMeta.files.length - 1].path), 'FIX-META-xhs.json');

  let bad = null;
  try { buildPushPayload(wrap(meta('zhihu')), { spoolDir: tmp }); } catch (e) { bad = e.message; }
  H.checkContains('push: meta 写错平台报错而不是降级', bad, 'platform 只支持 wechat / xhs');

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 4c. stripHead / extractBody 直接契约 ──
{
  H.check('stripHead: 摘 <meta>（含平台标记）',
    stripHead('<html><head><meta charset="UTF-8"><meta name="pubkit-platform" content="xhs"></head><body><p>x</p></body></html>')
      .indexOf('<meta'), -1);
  H.checkContains('stripHead: 保留 head 里的 <style>',
    stripHead('<html><head><style>.lead{font-size:20px}</style></head><body><p>x</p></body></html>'),
    '.lead{font-size:20px}');
  H.checkNotContains('stripHead: 丢页头 <title>',
    stripHead('<html><head><title>页头</title></head><body><p>x</p></body></html>'), '<title');
  H.checkNotContains('stripHead: 丢 <link>',
    stripHead('<html><head><link rel="stylesheet" href="a.css"></head><body><p>x</p></body></html>'), 'a.css');
  H.checkContains('stripHead: 保留 body 内容',
    stripHead('<html><head><title>t</title></head><body><p>正文</p></body></html>'), '<p>正文</p>');
  H.check('stripHead: 无 head 的原样返回（meta 已无）',
    stripHead('<h1>片段</h1><p>x</p>'), '<h1>片段</h1><p>x</p>');
  H.checkContains('stripHead: 只有 head 没有 body 时保留后续正文',
    stripHead('<html><head><style>.a{}</style><title>t</title></head><h1>裸题</h1></html>'),
    '<h1>裸题</h1>');
  H.checkNotContains('stripHead: head 未闭合也不漏 meta',
    stripHead('<html><head><meta name="pubkit-platform" content="xhs"><h1>x</h1>'), 'pubkit-platform');
  H.checkContains('stripHead: SVG 的 <title> 是正文，保留',
    stripHead('<html><head><title>页头</title></head><body><svg><title>提示</title></svg></body></html>'),
    '<title>提示</title>');

  H.check('extractBody: 无标记裸片段整篇当正文', extractBody('<h1>片段</h1><p>x</p>'), '<h1>片段</h1><p>x</p>');
  H.check('extractBody: 无 body 也无 head 的片段原样', extractBody('<p>只有一段</p>'), '<p>只有一段</p>');
}

// ── 4d. 裸 HTML 经 buildPushPayload：不泄漏 <head>，保留 <style> ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-push-head-'));
  const push = (html, opts) => buildPushPayload(html,
    Object.assign({ spoolDir: tmp }, opts));

  const bare = '<!DOCTYPE html><html lang="zh-CN"><head>'
    + '<meta charset="UTF-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta name="pubkit-platform" content="wechat">'
    + '<title>裸稿标题</title>'
    + '<link rel="stylesheet" href="page.css">'
    + '<base href="https://example.com/">'
    + '<style>.lead{font-size:20px;color:#3f3f3f}p{margin:1.6em 0}</style>'
    + '</head><body><h1>裸稿标题</h1><p>裸稿正文</p></body></html>';

  const r = push(bare);
  H.check('head: 标题仍取得出来（页头 h1 在正文里）', r.payload.title, '裸稿标题');
  H.checkNotContains('head: 裸 HTML 不泄漏平台 meta', r.payload.html, 'pubkit-platform');
  H.checkNotContains('head: 裸 HTML 不泄漏 charset', r.payload.html, 'charset');
  H.checkNotContains('head: 裸 HTML 不泄漏 viewport', r.payload.html, 'viewport');
  H.checkNotContains('head: 裸 HTML 不泄漏 <title>', r.payload.html, '<title');
  H.checkNotContains('head: 裸 HTML 不泄漏 <head> 标签本身', r.payload.html, '<head');
  // head 里的 <style> 必须**保留**：它是插件 convertStylesToInline 的唯一输入，
  // 删了就是裸 HTML 作者的排版静默消失。link/base/title 仍然丢。
  H.checkContains('head: 裸 HTML 保留 head 里的 <style>', r.payload.html, '<style>');
  H.checkContains('head: 保留的 <style> 是原样那段（不是空壳）', r.payload.html, '.lead{font-size:20px');
  H.checkNotContains('head: head 里的 <link> 仍被剥掉', r.payload.html, 'page.css');
  H.checkNotContains('head: head 里的 <base> 仍被剥掉', r.payload.html, '<base');
  H.checkContains('head: 正文留在', r.payload.html, '<p>裸稿正文</p>');
  H.checkContains('head: 标题留在', r.payload.html, '<h1>裸稿标题</h1>');

  // 带标记的产物页走另一条路：标记外的一律不进稿件
  const markedPage = '<!DOCTYPE html><html><head><meta charset="UTF-8">'
    + '<meta name="pubkit-platform" content="xhs"><title>页面题</title></head><body>'
    + '<div class="pv-header"><h1>页头标题</h1></div>'
    + '<!--pv-body--><section data-block="1"><p>正文</p></section><!--/pv-body-->'
    + '</body></html>';
  const marked = push(markedPage);
  H.checkNotContains('head: 带标记的产物页不泄漏平台 meta', marked.payload.html, 'pubkit-platform');
  H.checkNotContains('head: 带标记的产物页不泄漏页头', marked.payload.html, 'pv-header');
  H.checkContains('head: 带标记的产物页正文完整', marked.payload.html, '<section data-block="1">');

  // 边界：<head> 有、<body> 没有——判据必须是配对的 </head>，不是 <body>
  {
    const headOnly = '<html><head>'
      + '<meta charset="UTF-8"><meta name="pubkit-platform" content="xhs">'
      + '<title>只有页头</title><style>.lead{font-size:20px}</style>'
      + '</head><h1>裸题</h1><p>只有一段</p></html>';
    const ho = push(headOnly);
    H.checkNotContains('headonly: 平台 meta 不漏', ho.payload.html, 'pubkit-platform');
    H.checkNotContains('headonly: charset 不漏', ho.payload.html, 'charset');
    H.checkNotContains('headonly: <title> 不漏', ho.payload.html, '<title');
    H.checkContains('headonly: head 里的 <style> 保留', ho.payload.html, '.lead{font-size:20px}');
    H.checkContains('headonly: 正文留在', ho.payload.html, '<p>只有一段</p>');
  }

  // 边界：<head> 未闭合——meta 全局摘除保证不漏
  {
    const broken = '<html><head><meta charset="UTF-8">'
      + '<meta name="pubkit-platform" content="wechat">'
      + '<h1>未闭合</h1><p>正文一段</p>';
    const bk = push(broken);
    H.checkNotContains('broken-head: meta 被摘掉', bk.payload.html, 'charset');
    H.checkNotContains('broken-head: 平台 meta 不漏', bk.payload.html, 'pubkit-platform');
    H.checkContains('broken-head: 正文留在', bk.payload.html, '<p>正文一段</p>');
  }

  // 边界：SVG <title> 不是页头 <title>
  {
    const withSvg = '<html><head><meta charset="UTF-8"><title>页头题</title></head>'
      + '<body><h1>SVG 稿</h1><svg viewBox="0 0 10 10"><title>提示</title>'
      + '<circle cx="5" cy="5" r="4"></circle></svg></body></html>';
    const sv = push(withSvg);
    H.checkContains('svg-title: 正文里的 SVG <title> 保留', sv.payload.html, '<title>提示</title>');
    H.checkNotContains('svg-title: 页头 <title> 仍被剥掉', sv.payload.html, '<title>页头题</title>');
    H.checkContains('svg-title: SVG 本体保留', sv.payload.html, '<circle cx="5" cy="5" r="4">');
  }

  // x 平台：报错要点名 skill/pubkit，而不是让使用者以为自己打错了字
  let xMsg = '';
  try { push('<h1>x 稿</h1><p>正文</p>', { platform: 'x' }); } catch (e) { xMsg = e.message; }
  H.checkContains('x: 报错仍说只支持 wechat / xhs', xMsg, 'platform 只支持 wechat / xhs');
  H.checkContains('x: 报错指路 skill/pubkit 的 publish 入口', xMsg, 'skill/pubkit');
  H.checkContains('x: 报错说明本入口是旧 push', xMsg, '旧 push');
  let zhihuMsg = '';
  try { push('<h1>知乎稿</h1><p>正文</p>', { platform: 'zhihu' }); } catch (e) { zhihuMsg = e.message; }
  H.check('x: 非 x 的非法值不出现 skill/pubkit 指路',
    zhihuMsg.indexOf('skill/pubkit'), -1);

  fs.rmSync(tmp, { recursive: true, force: true });
}

H.summary();
