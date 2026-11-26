// pubkit skill（skill/pubkit/）的单元回归。
//
// 覆盖四块：
//   1. **平台规则**：归一（别名 / 未知 / 缺省）、平台表取值；并与插件那份
//      **唯一事实源**（plugin/background/platform-adapters.js）逐条比对，
//      再与 popup 里那份只读镜像比对——三处不许漂移。
//   2. **payload 组装**：v2 字段与顺序、标题回退链、封面/话题/图片归一、
//      targetBrowser 可选键、正文切分（复用 push.js 的 <!--pv-body--> 边界）。
//   3. **原子写**：资产先写、spool JSON 走 .tmp → rename（不留 .tmp）、
//      文件名 <id>-<platform>.json、传输层零 Base64。
//   4. **CLI 行为**：publish / status / doctor 的输出与退出码
//      （0 成功、1 用法错误、2 稿件级错误）。
//
// 边界：PubKit 用自包含的 lib/shared/push.js（与 mpdesign 的
// 外部排版层/lib/push.js 同源）。本测试锁住它的平台白名单仍是
// wechat/xhs——三平台发布走 publish 自己的平台表，不靠扩这个白名单。
const H = require('./harness.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SKILL = path.join(ROOT, 'skill', 'pubkit');
const CLI = path.join(SKILL, 'cli.js');

const PUB = require(path.join(SKILL, 'lib', 'publish.js'));
const PL = require(path.join(SKILL, 'lib', 'platforms.js'));
const SP = require(path.join(SKILL, 'lib', 'spool.js'));
const PUSH = require(path.join(SKILL, 'lib', 'shared', 'push.js'));
const ADAPTERS = require(path.join(ROOT, 'plugin', 'background', 'platform-adapters.js'));

// 临时目录（每个 case 用自己的子目录，避免互相污染）。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-skill-'));
function tmpDir(name) {
  const d = path.join(TMP, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// 1×1 透明 PNG（base64）。
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function page(body, opts) {
  const o = opts || {};
  const head = o.title === null ? '' : '<h1>' + (o.title || '标题甲') + '</h1>';
  return '<!DOCTYPE html><html><head><title>预览</title></head><body>'
    + head + '<!--pv-body-->' + body + '<!--/pv-body--></body></html>';
}

// 跑一次 CLI。用 spawnSync 而不是 execFileSync：后者只在**非零退出**时把 stderr
// 交出来（成功时抛都不抛），于是「退 0 但打了警告」这条路根本观测不到——
// 而 --confirm-risky 给了非 RISKY 控件时正是要断言「退 0 + 有警告」。
function runCli(args, opts) {
  const o = opts || {};
  const r = spawnSync('node', [CLI].concat(args), {
    encoding: 'utf8',
    cwd: o.cwd || TMP,
    env: Object.assign({}, process.env, o.env || {})
  });
  return {
    code: typeof r.status === 'number' ? r.status : 1,
    out: r.stdout || '',
    err: r.stderr || ''
  };
}

try {
  // ── 1. 平台规则 ───────────────────────────────────────────────
  console.log('--- 平台规则 ---');
  H.check('缺省平台 = wechat', PL.normalizePlatform(undefined), null);
  H.check('wechat 归一', PL.normalizePlatform('wechat'), 'wechat');
  H.check('mp → wechat', PL.normalizePlatform('mp'), 'wechat');
  H.check('xhs 归一', PL.normalizePlatform('xhs'), 'xhs');
  H.check('xiaohongshu → xhs', PL.normalizePlatform('xiaohongshu'), 'xhs');
  H.check('rednote → xhs', PL.normalizePlatform('rednote'), 'xhs');
  H.check('小红书 → xhs', PL.normalizePlatform('小红书'), 'xhs');
  H.check('X 大写 → x', PL.normalizePlatform('X'), 'x');
  H.check('twitter → x', PL.normalizePlatform('twitter'), 'x');
  H.check('tweet → x', PL.normalizePlatform('tweet'), 'x');
  H.check('x.com → x', PL.normalizePlatform('x.com'), 'x');
  H.check('前后空白被吃掉', PL.normalizePlatform('  WeChat  '), 'wechat');
  H.check('未知平台 → null（不抛错）', PL.normalizePlatform('douyin'), null);
  H.check('空串 → null', PL.normalizePlatform(''), null);
  H.check('null → null', PL.normalizePlatform(null), null);

  H.check('支持三个平台', PL.supportedPlatformIds().join(','), 'wechat,xhs,x');
  H.check('公众号标题上限 64', PL.getPlatform('wechat').titleLimit, 64);
  H.check('公众号正文吃 HTML', PL.getPlatform('wechat').bodyMode, 'html');
  H.check('公众号无上限', PL.getPlatform('wechat').textLimit, null);
  H.check('公众号不接话题', PL.getPlatform('wechat').topicMode, null);
  H.check('小红书标题上限 20', PL.getPlatform('xhs').titleLimit, 20);
  H.check('小红书正文纯文本', PL.getPlatform('xhs').bodyMode, 'plainText');
  H.check('小红书正文上限 1000', PL.getPlatform('xhs').textLimit, 1000);
  H.check('小红书图片上限 18', PL.getPlatform('xhs').imageLimit, 18);
  H.check('小红书话题 inline', PL.getPlatform('xhs').topicMode, 'inline');
  H.check('X 没有标题字段', PL.getPlatform('x').titleLimit, 0);
  H.check('X 正文纯文本', PL.getPlatform('x').bodyMode, 'plainText');
  H.check('X 正文上限 280', PL.getPlatform('x').textLimit, 280);
  H.check('X 图片上限 4', PL.getPlatform('x').imageLimit, 4);
  H.check('小红书发布页 URL', PL.getPlatform('xhs').url,
    'https://creator.xiaohongshu.com/publish/publish?target=image');
  H.check('X 发布页 URL', PL.getPlatform('x').url, 'https://x.com/compose/post');
  H.check('平台表是冻结的（改不动）', (function () {
    try { PL.PLATFORM_TABLE[0].titleLimit = 999; } catch (e) { /* strict mode 抛错也算 */ }
    return PL.getPlatform('wechat').titleLimit;
  })(), 64);

  // ── 1b. 与插件那份「唯一事实源」逐条比对 ─────────────────────
  //
  // 镜像会漂移的代价是「CLI 说支持 X、插件说不支持」——用户以为发出去了，
  // 插件把稿件退回来。所以这里把三处（skill 镜像 / 插件事实源 / popup 镜像）
  // 逐条钉死。
  console.log('--- 平台契约跨文件锁定 ---');
  H.check('skill 镜像的平台集合 = 插件事实源',
    PL.PLATFORM_TABLE.map(function (p) { return p.id; }).join(','),
    ADAPTERS.PLATFORM_TABLE.map(function (p) { return p.id; }).join(','));
  for (const p of ADAPTERS.PLATFORM_TABLE) {
    const mine = PL.getPlatform(p.id);
    H.check('平台 ' + p.id + ' 标签一致', mine.label, p.label);
    H.check('平台 ' + p.id + ' URL 一致', mine.url, p.url);
    H.check('平台 ' + p.id + ' 标题上限一致', mine.titleLimit, p.titleLimit);
    H.check('平台 ' + p.id + ' 正文模式一致', mine.bodyMode, p.bodyMode);
    H.check('平台 ' + p.id + ' 正文上限一致', mine.textLimit, p.textLimit);
    H.check('平台 ' + p.id + ' 图片上限一致', mine.imageLimit, p.imageLimit);
    H.check('平台 ' + p.id + ' 话题形态一致', mine.topicMode, p.topicMode);
    H.check('平台 ' + p.id + ' 要 token 一致', mine.urlNeedsToken, p.urlNeedsToken);
  }
  H.check('skill 镜像的别名表 = 插件事实源',
    JSON.stringify(PL.PLATFORM_ALIASES), JSON.stringify(ADAPTERS.PLATFORM_ALIASES));
  // Phase 2a 允许进 payload 的 kind 域：skill 侧那份（publish.js 的 PAYLOAD_KINDS，
  // CLI 预检靠它判「这个控件的值收不收敛」）与插件那份必须同域。两边各自加一个
  // kind 而没人同步，表现是「CLI 放过、插件拒收」或反过来。
  H.check('PAYLOAD_KINDS 与插件事实源同域',
    PUB.PAYLOAD_KINDS.join(','), ADAPTERS.PAYLOAD_KINDS.join(','));

  // ── 1d. 控件表：skill 镜像与插件事实源逐字一致 ─────────
  //
  // 设计 docs/CONTROLS_ENVELOPE.md §3.4：skill 那份镜像**要带整个 controls 映射**
  // （CLI 做「这个平台认不认这个控件」预检的唯一依据）。映射没有「两侧该不一样」的
  // 字段，所以整表 JSON 比就够；逐字段比反而会漏掉某一侧多出来的键。
  //
  // 注意这里**不替换上面任何一条断言**，只追加（设计 §七）。
  console.log('--- 控件表跨文件锁定 ---');
  {
    const countIn = (t) => t.reduce((n, p) => n + Object.keys(p.controls || {}).length, 0);
    H.check('skill 镜像的控件总数 = 插件事实源（49）',
      countIn(PL.PLATFORM_TABLE), countIn(ADAPTERS.PLATFORM_TABLE));
    H.check('skill 镜像的控件总数 = 49（设计 §3.5：29 + 10 + 10）',
      countIn(PL.PLATFORM_TABLE), 49);
    for (const p of ADAPTERS.PLATFORM_TABLE) {
      H.check('控件表 ' + p.id + ' 与事实源逐字一致',
        JSON.stringify(PL.getPlatform(p.id).controls),
        JSON.stringify(p.controls));
    }
    // evidence 指针可解析（设计 §3.2 的可锁版本）。走**镜像**那一侧：跨文件锁
    // 哪天被改松了，镜像里的指针仍然要指得动。逐条强校验（章节正文 + 行号 +
    // 页面原文）在 tests/t_platform_adapters.js，这里只做格式 / 存在性。
    for (const p of PL.PLATFORM_TABLE) {
      for (const [id, d] of Object.entries(p.controls || {})) {
        H.checkTrue('控件 ' + id + ' 的 kind 合法', ADAPTERS.CONTROL_KINDS.includes(d.kind));
        H.checkTrue('控件 ' + id + ' 的 safety 合法', ADAPTERS.CONTROL_SAFETIES.includes(d.safety));
        H.check('控件 ' + id + ' 不是 PUBLISH', d.safety === 'PUBLISH', false);
        H.check('控件 ' + id + ' 的 impl === false', d.impl, false);
        const m = /^(docs\/[^\s]+)\s+(§[^\s]+)/.exec(d.evidence || '');
        H.checkTrue('控件 ' + id + ' 的 evidence 格式合法', !!m);
        if (!m) continue;
        H.checkTrue('控件 ' + id + ' 指向的文档存在', fs.existsSync(path.join(ROOT, m[1])));
        H.checkContains('控件 ' + id + ' 指向的章节存在',
          fs.readFileSync(path.join(ROOT, m[1]), 'utf8'), m[2]);
      }
    }
  }

  // popup 里那份只读镜像（popup.js 顶部）。
  const popupSrc = fs.readFileSync(path.join(ROOT, 'plugin', 'popup', 'popup.js'), 'utf8');
  const popupPlatforms = [];
  const pRe = /\{\s*id:\s*'([a-z]+)',\s*label:\s*'([^']+)',\s*short:\s*'([^']+)',\s*url:\s*(null|'[^']+')\s*\}/g;
  let pm;
  while ((pm = pRe.exec(popupSrc)) !== null) {
    popupPlatforms.push({
      id: pm[1],
      label: pm[2],
      url: pm[4] === 'null' ? null : pm[4].replace(/'/g, '')
    });
  }
  H.check('popup 镜像的平台数 = 3', popupPlatforms.length, 3);
  for (const p of ADAPTERS.PLATFORM_TABLE) {
    const row = popupPlatforms.find(function (x) { return x.id === p.id; });
    H.checkTrue('popup 镜像有平台 ' + p.id, !!row);
    if (!row) continue;
    H.check('popup 镜像 ' + p.id + ' 标签一致', row.label, p.label);
    H.check('popup 镜像 ' + p.id + ' URL 一致', row.url, p.url);
  }

  // ── 1c. shared push 的平台白名单保持 wechat/xhs ────────────
  //
  // lib/shared/push.js 是 spool 投递的共享实现（与 mpdesign 的 layout push 同源），
  // 它的 SUPPORTED_PLATFORMS 保持 wechat/xhs；pubkit 的三平台发布由
  // lib/platforms.js 与 publish 负责，**不靠扩这个白名单**。
  H.check('shared push 的 SUPPORTED_PLATFORMS 仍是 wechat/xhs',
    PUSH.SUPPORTED_PLATFORMS.join(','), 'wechat,xhs');

  // ── 2. payload 组装 ──────────────────────────────────────────
  console.log('--- payload 组装 ---');
  {
    const dir = tmpDir('payload');
    const built = PUB.buildPublishPayload(
      page('<section data-block="1"><p>正文甲</p></section>'),
      { platform: 'wechat', spoolDir: dir, id: 'FIX-ID', now: Date.parse('2026-11-14T00:00:00Z') }
    );
    const p = built.payload;
    H.check('version = 2', p.version, 2);
    H.check('platform = wechat', p.platform, 'wechat');
    H.check('id 可注入', p.id, 'FIX-ID');
    H.check('标题取自 h1', p.title, '标题甲');
    H.check('正文只取 pv-body 内的', p.html.indexOf('pv-body'), -1);
    H.checkContains('正文保留内容', p.html, '正文甲');
    H.check('cover 缺省 null', p.cover, null);
    H.check('tags 缺省 []', JSON.stringify(p.tags), '[]');
    H.check('createdAt 是 ISO', p.createdAt, '2026-11-14T00:00:00.000Z');
    H.check('不传 targetBrowser 时整个键不出现', 'targetBrowser' in p, false);
    H.check('payload 字段序 = 协议序', Object.keys(p).join(','),
      'version,platform,id,title,html,cover,images,tags,createdAt');
    const last = built.files[built.files.length - 1];
    H.check('spool 文件名 = <id>-<platform>.json', path.basename(last.path), 'FIX-ID-wechat.json');
  }

  {
    // 平台归一进 payload
    const dir = tmpDir('payload-alias');
    const built = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: '小红书', spoolDir: dir, id: 'ID2', now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.check('别名归一进 payload', built.payload.platform, 'xhs');
    H.check('文件名跟着归一后的平台', path.basename(built.files[built.files.length - 1].path), 'ID2-xhs.json');
  }

  {
    // 未知平台：报错，不降级成 wechat
    let msg = '';
    try {
      PUB.buildPublishPayload(page('<p>甲</p>'), { platform: 'douyin', spoolDir: tmpDir('bad') });
    } catch (e) { msg = String(e && e.message); }
    H.checkContains('未知平台报错', msg, 'platform 只支持 wechat / xhs / x');
  }

  {
    // 显式标题优先于 h1
    const dir = tmpDir('payload-title');
    const built = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'wechat', title: '  显式标题  ', spoolDir: dir, id: 'ID3',
      now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.check('显式标题优先且去空白', built.payload.title, '显式标题');
  }

  {
    // 取不到标题 → 报错（wechat / xhs）
    let msg = '';
    try {
      PUB.buildPublishPayload('<p>没有标题</p>', { platform: 'wechat', spoolDir: tmpDir('no-title') });
    } catch (e) { msg = String(e && e.message); }
    H.checkContains('取不到标题报错', msg, '取不到文章标题');
  }

  {
    // X 没有标题字段：标题为空是合法的，不报错
    const dir = tmpDir('x-no-title');
    const built = PUB.buildPublishPayload('<p>只有正文</p>', {
      platform: 'x', spoolDir: dir, id: 'ID4', now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.check('X 无标题也不报错', built.payload.platform, 'x');
    H.check('X 的 title 为空串', built.payload.title, '');
    H.checkContains('X 的正文照常', built.payload.html, '只有正文');
  }

  {
    // X + 显式标题：标题进 payload（插件侧会折进正文首行）
    const dir = tmpDir('x-title');
    const built = PUB.buildPublishPayload('<p>只有正文</p>', {
      platform: 'x', title: 'X 标题', spoolDir: dir, id: 'ID5',
      now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.check('X 的显式标题进 payload', built.payload.title, 'X 标题');
  }

  {
    // 封面归一
    const dir = tmpDir('cover');
    const b1 = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'wechat', cover: 'https://example.com/c.png', spoolDir: dir, id: 'ID6',
      now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.check('http(s) 封面记成 url', JSON.stringify(b1.payload.cover),
      '{"url":"https://example.com/c.png"}');
    const b2 = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'wechat', cover: 'cover.png', spoolDir: dir, id: 'ID7',
      now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.checkTrue('本地封面记成绝对路径', path.isAbsolute(b2.payload.cover.path));
    H.check('封面键只有 path', Object.keys(b2.payload.cover).join(','), 'path');
  }

  {
    // 话题归一：去 # / 去重 / 保序
    const dir = tmpDir('tags');
    const built = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'xhs', tags: '#效率, 工具 ,效率', spoolDir: dir, id: 'ID8',
      now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.check('话题去 # 去重保序', JSON.stringify(built.payload.tags), '["效率","工具"]');
  }

  {
    // targetBrowser：传了才有键
    const dir = tmpDir('browser');
    const built = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'wechat', targetBrowser: 'ZigZag', spoolDir: dir, id: 'ID9',
      now: Date.parse('2026-11-14T00:00:00Z')
    });
    H.check('targetBrowser 归一成 slug', built.payload.targetBrowser, 'zigzag');
    H.check('targetBrowser 在 payload 里', 'targetBrowser' in built.payload, true);
    let msg = '';
    try {
      PUB.buildPublishPayload(page('<p>甲</p>'), {
        platform: 'wechat', targetBrowser: 'firefox', spoolDir: dir
      });
    } catch (e) { msg = String(e && e.message); }
    H.checkContains('浏览器 id 不认识时报错', msg, '只支持这些浏览器 id');
  }

  {
    // 超限只提示不截断
    const dir = tmpDir('limits');
    const long = '字'.repeat(1200);
    const built = PUB.buildPublishPayload(page('<p>' + long + '</p>'), {
      platform: 'xhs', spoolDir: dir, id: 'ID10', now: Date.parse('2026-11-14T00:00:00Z')
    });
    const notes = PUB.checkLimits('xhs', built.payload);
    H.check('超限给出提示', notes.length > 0, true);
    H.checkContains('提示里说了上限', notes.join('|'), '1000');
    H.check('正文没被截断', built.payload.html.indexOf(long) >= 0, true);
  }

  {
    // 控件信封（设计 docs/CONTROLS_ENVELOPE.md §2.1 / §2.3）。
    // **本设计唯一一次触碰「字段序即文档序」**：不带控件时期望序与今天逐字相同
    // （上面那条 `version,…,tags,createdAt` 断言仍然绿），带了控件时 controls
    // 落在 tags 之后、createdAt 之前——createdAt 一直扮演收尾字段，可选扩展挂在
    // 它之前，收尾地位才保得住。
    const dir = tmpDir('payload-controls');
    const built = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'xhs', spoolDir: dir, id: 'ID-CTL',
      now: Date.parse('2026-11-14T00:00:00Z'),
      controls: {
        schedule: { kind: 'datetime', value: '2026-11-20T20:00:00+08:00' },
        comment_scope: { kind: 'select', value: '仅粉丝可评论' }
      }
    });
    const p = built.payload;
    H.check('带控件时 controls 在 tags 后 createdAt 前',
      Object.keys(p).join(','),
      'version,platform,id,title,html,cover,images,tags,controls,createdAt');
    H.check('controls 值原样进 payload', JSON.stringify(p.controls),
      '{"schedule":{"kind":"datetime","value":"2026-11-20T20:00:00+08:00"},'
      + '"comment_scope":{"kind":"select","value":"仅粉丝可评论"}}');
    // 条目只有 kind + value：safety 与 confirm 都不进 payload（设计 §2.2 / §4.2）
    H.check('条目只有 kind + value（没有 safety / confirm）',
      Object.keys(p.controls.schedule).join(','), 'kind,value');
    // 空 controls → 整个键不出现（targetBrowser 的同一个先例）
    const empty = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'xhs', spoolDir: dir, id: 'ID-CTL-EMPTY',
      now: Date.parse('2026-11-14T00:00:00Z'), controls: {}
    });
    H.check('controls: {} 时整个键不出现', 'controls' in empty.payload, false);
    H.check('controls: {} 时字段序与今天逐字相同',
      Object.keys(empty.payload).join(','),
      'version,platform,id,title,html,cover,images,tags,createdAt');
    const undef = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'xhs', spoolDir: dir, id: 'ID-CTL-UNDEF',
      now: Date.parse('2026-11-14T00:00:00Z'), controls: undefined
    });
    H.check('controls: undefined 时整个键不出现', 'controls' in undef.payload, false);
    // 与 targetBrowser 同时在场：两个可选键各按各的先例落
    const both = PUB.buildPublishPayload(page('<p>甲</p>'), {
      platform: 'wechat', targetBrowser: 'zigzag', spoolDir: dir, id: 'ID-CTL-BOTH',
      now: Date.parse('2026-11-14T00:00:00Z'),
      controls: { original: { kind: 'toggle', value: true } }
    });
    H.check('controls 与 targetBrowser 同时在场时的键序',
      Object.keys(both.payload).join(','),
      'version,platform,targetBrowser,id,title,html,cover,images,tags,controls,createdAt');
    // 形状错了要报错，不静默丢
    let msg = '';
    try {
      PUB.buildPublishPayload(page('<p>甲</p>'), {
        platform: 'xhs', spoolDir: dir, id: 'ID-CTL-BAD', controls: 'schedule=20:00'
      });
    } catch (e) { msg = String(e && e.message); }
    H.checkContains('controls 形状错了报错（不静默丢）', msg, 'controls 必须是');
    // 落盘：控件跟着 spool JSON 一起写出去，键序不变
    PUB.writePublishFiles(built.files);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'ID-CTL-xhs.json'), 'utf8'));
    H.check('落盘的 controls 与 payload 一致',
      JSON.stringify(onDisk.controls), JSON.stringify(p.controls));
    H.check('落盘 JSON 的键序带着 controls',
      Object.keys(onDisk).join(','),
      'version,platform,id,title,html,cover,images,tags,controls,createdAt');
    // normalizeControlsOpt 单测（落盘决策那一个小函数）
    H.check('normalizeControlsOpt: null → null', PUB.normalizeControlsOpt(null), null);
    H.check('normalizeControlsOpt: 空对象 → null', PUB.normalizeControlsOpt({}), null);
    H.check('normalizeControlsOpt: 非空原样返回',
      JSON.stringify(PUB.normalizeControlsOpt({ a: { kind: 'toggle', value: true } })),
      '{"a":{"kind":"toggle","value":true}}');
    H.checkContains('normalizeControlsOpt: 数组抛错',
      (() => { try { PUB.normalizeControlsOpt([]); } catch (e) { return String(e && e.message); } })(),
      'controls 必须是');
  }

  // ── 2b. 平台来源：旗标 > spec.platform > 产物页 meta > wechat ──
  //
  // 产物页自带平台标记（renderPage 在 <head> 写 <meta name="pubkit-platform">），
  // publish 读它而不是猜——AI 生成小红书稿时忘了带 --platform，meta 说得清。
  // 但 meta 写错值要**报错**：静默降级成 wechat 等于把稿投到错误的平台，
  // 而用户以为他声明过了。
  console.log('--- 平台来源（meta） ---');
  {
    const dir = tmpDir('platform-meta');
    const withMeta = (id) => '<!DOCTYPE html><html><head><title>预览</title>'
      + (id ? '<meta name="pubkit-platform" content="' + id + '">' : '')
      + '</head><body><h1>标题甲</h1><!--pv-body--><p>正文甲</p><!--/pv-body--></body></html>';
    const platOf = (html, opts) => PUB.buildPublishPayload(html,
      Object.assign({ spoolDir: dir, id: 'FIX-META' }, opts)).payload.platform;

    H.check('meta: 没 meta → 缺省 wechat', platOf(withMeta('')), 'wechat');
    H.check('meta: 声明 xhs → 跟着变', platOf(withMeta('xhs')), 'xhs');
    H.check('meta: 声明 x → 跟着变', platOf(withMeta('x')), 'x');
    H.check('meta: 别名也认（小红书 → xhs）', platOf(withMeta('小红书')), 'xhs');
    H.check('meta: 显式 platform 压过 meta',
      platOf(withMeta('xhs'), { platform: 'wechat' }), 'wechat');
    // CLI 的 pick() 把 spec.platform 当 opts.platform 传进来，所以这一条就是
    // 「spec.platform 压过产物页 meta」。
    H.check('meta: spec.platform 压过 meta',
      platOf(withMeta('wechat'), { platform: 'xhs' }), 'xhs');

    const files = PUB.buildPublishPayload(withMeta('x'), { spoolDir: dir, id: 'FIX-META' }).files;
    H.check('meta: 落盘文件名跟着目标平台',
      path.basename(files[files.length - 1].path), 'FIX-META-x.json');

    // 写错平台 → 报错，不降级
    let msg = '';
    try { PUB.buildPublishPayload(withMeta('douyin'), { spoolDir: dir }); } catch (e) { msg = e.message; }
    H.checkContains('meta: 非法平台报错（不静默降级）', msg, 'platform 只支持 wechat / xhs / x');

    // 上限核对用的也是目标平台（checkLimits 是全仓唯一一处上限检查，
    // 渲染层不抄第二张平台上限表）
    const long = new Array(1200).join('字');
    const notes = PUB.checkLimits('xhs', { title: '标题', html: '<p>' + long + '</p>', images: [] });
    H.checkContains('meta: 目标平台的上限核对照样跑', notes.join('|'), '小红书');
  }

  // ── 3. 原子写 ────────────────────────────────────────────────
  console.log('--- 原子写 ---');
  {
    const dir = tmpDir('write');
    const html = page('<section data-block="1"><p>正文</p><img src="data:image/png;base64,' + PNG_B64 + '"></section>');
    const built = PUB.buildPublishPayload(html, {
      platform: 'xhs', spoolDir: dir, id: 'WRITE-ID', now: Date.parse('2026-11-14T00:00:00Z')
    });
    const written = PUB.writePublishFiles(built.files);

    H.check('落盘清单最后一条是 spool JSON', path.basename(written[written.length - 1]),
      'WRITE-ID-xhs.json');
    H.checkTrue('spool JSON 存在', fs.existsSync(path.join(dir, 'WRITE-ID-xhs.json')));
    H.check('没有留下 .tmp 文件', fs.readdirSync(dir).filter(function (n) {
      return /\.tmp$/.test(n);
    }).length, 0);
    H.checkTrue('资产落盘了', fs.existsSync(path.join(dir, 'assets', 'WRITE-ID', '1.png')));

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'WRITE-ID-xhs.json'), 'utf8'));
    H.check('落盘内容 = payload', onDisk.html, built.payload.html);
    H.check('落盘平台 = xhs', onDisk.platform, 'xhs');
    H.check('传输层零 Base64（正文里没有 data:）', onDisk.html.indexOf('base64') >= 0, false);
    H.check('图片清单记的是落盘后的绝对路径', onDisk.images.length, 1);
    H.checkTrue('图片清单是绝对路径', path.isAbsolute(onDisk.images[0].path));
    H.check('正文里的 src 已改写成绝对路径',
      onDisk.html.indexOf(path.join(dir, 'assets', 'WRITE-ID', '1.png').split(path.sep).join('/')) >= 0, true);
  }

  // ── 4. CLI 行为 ───────────────────────────────────────────────
  console.log('--- CLI ---');
  {
    const dir = tmpDir('cli-publish');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<section data-block="1"><p>正文甲</p></section>'), 'utf8');
    const r = runCli(['publish', file, '--platform', 'xhs', '--spool-dir', dir, '--json']);
    H.check('publish 退出码 0', r.code, 0);
    let out = null;
    try { out = JSON.parse(r.out); } catch (e) { /* 留给下面的断言 */ }
    H.checkTrue('publish --json 输出可解析', !!out);
    if (out) {
      H.check('publish 平台', out.platform, 'xhs');
      H.check('publish 平台中文名', out.platformLabel, '小红书');
      H.checkTrue('publish 产物路径存在', fs.existsSync(out.file));
      H.check('publish 产物名带平台', /-xhs\.json$/.test(out.file), true);
    }
    H.check('publish 打印了产物路径', r.out.indexOf(path.basename(dir)) >= 0, true);
  }

  {
    // status：列出待投递稿件
    const dir = tmpDir('cli-status');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>正文甲</p>'), 'utf8');
    runCli(['publish', file, '--platform', 'xhs', '--spool-dir', dir]);
    const r = runCli(['status', '--spool-dir', dir, '--json']);
    H.check('status 退出码 0', r.code, 0);
    let out = null;
    try { out = JSON.parse(r.out); } catch (e) { /* 断言 */ }
    H.checkTrue('status --json 可解析', !!out);
    if (out) {
      H.check('status 列出 1 篇待投递', out.pending.length, 1);
      H.check('status 报出平台', out.pending[0].platform, 'xhs');
      H.check('status 报出标题', out.pending[0].title, '标题甲');
    }
  }

  {
    // doctor：只读检查
    const dir = tmpDir('cli-doctor');
    const r = runCli(['doctor', '--spool-dir', dir, '--json']);
    let out = null;
    try { out = JSON.parse(r.out); } catch (e) { /* 断言 */ }
    H.checkTrue('doctor --json 可解析', !!out);
    if (out) {
      H.check('doctor 报 spool 目录', out.spool.path, dir);
      H.check('doctor 报宿主探测结果', typeof out.host.registered, 'object');
      H.check('doctor 不改注册（只报告 hostRegistered）',
        Object.prototype.hasOwnProperty.call(out.host, 'registered'), true);
    }
    // 目录不存在时 doctor 不该把它当成致命错误（publish 时会自动建）
    H.check('doctor 对不存在的目录退出码 0 或 1（不崩）', [0, 1].indexOf(r.code) >= 0, true);
  }

  {
    // 用法错误 → 退出码 1
    const r = runCli(['publish', '--platform']);
    H.check('旗标缺值 → 退出码 1', r.code, 1);
    H.checkContains('旗标缺值有可读提示', r.err, '缺少取值');
  }

  {
    // 未知平台 → 退出码 1
    const dir = tmpDir('cli-bad-platform');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const r = runCli(['publish', file, '--platform', 'douyin', '--spool-dir', dir]);
    H.check('未知平台 → 退出码 1', r.code, 1);
    H.checkContains('未知平台提示可读', r.err, 'platform 只支持');
  }

  {
    // 稿件级错误 → 退出码 2
    const dir = tmpDir('cli-no-title');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, '<p>没有标题</p>', 'utf8');
    const r = runCli(['publish', file, '--platform', 'wechat', '--spool-dir', dir]);
    H.check('取不到标题 → 退出码 2', r.code, 2);
    H.checkContains('取不到标题提示可读', r.err, '取不到文章标题');
  }

  {
    // 读不到文件 → 退出码 2
    const r = runCli(['publish', path.join(TMP, '不存在.html'), '--platform', 'wechat']);
    H.check('读不到文件 → 退出码 2', r.code, 2);
  }

  {
    // spec 形态
    const dir = tmpDir('cli-spec');
    const spec = path.join(dir, 'spec.json');
    fs.writeFileSync(spec, JSON.stringify({
      platform: 'x',
      title: 'Spec 标题',
      html: '<p>Spec 正文</p>',
      tags: ['效率']
    }), 'utf8');
    const r = runCli(['publish', '--spec', spec, '--spool-dir', dir, '--json']);
    H.check('spec 投递退出码 0', r.code, 0);
    let out = null;
    try { out = JSON.parse(r.out); } catch (e) { /* 断言 */ }
    if (out) {
      H.check('spec 里的平台生效', out.platform, 'x');
      H.check('spec 里的标题生效', out.title, 'Spec 标题');
      H.check('spec 里的标签生效', JSON.stringify(out.tags), '["效率"]');
    }
  }

  {
    // spec 里的 platform 被命令行覆盖
    const dir = tmpDir('cli-spec-override');
    const spec = path.join(dir, 'spec.json');
    fs.writeFileSync(spec, JSON.stringify({
      platform: 'x', title: 'T', html: '<p>甲</p>'
    }), 'utf8');
    const r = runCli(['publish', '--spec', spec, '--platform', 'xhs', '--spool-dir', dir, '--json']);
    let out = null;
    try { out = JSON.parse(r.out); } catch (e) { /* 断言 */ }
    if (out) H.check('命令行平台覆盖 spec', out.platform, 'xhs');
  }

  {
    // spec 缺 html 与 file → 报错
    const dir = tmpDir('cli-spec-bad');
    const spec = path.join(dir, 'spec.json');
    fs.writeFileSync(spec, JSON.stringify({ title: 'T' }), 'utf8');
    const r = runCli(['publish', '--spec', spec, '--spool-dir', dir]);
    H.check('spec 缺正文 → 退出码 2', r.code, 2);
    H.checkContains('spec 缺正文提示可读', r.err, '既没有 html 也没有 file');
  }

  {
    // spool 目录口径：status / doctor 用的是同一个目录
    const dir = tmpDir('cli-spool-dir');
    H.check('spool 目录与旗标一致', SP.spoolDir(dir), dir);
    H.check('spool 目录是绝对路径', path.isAbsolute(SP.spoolDir(dir)), true);
  }

  // ── 4b. --set / --confirm-risky / controls（Phase 2a CLI 侧）───
  //
  // 设计 docs/CONTROLS_ENVELOPE.md §5.1 / §5.4 / §4.2 门① / §6.2 / §6.3。
  // 这里只锁 CLI 这一侧：面板那道闸（承重墙）在 t_platform_content.js。
  console.log('--- CLI 控件（--set / --confirm-risky / controls）---');
  const cli = require(CLI);
  {
    // parseArgs 的 push 模型（进程内测：好路径不碰 process.exit）。
    const a = cli.parseArgs(['publish', 'a.html', '--platform', 'xhs',
      '--set', 'schedule=2026-11-20T20:00:00+08:00',
      '--set', 'comment_scope=仅粉丝可评论',
      '--confirm-risky', 'schedule', '--json']);
    H.check('位置参数照旧进 _', JSON.stringify(a._), '["publish","a.html"]');
    H.check('--set 单条进 setList', JSON.stringify(a.setList[0]),
      '{"key":"schedule","value":"2026-11-20T20:00:00+08:00"}');
    H.check('--set 多条按出现序进 setList', a.setList.length, 2);
    H.check('--set 第二条', JSON.stringify(a.setList[1]),
      '{"key":"comment_scope","value":"仅粉丝可评论"}');
    H.check('--confirm-risky 取一个值、进 confirmList', JSON.stringify(a.confirmList), '["schedule"]');
    H.check('--json 仍是布尔旗标', a.json, true);
    // 同键两次：parseArgs 两条都留着，「后者赢」在合并层判（resolveControls）
    const b = cli.parseArgs(['publish', '--set', 'k=1', '--set', 'k=2']);
    H.check('--set 同键两次都进 setList', b.setList.length, 2);
    // 按**第一个** = 切：text 类控件的值完全可能含 =
    const c = cli.parseArgs(['publish', '--set', 'comment_scope=a=b']);
    H.check('--set 按第一个 = 切键', c.setList[0].key, 'comment_scope');
    H.check('--set 按第一个 = 切值（值里含 =）', c.setList[0].value, 'a=b');
    // --set=k=v 的等号形式
    const d = cli.parseArgs(['publish', '--set=schedule=2026-11-20T20:00:00+08:00',
      '--confirm-risky=schedule']);
    H.check('--set=k=v 形式也认', d.setList.length, 1);
    H.check('--set=k=v 的键', d.setList[0].key, 'schedule');
    H.check('--confirm-risky=<id> 形式也认', JSON.stringify(d.confirmList), '["schedule"]');
    // 位置参数与未知旗标的分辨只看 -- 前缀：带 = 但不带 -- 的照旧是位置参数
    const e = cli.parseArgs(['publish', 'a=b.html', '--platform', 'x']);
    H.check('带 = 的位置参数不被当成旗标', JSON.stringify(e._), '["publish","a=b.html"]');
    H.check('带 = 的位置参数不产生 setList', e.setList.length, 0);
    // 键去空白（`--set " comment_scope = x"` 这种多打了空格的照样对得上表）；
    // 值原样留着，按 kind 收窄时各归各（select 的选项文案要对页面上那个字符串）。
    const g = cli.parseArgs(['publish', '--set', ' comment_scope = 仅粉丝可评论 ']);
    H.check('--set 的键去空白', g.setList[0].key, 'comment_scope');
    H.check('--set 的值原样留着', g.setList[0].value, ' 仅粉丝可评论 ');
    const h = cli.parseArgs(['publish', '--help']);
    H.check('--help 仍是布尔旗标', h.help, true);
  }

  {
    // 未知旗标一律拒绝（设计 §5.1 第 3 条要修的现存缺陷，今天两条路都是 0/误导）。
    const dir = tmpDir('cli-unknown-flag');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const r1 = runCli(['publish', file, '--schedual', '20:00', '--spool-dir', dir]);
    H.check('拼错旗标（旗标在后）→ 退出码非 0', r1.code !== 0, true);
    H.checkContains('拼错旗标说明它不是合法旗标', r1.err, '不是合法旗标');
    const r2 = runCli(['publish', '--schedual', '20:00', file, '--spool-dir', dir]);
    H.check('拼错旗标（旗标在前）→ 退出码非 0', r2.code !== 0, true);
    H.checkContains('旗标在前时同样拒绝', r2.err, '不是合法旗标');
    // 用户举的另一个实例：不叫 --schedual 也一样静默丢过
    const r3 = runCli(['publish', file, '--location', '北京', '--spool-dir', dir]);
    H.check('未知旗标 --location → 退出码非 0', r3.code !== 0, true);
    H.checkContains('未知旗标列出全部合法旗标', r3.err, '--platform');
    H.checkContains('未知旗标提示里有 --set', r3.err, '--set');
    H.checkContains('未知旗标提示里说了位置参数不要加 --', r3.err, '不要加 -- 前缀');
    // 拒绝归拒绝，别把位置参数一起误伤
    const eq = path.join(dir, 'a=b.html');
    fs.writeFileSync(eq, page('<p>甲</p>'), 'utf8');
    const r4 = runCli(['publish', eq, '--platform', 'xhs', '--spool-dir', dir, '--json']);
    H.check('文件名带 = 的位置参数照旧投得出去', r4.code, 0);
    // 未知命令仍走老路（这句提示不该被新的旗标闸吃掉）
    const r5 = runCli(['frobnicate']);
    H.check('未知命令 → 退出码 1', r5.code, 1);
    H.checkContains('未知命令提示可读', r5.err, '未知命令');
  }

  {
    // --set 缺 =
    const dir = tmpDir('cli-set-no-eq');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const r = runCli(['publish', file, '--platform', 'xhs', '--set', 'comment_scope', '--spool-dir', dir]);
    H.check('--set 缺 = → 退出码 1', r.code, 1);
    H.checkContains('--set 缺 = 提示 key=value', r.err, 'key=value');
  }

  {
    // 未知控件键 → 退出码 1 + 列出该平台全部合法键（CLI 预检的唯一依据：
    // skill/pubkit/lib/platforms.js 的控件表镜像）。
    const dir = tmpDir('cli-set-unknown-key');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const r = runCli(['publish', file, '--platform', 'xhs', '--set', 'location=北京', '--spool-dir', dir]);
    H.check('未知控件键 → 退出码 1', r.code, 1);
    H.checkContains('未知控件键说「不在支持清单里」', r.err, '控件 location 不在小红书的支持清单里');
    H.checkContains('未知控件键列出合法键', r.err, 'comment_scope');
    H.checkContains('未知控件键指向 controls 子命令', r.err, 'cli.js controls');
    // 「值里含 =」的键同样按第一个 = 切，不会被当成未知键
    const ok = runCli(['publish', file, '--platform', 'xhs', '--set', 'comment_scope=a=b',
      '--spool-dir', dir, '--json']);
    H.check('select 的值里含 = 照旧收', ok.code, 0);
    if (ok.code === 0) {
      const o = JSON.parse(ok.out);
      H.check('值里含 = 原样进 payload', o.controls.comment_scope.value, 'a=b');
    }
  }

  {
    // 控件预检的平台来源与 buildPublishPayload 同一条链：产物页 meta 声明 xhs
    // 而命令行没带 --platform 时，预检必须查**小红书**那张表。
    // comment_scope 是小红书独有（公众号那张表里没有它）——拿公众号的表去查，
    // 会得到「不在微信公众号的支持清单里」这种张冠李戴的报错。
    const dir = tmpDir('cli-meta-platform');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file,
      '<!DOCTYPE html><html><head><title>预览</title>'
      + '<meta name="pubkit-platform" content="xhs"></head><body>'
      + '<h1>标题甲</h1><!--pv-body--><p>甲</p><!--/pv-body--></body></html>', 'utf8');
    const r = runCli(['publish', file, '--set', 'comment_scope=所有人可评论',
      '--spool-dir', dir, '--json']);
    H.check('meta: CLI 控件预检按产物页声明的平台查表', r.code, 0);
    if (r.code === 0) {
      const o = JSON.parse(r.out);
      H.check('meta: 目标平台就是 meta 声明的那个', o.platform, 'xhs');
      H.check('meta: 落盘文件名带 -xhs',
        path.basename(o.file), o.id + '-xhs.json');
    }
    // 旗标仍然压过 meta（优先级链的顶端不变）
    const r2 = runCli(['publish', file, '--platform', 'wechat',
      '--set', 'comment_scope=所有人可评论', '--spool-dir', dir]);
    H.check('meta: 显式 --platform 压过 meta', r2.code, 1);
    H.checkContains('meta: 显式 wechat 时按公众号的表查', r2.err, '不在微信公众号的支持清单里');
  }

  {
    // schedule.confirm 是非法键：确认必须是另一个动作（设计 §5.1）。
    const dir = tmpDir('cli-set-confirm-key');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const r = runCli(['publish', file, '--platform', 'xhs', '--set', 'schedule.confirm=true',
      '--spool-dir', dir]);
    H.check('schedule.confirm → 退出码 1', r.code, 1);
    H.checkContains('schedule.confirm 指向 --confirm-risky', r.err, '--confirm-risky schedule');
    H.checkContains('schedule.confirm 说明确认是另一个动作', r.err, '另一个动作');
    // X 上的带前缀 id 同样处理
    const r2 = runCli(['publish', file, '--platform', 'x', '--set', 'x.schedule.confirm=true',
      '--spool-dir', dir]);
    H.checkContains('x.schedule.confirm 也指向 --confirm-risky', r2.err, '--confirm-risky x.schedule');
  }

  {
    // RISKY 闸（设计 §4.2 门①）：没确认 → 退 1，消息含 id + warn 原文 + 该加什么。
    const dir = tmpDir('cli-risky');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const r = runCli(['publish', file, '--platform', 'xhs',
      '--set', 'schedule=2026-11-20T20:00:00+08:00', '--spool-dir', dir]);
    H.check('RISKY 未确认 → 退出码 1', r.code, 1);
    H.checkContains('RISKY 消息列出控件 id', r.err, 'schedule');
    H.checkContains('RISKY 消息逐字带 warn 原文', r.err, '会让笔记在未来自动发出');
    H.checkContains('RISKY 消息说了后果类别', r.err, '让内容在未来自动发出');
    H.checkContains('RISKY 消息给出该加的旗标', r.err, '--confirm-risky schedule');
    H.checkContains('RISKY 消息声明这只是三道门之一', r.err, '三道门');
    H.check('RISKY 未确认时没有落盘', fs.readdirSync(dir).filter(function (n) {
      return /-xhs\.json$/.test(n);
    }).length, 0);
    // 确认后放行
    const ok = runCli(['publish', file, '--platform', 'xhs',
      '--set', 'schedule=2026-11-20T20:00:00+08:00', '--confirm-risky', 'schedule',
      '--spool-dir', dir, '--json']);
    H.check('RISKY 确认后放行', ok.code, 0);
    if (ok.code === 0) {
      const o = JSON.parse(ok.out);
      H.check('确认后控件落进 payload', JSON.stringify(o.controls),
        '{"schedule":{"kind":"datetime","value":"2026-11-20T20:00:00+08:00"}}');
      H.checkContains('放行后仍提醒面板那道闸才是承重墙',
        o.notes.join('|'), '预览卡上勾选');
      H.checkContains('放行后仍提醒旧扩展会忽略控件', o.notes.join('|'), '旧版扩展会忽略它们');
      // 落盘那份的键序：…,tags,controls,createdAt（协议 §二）
      const onDisk = JSON.parse(fs.readFileSync(o.file, 'utf8'));
      H.check('带控件的落盘键序',
        Object.keys(onDisk).join(','),
        'version,platform,id,title,html,cover,images,tags,controls,createdAt');
      // 条目只有 kind + value：safety 与 confirm 都不进 payload（设计 §2.2 / §4.2）
      H.check('落盘条目只有 kind + value',
        Object.keys(onDisk.controls.schedule).join(','), 'kind,value');
    }
    // spec 带来的 RISKY 控件同样过闸（闸的是 payload，不是「值从哪来」）
    const spec = path.join(dir, 'spec.json');
    fs.writeFileSync(spec, JSON.stringify({
      platform: 'xhs', title: 'T', html: '<p>甲</p>',
      controls: { schedule: { kind: 'datetime', value: '2026-11-20T20:00:00+08:00' } }
    }), 'utf8');
    const rs = runCli(['publish', '--spec', spec, '--spool-dir', dir]);
    H.check('spec 里的 RISKY 未确认 → 退出码 1', rs.code, 1);
    H.checkContains('spec 里的 RISKY 同样列出 warn', rs.err, '会让笔记在未来自动发出');
    const rs2 = runCli(['publish', '--spec', spec, '--confirm-risky', 'schedule',
      '--spool-dir', dir, '--json']);
    H.check('spec 里的 RISKY 确认后放行', rs2.code, 0);
    // --set 覆盖 spec 的同 id value（合并而非整体替换，设计 §5.3）
    const spec2 = path.join(dir, 'spec2.json');
    fs.writeFileSync(spec2, JSON.stringify({
      platform: 'xhs', title: 'T', html: '<p>甲</p>',
      controls: { comment_scope: { kind: 'select', value: '仅粉丝可评论' } }
    }), 'utf8');
    const rm = runCli(['publish', '--spec', spec2, '--set', 'comment_scope=所有人可评论',
      '--spool-dir', dir, '--json']);
    H.check('--set 覆盖 spec 的同 id value', rm.code, 0);
    if (rm.code === 0) {
      H.check('合并后 spec 的那个键被改值',
        JSON.parse(rm.out).controls.comment_scope.value, '所有人可评论');
    }
    // 同键两次 --set，后者赢（位置留在第一次出现处）
    const rw = runCli(['publish', file, '--platform', 'xhs',
      '--set', 'comment_scope=仅粉丝可评论', '--set', 'original=false',
      '--set', 'comment_scope=所有人可评论', '--spool-dir', dir, '--json']);
    H.check('同键两次 --set → 退出码 0', rw.code, 0);
    if (rw.code === 0) {
      H.check('同键两次 --set 后者赢',
        JSON.parse(rw.out).controls.comment_scope.value, '所有人可评论');
      H.check('后者赢但键序不抖（第一次出现的位置）',
        Object.keys(JSON.parse(rw.out).controls).join(','), 'comment_scope,original');
    }
    // --confirm-risky 给了非 RISKY / 不存在的 id：**警告，不报错**（见报告里的理由）
    const w1 = runCli(['publish', file, '--platform', 'xhs', '--set', 'original=false',
      '--confirm-risky', 'original', '--spool-dir', dir, '--json']);
    H.check('确认非 RISKY 控件 → 退 0（警告，不报错）', w1.code, 0);
    H.checkContains('确认非 RISKY 控件有警告', w1.err, '不需要确认');
    const w2 = runCli(['publish', file, '--platform', 'xhs', '--set', 'original=false',
      '--confirm-risky', 'nosuch', '--spool-dir', dir, '--json']);
    H.check('确认不存在的控件 → 退 0（警告，不报错）', w2.code, 0);
    H.checkContains('确认不存在的控件有警告', w2.err, '没有对应对象');
    H.checkContains('警告走 stderr（stdout 仍是纯 JSON）', w1.out.indexOf('[pubkit]'), -1);
    // --confirm-risky 缺值 → 退 1（不静默当成「确认全部」）
    const w3 = runCli(['publish', file, '--platform', 'xhs', '--confirm-risky', '--json']);
    H.check('--confirm-risky 缺值 → 退出码 1', w3.code, 1);
    H.checkContains('--confirm-risky 缺值有可读提示', w3.err, '缺少取值');
  }

  {
    // kind 与值类型不匹配（按控件 kind 校验，不是按用户猜的类型）。
    const dir = tmpDir('cli-kind');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const bad1 = runCli(['publish', file, '--platform', 'xhs',
      '--set', 'schedule=2026-11-20T20:00:00', '--confirm-risky', 'schedule', '--spool-dir', dir]);
    H.check('datetime 不带偏移 → 退出码 1', bad1.code, 1);
    H.checkContains('datetime 要求带偏移的 ISO-8601', bad1.err, 'ISO-8601');
    H.checkContains('datetime 报错给了例子', bad1.err, '2026-11-20T20:00:00+08:00');
    const bad2 = runCli(['publish', file, '--platform', 'xhs', '--set', 'original=yes',
      '--spool-dir', dir]);
    H.check('toggle 收 yes → 退出码 1', bad2.code, 1);
    H.checkContains('toggle 只认 true / false', bad2.err, 'true / false');
    H.checkContains('toggle 明说不认 1/0/yes/no', bad2.err, '不认 1 / 0 / yes / no');
    H.check('toggle 收 false → 退 0',
      runCli(['publish', file, '--platform', 'xhs', '--set', 'original=false',
        '--spool-dir', dir, '--json']).code, 0);
    const bad3 = runCli(['publish', file, '--platform', 'xhs', '--set', 'comment_scope=',
      '--spool-dir', dir]);
    H.check('select 空值 → 退出码 1', bad3.code, 1);
    H.checkContains('select 空值说要选项文案', bad3.err, '选项文案');
    const bad4 = runCli(['publish', file, '--platform', 'xhs', '--set', 'schedule=',
      '--confirm-risky', 'schedule', '--spool-dir', dir]);
    H.check('datetime 空值 → 退出码 1', bad4.code, 1);
    // kind '—'（没有值类型可言）不能进 payload
    const bad5 = runCli(['publish', file, '--platform', 'wechat', '--set', 'cover=cover.png',
      '--spool-dir', dir]);
    H.check('kind "—" → 退出码 1', bad5.code, 1);
    H.checkContains('kind "—" 说不能进 payload', bad5.err, '不能进 payload');
    // kind menu 同理（Phase 2a 只允许 toggle/select/datetime）
    const bad6 = runCli(['publish', file, '--platform', 'xhs', '--set', 'emoticons=微笑',
      '--spool-dir', dir]);
    H.check('kind menu → 退出码 1', bad6.code, 1);
    H.checkContains('kind menu 说不能进 payload', bad6.err, '不能进 payload');
    // UNKNOWN 级：kind 也是 '—'，报错里要点明「插件永不自动碰」
    const bad7 = runCli(['publish', file, '--platform', 'xhs', '--set', 'save_draft=x',
      '--spool-dir', dir]);
    H.check('UNKNOWN 控件 → 退出码 1', bad7.code, 1);
    H.checkContains('UNKNOWN 控件说语义未定、插件不碰', bad7.err, 'UNKNOWN');
    H.checkContains('UNKNOWN 控件点名 refused_unknown', bad7.err, 'refused_unknown');
  }

  {
    // 「平台不支持」与「支持但值不合法」必须是两种可区分的失败（设计 §六）。
    const dir = tmpDir('cli-unsupported-vs-invalid');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    const r1 = runCli(['publish', file, '--platform', 'xhs',
      '--set', 'x.schedule=2026-11-20T20:00:00+08:00', '--spool-dir', dir]);
    H.check('平台不支持 → 退出码 1', r1.code, 1);
    H.checkContains('平台不支持说「不在支持清单里」', r1.err, '不在小红书的支持清单里');
    H.checkNotContains('平台不支持时不说值不合法', r1.err, 'ISO-8601');
    const r2 = runCli(['publish', file, '--platform', 'xhs',
      '--set', 'schedule=20:00', '--confirm-risky', 'schedule', '--spool-dir', dir]);
    H.check('值不合法 → 退出码 1', r2.code, 1);
    H.checkContains('值不合法说了是 ISO-8601 的事', r2.err, 'ISO-8601');
    H.checkNotContains('值不合法时不说「不支持」', r2.err, '不在小红书的支持清单里');
    // 同名不同义的跨平台控件：X 的 schedule 设到小红书要被拒（设计 §3.5 的前缀理由）
    const r3 = runCli(['publish', file, '--platform', 'x',
      '--set', 'schedule=2026-11-20T20:00:00+08:00', '--spool-dir', dir]);
    H.check('小红书的 schedule 设到 X → 退出码 1', r3.code, 1);
    H.checkContains('X 的合法键里是 x.schedule', r3.err, 'x.schedule');
  }

  {
    // controls 发现性子命令（设计 §5.4）：输出该平台全部控件。
    const r = runCli(['controls', '--platform', 'xhs', '--json']);
    H.check('controls 退出码 0', r.code, 0);
    let out = null;
    try { out = JSON.parse(r.out); } catch (e) { /* 留给断言 */ }
    H.checkTrue('controls --json 可解析', !!out);
    if (out) {
      H.check('controls 报平台', out.platform, 'xhs');
      H.check('controls 报平台中文名', out.platformLabel, '小红书');
      H.check('小红书控件数 = 29', out.count, 29);
      const table = PL.getPlatform('xhs').controls;
      H.check('controls 的控件集合 = 表',
        Object.keys(out.controls).join(','), Object.keys(table).join(','));
      // 逐控件比对：kind / safety / impl / warn / evidence 五项一个断言钉死
      for (const [id, d] of Object.entries(table)) {
        H.check('controls ' + id + ' 的字段与表一致',
          JSON.stringify(out.controls[id]),
          JSON.stringify({
            kind: d.kind, safety: d.safety, impl: d.impl === true,
            warn: d.warn || null, evidence: d.evidence || null
          }));
      }
    }
    // 另两个平台 + 合计 49（设计 §3.5：29 + 10 + 10）
    let total = 0;
    for (const pid of PL.supportedPlatformIds()) {
      const rr = runCli(['controls', '--platform', pid, '--json']);
      H.check('controls ' + pid + ' 退出码 0', rr.code, 0);
      const o = JSON.parse(rr.out);
      total += o.count;
      H.check('controls ' + pid + ' 的控件集合 = 表',
        Object.keys(o.controls).join(','),
        Object.keys(PL.getPlatform(pid).controls).join(','));
    }
    H.check('三平台控件合计 = 49', total, 49);
    // 人类可读形态也要有关键字段
    const txt = runCli(['controls', '--platform', 'x']);
    H.check('controls 人类可读形态退出码 0', txt.code, 0);
    H.checkContains('人类可读形态列了控件 id', txt.out, 'x.schedule');
    H.checkContains('人类可读形态列了 kind / safety / impl', txt.out, '[datetime / RISKY / impl:false]');
    H.checkContains('人类可读形态列了 warn', txt.out, '会让帖子在未来自动发出');
    H.checkContains('人类可读形态列了证据指针', txt.out, 'docs/X_DOM_ANALYSIS.md');
    H.checkContains('人类可读形态声明 Phase 2a 一个都不自动填', txt.out, '一个控件都不自动填');
    // 未知平台 / 缺平台 → 退 1（发现性子命令不猜平台）
    const bad = runCli(['controls', '--platform', 'douyin']);
    H.check('controls 未知平台 → 退出码 1', bad.code, 1);
    H.checkContains('controls 未知平台提示可读', bad.err, 'platform 只支持');
    const none = runCli(['controls']);
    H.check('controls 缺 --platform → 退出码 1', none.code, 1);
    H.checkContains('controls 缺平台时要求显式给', none.err, '需要 --platform');
    // controls 不认 publish/status 的旗标（同一套「不静默」闸）
    const sp = runCli(['controls', '--platform', 'xhs', '--spool-dir', '/tmp/x']);
    H.check('controls 不认 --spool-dir → 退出码 1', sp.code, 1);
    H.checkContains('对当前命令没意义的旗标被点名', sp.err, '"--spool-dir" 对 controls 没有意义');
    H.checkContains('并列出该命令自己的旗标', sp.err, 'controls 的合法旗标：--platform --json --help');
    // publish 侧的对称一条：--spec 对 status 没有意义
    const sp2 = runCli(['status', '--spec', 'x.json']);
    H.check('status 不认 --spec → 退出码 1', sp2.code, 1);
    H.checkContains('status 的旗标提示列自己的旗标', sp2.err, 'status 的合法旗标：--spool-dir --json --help');
  }

  {
    // status 的控件摘要：这篇稿**带上**没带上控件（设计 §6.4 的前半句）。
    const dir = tmpDir('cli-status-controls');
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, page('<p>甲</p>'), 'utf8');
    runCli(['publish', file, '--platform', 'xhs', '--spool-dir', dir,
      '--set', 'comment_scope=仅粉丝可评论', '--set', 'schedule=2026-11-20T20:00:00+08:00',
      '--confirm-risky', 'schedule']);
    const r = runCli(['status', '--spool-dir', dir, '--json']);
    H.check('status 退出码 0', r.code, 0);
    const o = JSON.parse(r.out);
    H.check('status 报出控件数', o.pending[0].controls.count, 2);
    H.check('status 报出哪些控件要二次确认',
      JSON.stringify(o.pending[0].controls.risky), '["schedule"]');
    const txt = runCli(['status', '--spool-dir', dir]);
    H.checkContains('status 人类可读形态报控件', txt.out, '辅助控件 2 项');
    H.checkContains('status 报出要二次确认的那个', txt.out, 'schedule 要你在预览卡上二次确认');
    // 不带控件的稿：这个键是 null，不凭空多一个 {}
    const r2 = runCli(['status', '--spool-dir', tmpDir('cli-status-noctl'), '--json']);
    H.check('没有控件时 status 报 null', JSON.parse(r2.out).pending.length, 0);
  }

  {
    // SKILL.md 的「辅助控件」一行必须由**控件表供数**（设计 §5.2）。
    // 上午的教训：三份文档的「合计 N 断言」是手工加的，一起漂到 7190 而实跑 7290，
    // 守护因为只查三份互相一致所以全绿（run-unit.js 顶部记着）。所以这里逐格与表比对。
    const md = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
    const findRow = function (head) {
      return md.split('\n').filter(function (l) { return l.indexOf('| ' + head) === 0; })[0] || '';
    };
    const cells = function (row) { return row.split('|').slice(1, -1).map(function (s) { return s.trim(); }); };
    const row = findRow('**辅助控件**');
    H.checkTrue('SKILL.md 有「辅助控件」行', !!row);
    if (row) {
      const c = cells(row);
      H.check('辅助控件行有四格（行头 + 三平台）', c.length, 4);
      H.check('辅助控件行头', c[0], '**辅助控件**');
      PL.supportedPlatformIds().forEach(function (pid, i) {
        const t = PL.getPlatform(pid).controls;
        const ids = Object.keys(t);
        const implTrue = ids.filter(function (id) { return t[id].impl === true; }).length;
        H.check('SKILL.md ' + pid + ' 的辅助控件格由控件表供数',
          c[i + 1], implTrue + ' 项已接入（' + ids.length + ' 项已编目）');
      });
    }
    // 「要二次确认的」一行：页面原文不在控件表里（表只有 id + warn），所以只锁**条数**。
    const row2 = findRow('**要二次确认的**');
    H.checkTrue('SKILL.md 有「要二次确认的」行', !!row2);
    if (row2) {
      const c = cells(row2);
      PL.supportedPlatformIds().forEach(function (pid, i) {
        const t = PL.getPlatform(pid).controls;
        const risky = Object.keys(t).filter(function (id) { return t[id].safety === 'RISKY'; });
        H.check('SKILL.md ' + pid + ' 的要二次确认条数 = 表里的 RISKY 控件数',
          c[i + 1].split('、').length, risky.length);
      });
    }
  }

  H.summary();
} catch (e) {
  console.error('THREW', e);
  process.exit(1);
}
