// skill push 命令（lib/push.js 与 `cli.js push` 子命令）的回归。
// 覆盖四层：
//   1. buildPushPayload 纯函数：v2 schema 字段（native-host 转发、插件
//      fill-rules 消费，逐字对齐）、标题提取（第一个 <h1>/<h2> 文档序，
//      与 Task 3 firstTitleFromHtml 同规则）、dataURL 图片解码成 files 清单、
//      src 改写为绝对路径、images 分类 {path}/{url}
//   2. tags:[] 与 cover:null：话题标签（#token）与封面推导是插件侧规则引擎
//      （plugin/background/fill-rules.js）的职责，Agent 侧预填会让两套规则漂移
//   3. CLI 契约：缺文件/空标题 → stderr 中文 + 退出码 2；成功 → stdout 打印
//      spool 路径 + 退出码 0；PUBKIT_SPOOL_DIR 生效；--platform 透传
//   4. 宿主约定对齐（agent/native-host.mjs）：spool 文件是合法 JSON 且含
//      字符串 id（forward() 的判据）、文件名 <id>-<platform>.json、
//      图片落 <spool>/assets/<id>/、传输层零 Base64
//
// 纯函数不碰文件系统：buildPushPayload 只返回 {payload, files}，
// 落盘由调用方按清单执行——下面的 writeFiles 与 cli.js 的 cmdPush
// 走同一条路径，测试用 mkdtemp 临时目录，不碰真实 spool。
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const LIB = path.join(__dirname, '..', 'skill', 'mp-wechat-layout');
const R = require(path.join(LIB, 'lib', 'render.js'));
const { buildPushPayload, readPlatformFromHtml, extractBody } = require(path.join(LIB, 'lib', 'push.js'));

function writeFiles(files) {
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, f.buffer);
  }
}

// 独立解析产物 html 里的 <img> 标签，取出 src 属性**值**（解析不到返回 null）。
// 不依赖被测实现的解析器，也不复用 SW 的 srcValueOfTag——两边同时错才能绕过，
// 也比「实现自己判自己」强。三种引号写法都要认（与 SW srcValueOfTag 同语义），
// 无引号自闭合的尾部 '/' 不是 URL 一部分（SW 同款处理）。
//
// 为什么必须是「值相等」而不是「html 含该路径」：2026-11-02 修掉的 bug 正是
// 区间算错把 `src="data:…"` 整段换成裸路径——html 里含路径（存在性断言全绿），
// 但 <img> 实际没有 src，SW replaceImgSrc 按 src===path 匹配标签永远匹配不上，
// dataURL 回填不进去，图在正文里消失。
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

