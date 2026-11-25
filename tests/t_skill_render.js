// P2 渲染层回归：render / renderBody / renderPage / CLI。
// 固化四个「契约级」不变量：
//   1. mp-style-type 全文只出现一次且在最末（调研 §六「文末追加」）
//   2. 旧交接（payload script + 页内导入按钮）已移除：文章页只是预览用途，
//      注入编辑器走插件侧入口（面板「导入 HTML」/ popup 快速注入）
//   3. 文章页自包含：无外链 CSS/JS/字体
//   4. 未知组件类型、空 title、空 blocks 必须抛错，不能静默产出空页
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');
const os = require('os');

const LIB = path.join(__dirname, '..', 'skill', 'mp-wechat-layout');
const R = require(path.join(LIB, 'lib', 'render.js'));
const V = require(path.join(LIB, 'lib', 'validate.js'));

const DOC = {
  title: '渲染层测试',
  blocks: [
    { type: 'reveal', coverHtml: '<p>封面</p>', bodyHtml: '<p>正文</p>', height: 300 },
    { type: 'swipe-gallery', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], height: 800 },
    { type: 'tap-slider', images: [{ src: 'https://mmbiz.qpic.cn/a.png' }, { src: 'https://mmbiz.qpic.cn/b.png' }], height: 800 },
  ],
};

// ── 1. mp-style-type 唯一且在末尾 ──
{
  const body = R.renderBody(DOC.blocks);
  const count = (body.match(/<mp-style-type\b/g) || []).length;
  H.check('renderBody: mp-style-type 只出现一次', count, 1);
  H.check('renderBody: mp-style-type 在全文最末',
    /<mp-style-type data-value="10000"><\/mp-style-type>\s*$/.test(body), true);
  H.check('renderBody: 块内不再重复',
    /<section[^>]*>[\s\S]*?<mp-style-type[\s\S]*?<\/section>/.test(body), false);
  H.check('renderBody: 3 个块', (body.match(/<section data-block="\d+">/g) || []).length, 3);
  H.check('renderBody: validate 0 error', V.validate(body).errors.length, 0);
}

// ── 2. render 产物契约 ──
{
  const r = R.render(DOC);
  H.checkTrue('render: 返回 html', typeof r.html === 'string' && r.html.length > 0);
  H.check('render: payload.version = 1', r.payload.version, 1);
  H.check('render: payload.title', r.payload.title, '渲染层测试');
  H.check('render: payload.meta.generator', r.payload.meta.generator, 'mp-wechat-layout');
  H.check('render: meta.components 三个',
    JSON.stringify(r.payload.meta.components), JSON.stringify(['reveal', 'swipe-gallery', 'tap-slider']));
  H.check('render: compliance.errors 为空', r.payload.compliance.errors.length, 0);
  H.check('render: stats.svgCount = 3', r.stats.svgCount, 3);
  // imageCount 按**地址去重**（2026-10 真机修复）：
  // 分类器现在同时扫 <img src> 与 background-image:url(…)，同一张图出现在
  // 两处只算一张 —— 上面 spec 用了 4 次引用，但只有 2 个不同地址。
  // 去重是必要的：否则「N 张图片要上传」会虚高，插件也会对同一张图重复上传。
  H.check('render: stats.imageCount = 2（按地址去重）', r.stats.imageCount, 2);
  H.check('render: styleBytes 未超预算',
    r.stats.styleBytes <= r.stats.styleBudgetChars, true);
}