// ── 1. 纯函数基面 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-'));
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
  H.check('spool json version 2', onDisk.version, 2);

  // 资产落在 <spool>/assets/<id>/<n>.<ext>
  H.check('asset under assets/<id>', files[0].path,
    path.join(tmp, 'assets', payload.id, '1.png'));

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 2. 标题提取规则（与 Task 3 firstTitleFromHtml 对齐） ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-'));
  const push = (html) => buildPushPayload(html, { platform: 'wechat', spoolDir: tmp }).payload;
  H.check('title: h2 兜底', push('<h2>二级题</h2><p>x</p>').title, '二级题');
  H.check('title: 文档序优先（h2 在 h1 前）', push('<h2>先</h2><h1>后</h1>').title, '先');
  H.check('title: 空 h1 跳过取下一个', push('<h1> </h1><h1>真</h1>').title, '真');
  H.check('title: 行内标签剥离 + 实体解码', push('<h1>甲 <em>乙</em> &amp; 丙 &lt;丁&gt;</h1>').title, '甲 乙 & 丙 <丁>');
  let threw = null;
  try { push('<p>没有标题的文章</p>'); } catch (e) { threw = e.message; }
  H.checkTrue('title: 取不到标题抛错', typeof threw === 'string' && threw.length > 0);

  // build 产物页：标题在页头 <h1>，正文在 <!--pv-body--> 标记内
  const page = R.render({
    title: '产物页标题',
    blocks: [{ type: 'reveal', coverLines: ['封面'], bodyLines: ['正文'] }],
  }).html;
  const p2 = push(page);
  H.check('title: 产物页取页头 h1', p2.title, '产物页标题');
  H.checkContains('body: 产物页正文取 pv-body 标记内', p2.html, '<section data-block="1">');
  H.checkNotContains('body: 不含页头标题', p2.html, '产物页标题');
  H.checkNotContains('body: 不含页面样式', p2.html, 'pv-header');
  H.checkContains('body: 保留文末 mp-style-type', p2.html, '<mp-style-type data-value="10000">');

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 3. 图片处理：dataURL 落盘、src 改写、images 分类 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-'));
  const push = (html) => buildPushPayload(html, { platform: 'wechat', spoolDir: tmp });
  const assets = (r) => r.files.filter(f => f.path.indexOf(path.sep + 'assets' + path.sep) >= 0);

  // 多张 dataURL：按序编号 <n>.<ext>，ext 从 mime 取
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

  // 无 mime 的 dataURL 按 png 兜底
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
  // 只断言「html 含路径」的存在性检查抓不到「src= 被整段吃掉」那类 bug。
  const eqCases = [
    ['双引号', '<h1>双</h1><img src="data:image/png;base64,AA==" style="display:block">'],
    ['单引号', '<h1>单</h1><img src=\'data:image/png;base64,AA==\' style="display:block">'],
    ['无引号', '<h1>无</h1><img src=data:image/png;base64,AA== style="display:block">'],
    ['多行标签', '<h1>多行</h1><img\n  src="data:image/png;base64,AA=="\n  style="display:block">'],
    ['自闭合', '<h1>自闭合</h1><img src="data:image/png;base64,AA=="/>'],
  ];
  for (const c of eqCases) {
    const r = push(c[1]);
    H.check('img: ' + c[0] + ' src 值 = 资产绝对路径', imgSrcValues(r.payload.html), [r.payload.images[0].path]);
    H.check('img: ' + c[0] + ' 标签仍带 src 属性', /<img\b[^>]*\bsrc\s*=/i.test(r.payload.html), true);
  }

  // 端到端：模拟 SW normalizeDraftImages 的 replaceImgSrc 匹配逻辑
  // （srcValueOfTag 取 src 值，与 images 里的 path 精确相等才回填 dataURL）——
  // 推送产物必须能被它命中，否则 dataURL 图在插件侧永远回填不进去。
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

  // 空 src 不进 images（没有可记的地址）
  H.check('img: 空 src 跳过', push('<h1>空</h1><img src="">').payload.images, []);

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 4. platform 与 spool 目录约定 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-'));
  const xhs = buildPushPayload('<h1>小红书稿</h1><p>正文</p>', { platform: 'xhs', spoolDir: tmp });
  H.check('xhs: platform 透传', xhs.payload.platform, 'xhs');
  H.check('xhs: 文件名带 -xhs', path.basename(xhs.files[xhs.files.length - 1].path).endsWith('-xhs.json'), true);
  H.check('xhs: 默认 platform 是 wechat',
    buildPushPayload('<h1>默认</h1>', { spoolDir: tmp }).payload.platform, 'wechat');
  let bad = null;
  try { buildPushPayload('<h1>x</h1>', { platform: 'zhihu', spoolDir: tmp }); } catch (e) { bad = e.message; }
  H.checkTrue('xhs: 非法 platform 抛错', typeof bad === 'string');

  // PUBKIT_SPOOL_DIR 优先（与宿主 agent/native-host.mjs 同一约定）
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-env-'));
  const saved = process.env.PUBKIT_SPOOL_DIR;
  process.env.PUBKIT_SPOOL_DIR = envDir;
  const fromEnv = buildPushPayload('<h1>走环境变量</h1>', { platform: 'wechat' });
  process.env.PUBKIT_SPOOL_DIR = saved;
  H.check('spool: PUBKIT_SPOOL_DIR 优先生效',
    fromEnv.files[fromEnv.files.length - 1].path,
    path.join(envDir, fromEnv.payload.id + '-wechat.json'));

  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(envDir, { recursive: true, force: true });
}

// ── 4b. 产物页自带平台标记（readPlatformFromHtml）────────────────
//
// 渲染层在 <head> 写 <meta name="pubkit-platform">，push 读**标记**而不是猜平台：
// AI 生成小红书稿时忘了带 --platform，产物页自己说得清是哪一篇。
//
// 优先级：显式 opts.platform > meta > wechat 缺省。meta 里写了非法值必须报错
// （"platform 只支持 wechat / xhs"）——在这里静默降级成 wechat，等于把一篇
// 小红书稿投到公众号，而用户以为他声明过了。
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-meta-'));
  // 与真实产物页同构：meta 在 <head>，标题 h1 在正文标记外。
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