// ── 3. 旧交接残留：产物不得含 payload script 与页内导入按钮 ──
// 2026-11 旧交接移除（serve 页面 + bridge + #mp-injector-payload +
// #mp-import-btn）：文章页只剩预览用途，注入走插件侧入口。
{
  const r = R.render({
    title: '含特殊字符',
    blocks: [{ type: 'reveal', coverHtml: '<p>a</p>', bodyHtml: '<p>b</p>' }],
  });
  H.checkNotContains('render: 产物不含 payload 容器', r.html, 'mp-injector-payload');
  H.checkNotContains('render: 产物不含页内导入按钮', r.html, 'mp-import-btn');
  H.check('render: 产物不含 JSON payload script',
    /<script\b[^>]*type\s*=\s*["']application\/json["']/i.test(r.html), false);
  // 预览用途没有丢：正文仍完整落在预览容器里
  const body = R.renderBody([{ type: 'reveal', coverHtml: '<p>a</p>', bodyHtml: '<p>b</p>' }]);
  H.checkContains('render: 预览容器在', r.html, 'id="pv-zoom-inner"');
  H.checkContains('render: 正文原样进预览容器', r.html, body);
}

// ── 4. 文章页自包含 ──
{
  const r = R.render(DOC);
  // 正文里的 mmbiz 图片是内容，不是页面依赖；页面自身不得引外链资源
  const head = r.html.slice(0, r.html.indexOf('</head>'));
  H.check('render: <head> 无外链 stylesheet', /<link\b/i.test(head), false);
  H.check('render: <head> 无外链 script', /<script[^>]+src=/i.test(head), false);
  H.check('render: <head> 无 @import', /@import/i.test(head), false);
  H.check('render: 无 http(s) 字体引用', /fonts\.googleapis|@font-face/i.test(r.html), false);
  H.checkContains('render: 含 viewport meta', r.html, 'name="viewport"');
  H.checkContains('render: 含 UTF-8 声明', r.html, 'charset="UTF-8"');
  H.checkContains('render: 含预览容器', r.html, 'id="pv-preview"');
  H.checkNotContains('render: 不含 payload 容器', r.html, 'mp-injector-payload');
}

// ── 4b. 产物页自带平台标记 ──
//
// 下游（push / publish / bridge）以 <head> 里的 <meta name="pubkit-platform">
// 为**缺省平台来源**，读标记而不是猜。所以渲染层必须把它写出来，标题后缀与
// 页头徽章也按平台走——AI 生成小红书稿时产物页长得像公众号页，
// 正是「忘了带 --platform 就投错地方」的起点。
{
  const P = require(path.join(LIB, 'lib', 'push.js'));
  const docFor = (platform) => Object.assign({}, DOC, { platform: platform });

  const wechat = R.render(DOC);
  H.checkContains('render: <head> 带平台 meta（缺省 wechat）', wechat.html,
    '<meta name="pubkit-platform" content="wechat">');
  H.checkContains('render: wechat 标题后缀逐字不变', wechat.html,
    '<title>渲染层测试 · 公众号排版预览</title>');
  H.checkContains('render: 页头徽章写明目标平台', wechat.html, '目标平台 微信公众号 · 组件 ');
  H.check('render: 后缀表只有三个平台',
    Object.keys(R.PLATFORM_TITLE_SUFFIX).join(','), 'wechat,xhs,x');
  H.check('render: wechat 后缀常量逐字不变（旧产物的回归线）',
    R.PLATFORM_TITLE_SUFFIX.wechat, ' · 公众号排版预览');

  const xhs = R.render(docFor('xhs'));
  H.checkContains('render: xhs 的 meta', xhs.html,
    '<meta name="pubkit-platform" content="xhs">');
  H.checkContains('render: xhs 标题后缀', xhs.html,
    '<title>渲染层测试 · 小红书排版预览</title>');
  H.checkContains('render: xhs 徽章', xhs.html, '目标平台 小红书 · 组件 ');
  H.checkNotContains('render: xhs 产物不再长得像公众号页', xhs.html, '公众号排版预览');

  const x = R.render(docFor('x'));
  H.checkContains('render: x 的 meta', x.html,
    '<meta name="pubkit-platform" content="x">');
  H.checkContains('render: x 标题后缀', x.html,
    '<title>渲染层测试 · X 排版预览</title>');
  H.checkContains('render: x 徽章', x.html, '目标平台 X · 组件 ');

  // 缺省形态：不写 / null / 空串都是 wechat
  H.check('render: 不写 platform → meta 声明 wechat',
    P.readPlatformFromHtml(R.render(DOC).html), 'wechat');
  H.check('render: platform 写 null → wechat',
    P.readPlatformFromHtml(R.render(docFor(null)).html), 'wechat');
  H.check('render: platform 写空串 → wechat',
    P.readPlatformFromHtml(R.render(docFor('')).html), 'wechat');
  // 大小写不敏感（X / XHS 都收）
  H.check('render: platform 写 XHS → 归一成 xhs',
    P.readPlatformFromHtml(R.render(docFor('XHS')).html), 'xhs');

  // 未知平台：抛错，不静默按 wechat 渲染
  let msg = '';
  try { R.render(docFor('douyin')); } catch (e) { msg = e.message; }
  H.checkContains('render: 未知 platform 抛错', msg, 'platform 只支持 wechat / xhs / x');
}

// ── 4c. renderPage 的第 5 参：缺席 ≠ 传 'wechat' ─────────────
//
// landing/posters/article/design/assemble.mjs 直接调 renderPage **四参**，
// 而 landing 不在本 skill 的发布范围内、不能为它改代码。所以：
//   · 第 5 参**缺席**（undefined）→ legacy 分支：不发 meta 行、不发徽章前缀，
//     产物页与 2026-11 之前只有一个平台的时代**逐字节相同**；
//   · **显式传** 'wechat' → 声明平台：4 参输出 + meta 行 + 徽章前缀。
// 两条都是契约：第一条由本文件的 legacy 断言锁，第二条由「+meta +徽章」的
// 等式锁。`render()` 永远传第 5 参（归一后的平台），所以它的产物始终带声明。
{
  const P = require(path.join(LIB, 'lib', 'push.js'));
  const base = R.render(DOC);
  const args = [base.payload.title, '<p>直调正文</p>', base.payload, base.compliance];
  const noFifth = R.renderPage.apply(null, args);
  const withWechat = R.renderPage.apply(null, args.concat(['wechat']));

  // ── legacy 分支：与改动前的四参输出逐字节一致 ──
  // （判据不只是「不含 meta」——整个 <head> 行序、徽章行的缩进都要是旧形态；
  //   改一个字符，landing 那条调用点的产物就与历史产物不同。）
  H.check('renderPage: 4 参 legacy——产物里没有 pubkit-platform meta',
    noFifth.indexOf('pubkit-platform'), -1);
  H.check('renderPage: 4 参 legacy——页头没有目标平台徽章',
    noFifth.indexOf('目标平台'), -1);
  H.check('renderPage: 4 参 legacy——viewport 之后直接是 <title>（旧行序）',
    noFifth.indexOf('<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>') >= 0, true);
  H.check('renderPage: 4 参 legacy——标题后缀仍是公众号那个',
    noFifth.indexOf('<title>渲染层测试 · 公众号排版预览</title>') >= 0, true);
  H.check('renderPage: 4 参 legacy——徽章行是旧的「4 空格 + 组件」',
    /\n {4}组件 reveal、swipe-gallery、tap-slider · SVG 3 · 图片 2 · 内联样式 \d+ 字节/.test(noFifth), true);
  H.check('renderPage: 4 参 legacy——readPlatformFromHtml 读不到平台',
    P.readPlatformFromHtml(noFifth), '');

  // ── 显式传 'wechat'：恰好是 legacy + meta 行 + 徽章前缀，不多不少 ──
  const expected = noFifth
    .replace('<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">'
      + '\n<meta name="pubkit-platform" content="wechat">')
    .replace('    组件 ', '    目标平台 微信公众号 · 组件 ');
  H.check('renderPage: 5 参 wechat = 4 参 + meta 行 + 徽章前缀', withWechat, expected);
  H.check('renderPage: 5 参 wechat 的 meta 读得回来',
    P.readPlatformFromHtml(withWechat), 'wechat');

  H.checkContains('renderPage: 传 xhs 时三处输出都变',
    R.renderPage.apply(null, args.concat(['xhs'])), '目标平台 小红书 · 组件 ');
  H.check('renderPage: 传 xhs 时 legacy 那两处也不出现',
    R.renderPage.apply(null, args.concat(['xhs'])).indexOf('pubkit-platform') >= 0
    && R.renderPage.apply(null, args.concat(['xhs'])).indexOf('目标平台 小红书') >= 0, true);
  // 第 5 参也过同一个归一：写错了一样抛错（renderPage 是公开出口，
  // 不能在这里悄悄兜底成 wechat）
  let msg = '';
  try { R.renderPage.apply(null, args.concat(['zhihu'])); } catch (e) { msg = e.message; }
  H.checkContains('renderPage: 非法 platform 抛错', msg, 'platform 只支持');
  // null / 空串算「传了值」：归一成 wechat 并声明（与 render() 的缺省同路）
  H.check('renderPage: 显式传 null 也声明平台',
    P.readPlatformFromHtml(R.renderPage.apply(null, args.concat([null]))), 'wechat');
}

// ── 4d. PLATFORM_LABEL 与插件平台表同域 ─────────────────────
//
// 徽章上的中文名是**给人看的**，所以它是本地映射（不 require 另一个 skill 的
// 模块图）。但「渲染侧写的名字」与「插件/CLI 平台表上的 label」一旦各改一个，
// 用户就会在预览页看到一个名字、在发布面板看到另一个名字，而没有任何测试红。
// PLATFORM_TITLE_SUFFIX 与 PV_PLATFORM_META 都有跨文件锁，只有它是裸的——这里补上。
{
  const ADAPTERS = require(path.join(__dirname, '..', 'plugin', 'background', 'platform-adapters.js'));
  const table = ADAPTERS.PLATFORM_TABLE;
  H.checkTrue('adapters: PLATFORM_TABLE 是数组形态（按实际形态写断言）',
    Array.isArray(table));

  // 渲染侧认可的平台集合 = 平台表的 id 集合（一个不多、一个不少）
  H.check('PLATFORM_LABEL: 键集合与 PLATFORM_TABLE 的 id 同域',
    Object.keys(R.PLATFORM_LABEL).sort().join(','),
    table.map(function (p) { return p.id; }).sort().join(','));
  H.check('RENDER_PLATFORMS: 与 PLATFORM_TABLE 的 id 同域',
    R.RENDER_PLATFORMS.slice().sort().join(','),
    table.map(function (p) { return p.id; }).sort().join(','));

  // 逐条同值：徽章名字与平台表 label 必须一模一样
  for (const p of table) {
    H.check('PLATFORM_LABEL: ' + p.id + ' 与平台表 label 逐字一致',
      R.PLATFORM_LABEL[p.id], p.label);
  }
  // 反向：渲染侧多写一个平台表里没有的平台，也要红（不能悄悄多个名字）
  H.check('PLATFORM_LABEL: 没有平台表之外的多余键',
    Object.keys(R.PLATFORM_LABEL).filter(function (k) {
      return !table.some(function (p) { return p.id === k; });
    }).join(','), '');
  H.check('PLATFORM_LABEL: 徽章名都非空（空徽章等于没有徽章）',
    Object.keys(R.PLATFORM_LABEL).every(function (k) {
      return typeof R.PLATFORM_LABEL[k] === 'string' && R.PLATFORM_LABEL[k].length > 0;
    }), true);
}

// ── 5. 错误路径 ──
{
  let t;
  t = false; try { R.render({ title: '', blocks: DOC.blocks }); } catch (e) { t = true; }
  H.check('render: 空 title 抛错', t, true);

  t = false; try { R.render({ title: 'x', blocks: [] }); } catch (e) { t = true; }
  H.check('render: 空 blocks 抛错', t, true);

  t = false; try { R.render({ title: 'x', blocks: 'nope' }); } catch (e) { t = true; }
  H.check('render: blocks 非数组抛错', t, true);

  t = false; try { R.renderBody([{ type: 'no-such-component' }]); } catch (e) { t = true; }
  H.check('render: 未知组件类型抛错', t, true);

  // 错误信息要能定位到第几个块
  let msg = '';
  try { R.renderBody([{ type: 'reveal', coverHtml: 'a', bodyHtml: 'b' }, { type: 'bogus' }]); } catch (e) { msg = e.message; }
  H.checkContains('render: 错误信息含块序号', msg, '第 2 个组件');

  t = false; try { R.renderBlock({ type: 'swipe-gallery', images: [{ src: 'only' }] }); } catch (e) { t = true; }
  H.check('render: 组件自身参数校验会冒泡', t, true);
}

// ── 6. listComponents ──
{
  const list = R.listComponents();
  H.check('render: 注册 26 个组件', list.length, 26);
  for (const c of ['drag-carousel', 'swipe-gallery', 'auto-carousel', 'snap-gallery', 'tap-slider', 'tap-switch',
    'reveal', 'card-flip', 'layer-reveal', 'wipe-reveal', 'frame-anim', 'popup-card',
    'nested-reveal', 'parallax-scroll', 'motion-in', 'auto-motion', 'danmaku', 'svg-card', 'image-card',
    'ghost-links', 'zone-flip', 'clip-reveal', 'dismiss-overlay', 'spacer-collapse',
    'door-reveal', 'layout-box']) {
    H.check('render: 已注册 ' + c, list.indexOf(c) !== -1, true);
  }
}

// ── 7. CLI 参数解析 ──
{
  const cli = require(path.join(LIB, 'cli.js'));
  const a = cli.parseArgs(['build', 'spec.json', '-o', 'out.html', '--strict']);
  H.check('cli: build 命令', a._[0], 'build');
  H.check('cli: 规格路径', a._[1], 'spec.json');
  H.check('cli: -o 取值', a.out, 'out.html');
  H.check('cli: --strict 布尔', a.strict, true);

  const c = cli.parseArgs(['--help']);
  H.check('cli: --help', c.help, true);
}

// ── 8. CLI 端到端：build 落盘 + 文件内容可解析 ──
{
  const cli = require(path.join(LIB, 'cli.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-render-'));
  const specPath = path.join(tmp, 'spec.json');
  const outPath = path.join(tmp, 'article.html');
  fs.writeFileSync(specPath, JSON.stringify(DOC), 'utf8');

  // 把 CLI 当成子进程跑：它内部会 process.exit / 起 http 服务，
  // 在同一进程里拦截既脆弱又会漏掉真实退出码。
  const { execFileSync } = require('child_process');
  const runCli = (args) => {
    try {
      const out = execFileSync('node', [path.join(LIB, 'cli.js')].concat(args),
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
      return { code: 0, out };
    } catch (e) {
      return { code: e.status, out: (e.stdout || '') + (e.stderr || '') };
    }
  };

  // build 不再起本地服务（旧交接已移除）：渲染落盘即退出，退出码 0。
  const built = runCli(['build', specPath, '-o', outPath]);
  H.check('cli: build 退出码 0', built.code, 0);
  H.checkTrue('cli: 产物文件已落盘', fs.existsSync(outPath));
  H.checkContains('cli: build 打印产物路径', built.out, outPath);
  H.check('cli: build 不抛异常', /ReferenceError|is not defined/.test(built.out), false);

  const html = fs.readFileSync(outPath, 'utf8');
  H.checkNotContains('cli: 产物不含 payload 容器', html, 'mp-injector-payload');
  H.checkNotContains('cli: 产物不含页内导入按钮', html, 'mp-import-btn');
  H.check('cli: 产物含 3 个块',
    (html.match(/<section data-block="\d+">/g) || []).length, 3);

  // serve 命令随旧交接一起移除：未知命令 + 退出码 1
  const serve = runCli(['serve', outPath]);
  H.check('cli: serve 命令已移除（退出码 1）', serve.code, 1);
  H.checkContains('cli: serve 提示未知命令', serve.out, '未知命令');

  // validate 子命令 + --strict 退出码
  const valOk = runCli(['validate', specPath]);
  H.check('cli: validate 退出码 0', valOk.code, 0);
  H.checkContains('cli: validate 报告 error 0', valOk.out, 'error 0');

  // 坏 spec：文件不存在 / JSON 非法 / 逻辑错误都要退出 1，不能静默
  const missing = runCli(['build', path.join(tmp, 'nope.json'), '-o', outPath]);
  H.check('cli: 缺失 spec 退出码 1', missing.code, 1);
  H.checkContains('cli: 缺失 spec 有中文提示', missing.out, '读不到规格文件');

  const badJson = path.join(tmp, 'bad.json');
  fs.writeFileSync(badJson, '{ not json', 'utf8');
  const bad = runCli(['build', badJson, '-o', outPath]);
  H.check('cli: 坏 JSON 退出码 1', bad.code, 1);
  H.checkContains('cli: 坏 JSON 说明位置', bad.out, '不是合法 JSON');

  const emptyBlocks = path.join(tmp, 'empty.json');
  fs.writeFileSync(emptyBlocks, JSON.stringify({ title: 'x', blocks: [] }), 'utf8');
  const eb = runCli(['build', emptyBlocks, '-o', outPath]);
  H.check('cli: 空 blocks 退出码 1', eb.code, 1);
  H.checkContains('cli: 空 blocks 有提示', eb.out, 'blocks');

  const unknown = path.join(tmp, 'unknown.json');
  fs.writeFileSync(unknown, JSON.stringify({ title: 'x', blocks: [{ type: 'no-such' }] }), 'utf8');
  const uk = runCli(['build', unknown, '-o', outPath]);
  H.check('cli: 未知组件退出码 1', uk.code, 1);
  H.checkContains('cli: 未知组件提示可用列表', uk.out, '可用');

  const comps = runCli(['components']);
  H.check('cli: components 退出码 0', comps.code, 0);
  H.checkContains('cli: components 列出 drag-carousel', comps.out, 'drag-carousel');

  fs.rmSync(tmp, { recursive: true, force: true });
}

H.summary();