// ── 4c. 渲染层产物页真的带平台标记（端到端对齐）────────────────
//
// push 读的是 render 写的东西，所以这里拿**真 render 的产物**过一遍
// readPlatformFromHtml：两边有一个人改错写法，这条就红。
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-meta-e2e-'));
  const doc = { title: '标记文章', blocks: [{ type: 'reveal', coverHtml: '<p>a</p>', bodyHtml: '<p>b</p>' }] };
  for (const p of ['wechat', 'xhs']) {
    const html = R.render(Object.assign({}, doc, { platform: p })).html;
    H.check('render→push: ' + p + ' 产物页读回同一个平台',
      readPlatformFromHtml(html), p);
    H.check('render→push: ' + p + ' 产物页 push 出去平台不变',
      buildPushPayload(html, { spoolDir: tmp }).payload.platform, p);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 4d. 裸 HTML 不泄漏 <head> + x 平台报错指路 ────────────────
//
// ① 没有 <!--pv-body--> 标记时 extractBody 整篇当正文，于是 <head> 里的
// <meta charset> / <meta name="pubkit-platform"> / <title> 一起被投递
// （charset / viewport / title 早就漏，2026-11 又多了平台 meta 这一个）。
// 带标记的正常产物页不受影响——标记外的内容从来不进稿件。
// ② render({platform:'x'}) 是本链路支持的输出，但那份 HTML 喂给旧 push 只会得到
// 「platform 只支持 wechat / xhs（收到 "x"）」——读起来像使用者打错了字，
// 实际是他走错了入口。消息必须把这两件事分开。
// ③ head 里的 <style> **要保留**：微信剥 <style> 与 link
// （docs/WECHAT_LIMITS.md 一·1），样式全靠插件侧 convertStylesToInline 内联，
// 而它的唯一输入就是 container.querySelectorAll('style')。删掉 head 的 <style>
// = 裸 HTML 作者的排版静默消失。这一节原来的断言是「不泄漏 <style>」，
// 判据是反的，2026-11-21 改写。
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-head-'));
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
  // ③ head 里的 <style> 必须**保留**：它是插件 convertStylesToInline 的输入
  // （content.js 的 processHtmlInput 第一件事就是 convertStylesToInline(rawHtml)），
  // 删了就是静默丢排版。link/base/title 仍然丢——它们不是样式输入。
  H.checkContains('head: 裸 HTML 保留 head 里的 <style>', r.payload.html, '<style>');
  H.checkContains('head: 保留的 <style> 是原样那段（不是空壳）', r.payload.html, '.lead{font-size:20px');
  H.checkContains('head: 保留的 <style> 含段距声明', r.payload.html, 'p{margin:1.6em 0}');
  H.checkNotContains('head: head 里的 <link> 仍被剥掉', r.payload.html, 'page.css');
  H.checkNotContains('head: head 里的 <base> 仍被剥掉', r.payload.html, '<base');
  H.checkContains('head: 正文留在', r.payload.html, '<p>裸稿正文</p>');
  H.checkContains('head: 标题留在', r.payload.html, '<h1>裸稿标题</h1>');

  // 带标记的产物页走另一条路：标记内的内容原样，标记外的一律不进稿件
  const page = R.render({ title: '标记稿', blocks: [{ type: 'reveal', coverHtml: '<p>a</p>', bodyHtml: '<p>b</p>' }] }).html;
  const marked = push(page);
  H.checkNotContains('head: 带标记的产物页仍不泄漏平台 meta', marked.payload.html, 'pubkit-platform');
  H.checkNotContains('head: 带标记的产物页不泄漏页面样式', marked.payload.html, 'pv-header');
  H.checkContains('head: 带标记的产物页正文完整', marked.payload.html, '<section data-block="1">');

  // 没有 <body> 标签的裸片段：保持现状（整篇），不能凭空少内容
  H.check('head: 无 <body> 的裸片段整篇当正文', extractBody('<h1>片段</h1><p>x</p>'), '<h1>片段</h1><p>x</p>');
  H.check('head: 无 <body> 也无 <head> 的裸片段整篇当正文',
    extractBody('<p>只有一段</p>'), '<p>只有一段</p>');

  // ── 边界：<head> 有、<body> 没有 ──
  //
  // 判据必须是「有没有配对的 </head>」而不是「有没有 <body>」：后者会让只有
  // <head> 的输入连平台 meta 一起漏出去（旧实现正是这么漏的）。
  {
    const headOnly = '<html><head>'
      + '<meta charset="UTF-8"><meta name="pubkit-platform" content="xhs">'
      + '<title>只有页头</title><style>.lead{font-size:20px}</style>'
      + '</head><h1>裸题</h1><p>只有一段</p></html>';
    const ho = push(headOnly);
    H.checkNotContains('headonly: 平台 meta 不漏', ho.payload.html, 'pubkit-platform');
    H.checkNotContains('headonly: charset 不漏', ho.payload.html, 'charset');
    H.checkNotContains('headonly: <title> 不漏', ho.payload.html, '<title');
    H.checkNotContains('headonly: <head> 标签本身不漏', ho.payload.html, '<head');
    H.checkContains('headonly: head 里的 <style> 保留', ho.payload.html, '.lead{font-size:20px}');
    H.checkContains('headonly: 正文留在', ho.payload.html, '<p>只有一段</p>');
  }

  // ── 边界：<head> 未闭合 ──
  //
  // 病态输入不能把平台标记漏进稿件。这一条由「meta 全局摘除」保证（不是靠
  // </head> 配对）：正则永远匹配不到闭合标签时，noMeta 就是返回值。
  {
    const broken = '<html><head><meta charset="UTF-8">'
      + '<meta name="pubkit-platform" content="wechat">'
      + '<h1>未闭合</h1><p>正文一段</p>';
    const bk = push(broken);
    H.checkNotContains('broken-head: meta 被摘掉', bk.payload.html, 'charset');
    H.checkNotContains('broken-head: 平台 meta 不漏', bk.payload.html, 'pubkit-platform');
    H.checkContains('broken-head: 正文留在', bk.payload.html, '<p>正文一段</p>');
  }

  // ── 边界：SVG <title> 不是页头 <title> ──
  //
  // stripHead 只摘 meta、不碰 <title>：SVG 的 <title>（tooltip）是合法正文内容。
  // 用「全局摘 title」的写法会把这段 tooltip 一起删掉，所以这里必须有断言。
  {
    const withSvg = '<html><head><meta charset="UTF-8"><title>页头题</title></head>'
      + '<body><h1>SVG 稿</h1><svg viewBox="0 0 10 10"><title>提示</title>'
      + '<circle cx="5" cy="5" r="4"></circle></svg></body></html>';
    const sv = push(withSvg);
    H.checkContains('svg-title: 正文里的 SVG <title> 保留', sv.payload.html, '<title>提示</title>');
    H.checkNotContains('svg-title: 页头 <title> 仍被剥掉', sv.payload.html, '<title>页头题</title>');
    H.checkContains('svg-title: SVG 本体保留', sv.payload.html, '<circle cx="5" cy="5" r="4">');
  }

  // x 平台：报错要点名 skill/pubkit，而不是让使用者以为自已打错了字
  let xMsg = '';
  try { push('<h1>x 稿</h1><p>正文</p>', { platform: 'x' }); } catch (e) { xMsg = e.message; }
  H.checkContains('x: 报错仍说只支持 wechat / xhs', xMsg, 'platform 只支持 wechat / xhs');
  H.checkContains('x: 报错指路 skill/pubkit 的 publish 入口', xMsg, 'skill/pubkit');
  H.checkContains('x: 报错说明本入口是旧 push', xMsg, '旧 push');
  // 别的非法值不加指路（那真的是打错了）
  let zhihuMsg = '';
  try { push('<h1>知乎稿</h1><p>正文</p>', { platform: 'zhihu' }); } catch (e) { zhihuMsg = e.message; }
  H.check('x: 非 x 的非法值不出现 skill/pubkit 指路',
    zhihuMsg.indexOf('skill/pubkit'), -1);

  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 5. CLI：退出码、stdout、spool 真落盘 ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-cli-'));
  const runCli = (args) => {
    try {
      const out = execFileSync('node', [path.join(LIB, 'cli.js')].concat(args),
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, env: Object.assign({}, process.env, { PUBKIT_SPOOL_DIR: tmp }) });
      return { code: 0, out: out };
    } catch (e) {
      return { code: e.status, out: (e.stdout || '') + (e.stderr || '') };
    }
  };

  // 真产物：build 一页带 dataURL 图片的文章，push 它
  const doc = {
    title: 'CLI 推送文章',
    blocks: [
      { type: 'drag-carousel', images: [{ src: 'data:image/png;base64,iVBORw0KGgo=' }, { src: 'https://mmbiz.qpic.cn/b.png' }] },
      { type: 'reveal', coverLines: ['点我'], bodyLines: ['展开正文'] },
    ],
  };
  const htmlPath = path.join(tmp, 'article.html');
  fs.writeFileSync(htmlPath, R.render(doc).html, 'utf8');

  const ok = runCli(['push', htmlPath, '--platform', 'wechat']);
  H.check('cli: 成功退出码 0', ok.code, 0);
  H.checkContains('cli: stdout 打印 spool 路径', ok.out, tmp);
  H.checkContains('cli: stdout 提示 .json', ok.out, '.json');

  const names = fs.readdirSync(tmp).filter(f => f.endsWith('.json'));
  H.check('cli: spool 落盘一个 json', names.length, 1);
  const written = JSON.parse(fs.readFileSync(path.join(tmp, names[0]), 'utf8'));
  H.check('cli: 文件名 = <id>-<platform>.json', names[0], written.id + '-wechat.json');
  H.check('cli: 宿主判据——合法 JSON 含字符串 id', typeof written.id, 'string');
  H.check('cli: v2 version', written.version, 2);
  H.check('cli: title 从产物页提取', written.title, 'CLI 推送文章');
  H.check('cli: tags 空（插件规则推导）', written.tags, []);
  H.check('cli: cover null（插件规则推导）', written.cover, null);
  H.check('cli: 传输层零 Base64', /data:image/.test(written.html), false);
  H.check('cli: images 只有 path/url',
    written.images.every(i => typeof i.path === 'string' || typeof i.url === 'string'), true);
  const assetDir = path.join(tmp, 'assets', written.id);
  H.checkTrue('cli: assets/<id>/ 落盘', fs.existsSync(assetDir));
  H.check('cli: dataURL 图落盘一份', fs.readdirSync(assetDir).length, 1);
  H.checkContains('cli: html 里 src 指向落盘资产', written.html, path.join(assetDir, '1.png'));

  // 缺文件 → 退出码 2 + 中文说明
  const miss = runCli(['push', path.join(tmp, 'nope.html')]);
  H.check('cli: 缺文件退出码 2', miss.code, 2);
  H.checkContains('cli: 缺文件中文说明', miss.out, '读不到');
  H.check('cli: 缺文件不写 spool', fs.readdirSync(tmp).filter(f => f.endsWith('.json')).length, 1);

  // 空标题 → 退出码 2 + 中文说明
  const noTitle = path.join(tmp, 'notitle.html');
  fs.writeFileSync(noTitle, '<html><body><p>没有标题的文章</p></body></html>', 'utf8');
  const nt = runCli(['push', noTitle]);
  H.check('cli: 空标题退出码 2', nt.code, 2);
  H.checkContains('cli: 空标题中文说明', nt.out, '标题');

  // 无参数 → 用法 + 退出码 2
  const noArgs = runCli(['push']);
  H.check('cli: 无参数退出码 2', noArgs.code, 2);
  H.checkContains('cli: 无参数打印用法', noArgs.out, '用法');

  // --platform 非法 → 退出码 1（用法错误）
  const badPlat = runCli(['push', htmlPath, '--platform', 'zhihu']);
  H.check('cli: 非法 platform 退出码 1', badPlat.code, 1);
  H.checkContains('cli: 非法平台中文说明', badPlat.out, 'wechat');
  // CLI 分支的指路必须与库路径 normalizePlatform 同判据：只有归一后恰为 'x'
  // 才追加「x 平台请走 skill/pubkit」。别的非法值（这里是 zhihu）是真的打错了，
  // 拼上指路会让它以为自己的平台被支持、只是入口选错。
  H.checkNotContains('cli: 非法 platform 不出现 skill/pubkit 指路', badPlat.out, 'skill/pubkit');
  // 「命令写错」（1）与「稿件写错」（2）必须分得开，别把两者混成一个码
  H.check('cli: 非法 platform 退出码是 1 而不是 2', badPlat.code !== 2, true);

  // --platform x → CLI 自己也要给指路（库路径那条已测，这里锁 CLI 分支）
  const xPlat = runCli(['push', htmlPath, '--platform', 'x']);
  H.check('cli: --platform x 退出码 1', xPlat.code, 1);
  H.checkContains('cli: --platform x 时出现 skill/pubkit 指路', xPlat.out, 'skill/pubkit');
  H.checkContains('cli: --platform x 报错仍说只支持 wechat / xhs', xPlat.out, 'platform 只支持');

  // --platform 缺取值（旗后无值）→ 退出码 2 + 用法提示，不静默默认 wechat
  const noPlat = runCli(['push', htmlPath, '--platform']);
  H.check('cli: --platform 缺取值退出码 2', noPlat.code, 2);
  H.checkContains('cli: --platform 缺取值中文说明', noPlat.out, 'platform');
  H.checkContains('cli: --platform 缺取值打印用法', noPlat.out, '用法');

  // xhs：文件名带 -xhs
  const xhs = runCli(['push', htmlPath, '--platform', 'xhs']);
  H.check('cli: xhs 退出码 0', xhs.code, 0);
  H.checkContains('cli: xhs 落盘 -xhs.json', xhs.out, '-xhs.json');

  // --help 提到 push
  const help = runCli(['--help']);
  H.checkContains('cli: --help 提到 push', help.out, 'push <file.html>');
  H.checkContains('cli: --help 提到 --spool-dir', help.out, '--spool-dir');

  // ── CLI 的平台缺省来自产物页（--platform 缺席时不预设 wechat）──
  //
  // 修之前 cli.js 写死 `let platform = 'wechat'`，readPlatformFromHtml 永远走不到：
  // 用旧 CLI push 一篇 xhs 产物页会被当成公众号稿投出去。这三条锁的就是那个 bug。
  {
    const metaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-cli-meta-'));
    const xhsPage = path.join(metaDir, 'xhs.html');
    fs.writeFileSync(xhsPage, R.render({
      title: '小红书产物页',
      platform: 'xhs',
      blocks: [{ type: 'reveal', coverLines: ['封面'], bodyLines: ['正文'] }],
    }).html, 'utf8');

    // ① 不带 --platform → 读 meta 得 xhs
    // （上面 --platform xhs 那一跑已经在这个目录里落过一份 -xhs.json，
    //   所以按「增量」断言，不是按绝对条数。）
    const xhsBefore = fs.readdirSync(tmp).filter(f => f.endsWith('-xhs.json')).length;
    const byMeta = runCli(['push', xhsPage]);
    H.check('cli: 不带 --platform 退出码 0', byMeta.code, 0);
    H.checkContains('cli: 不带 --platform 时文件名跟 meta 走 -xhs.json', byMeta.out, '-xhs.json');
    const metaNames = fs.readdirSync(tmp).filter(f => f.endsWith('-xhs.json'));
    H.check('cli: 不带 --platform 落盘的是 xhs 稿', metaNames.length - xhsBefore, 1);
    H.check('cli: 落盘稿件的 platform = xhs',
      JSON.parse(fs.readFileSync(path.join(tmp, metaNames[metaNames.length - 1]), 'utf8')).platform, 'xhs');

    // ② 显式 --platform 压过 meta
    const override = runCli(['push', xhsPage, '--platform', 'wechat']);
    H.check('cli: --platform 压过 meta 退出码 0', override.code, 0);
    H.checkContains('cli: --platform 压过 meta（落 -wechat.json）', override.out, '-wechat.json');

    // ③ --spool-dir 压过 PUBKIT_SPOOL_DIR（runCli 把 env 指到 tmp）
    const flagDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-push-cli-spooldir-'));
    const byFlag = runCli(['push', xhsPage, '--spool-dir', flagDir]);
    H.check('cli: --spool-dir 退出码 0', byFlag.code, 0);
    H.checkContains('cli: --spool-dir 打印该目录', byFlag.out, flagDir);
    H.check('cli: --spool-dir 真的写到那个目录',
      fs.readdirSync(flagDir).filter(f => f.endsWith('.json')).length, 1);
    // --spool-dir 缺取值 → 退出码 2 + 用法，不静默写进默认目录
    const noSpool = runCli(['push', xhsPage, '--spool-dir']);
    H.check('cli: --spool-dir 缺取值退出码 2', noSpool.code, 2);
    H.checkContains('cli: --spool-dir 缺取值打印用法', noSpool.out, '用法');

    fs.rmSync(metaDir, { recursive: true, force: true });
    fs.rmSync(flagDir, { recursive: true, force: true });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
}

H.summary();
