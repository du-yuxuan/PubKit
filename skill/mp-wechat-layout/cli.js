// mp-wechat-layout CLI —— Agent 调起链接的入口。
//
// 用法：
//   node cli.js build <spec.json> [-o out.html] [--strict]
//   node cli.js push <file.html> [--platform wechat|xhs] [--browser <id>] [--spool-dir <目录>]
//   node cli.js browsers [--json]
//   node cli.js components [--json]                列出可用组件
//   node cli.js capabilities [type] [--json]       能力清单（Agent 用的机器可读契约）
//   node cli.js roadmap [--json]                   组件清单 roadmap（748 项的落位）
//   node cli.js validate <spec.json> [--strict]
//   node cli.js check <spec.json> [--strict] [--json]
//   node cli.js check --html <article.html> [--strict] [--json]
//                                                  发布前检查（能否发布、卡在哪里）
//
// spec.json 形如：
//   { "title": "文章标题", "blocks": [ { "type": "swipe-gallery", "images": [...] } ] }
//
// 2026-11 的交接（`serve` 本地 http 服务 + 文章页自带「导入微信公众号」按钮 +
// page/bridge.js + #mp-injector-payload）已整体移除。现在的链路是：
//   build（只渲染落盘，本地预览）→ push（写 spool 稿件）→ 插件侧边栏「稿件预览」卡
//   → 正文默认自动填入（payload 显式 autoInject:false 时才点「一键填入」）→ 用户自己点发布。
// 协议细节见 docs/PUBKIT_PROTOCOL.md。
//
// 退出码：0 成功；1 用法/文件错误；2 合规有 error（--strict 时）、push 的稿件级
// 错误（读不到文件 / 取不到标题 / 参数缺值）；check 的 --strict 另用 3 表示
// 「只有警告、没有阻断项」，便于 CI 分级处理。
'use strict';

const fs = require('fs');
const path = require('path');

const R = require('./lib/render.js');
const V = require('./lib/validate.js');
const C = require('./lib/check.js');
const P = require('./lib/push.js');
const B = require('./lib/browsers.js');
const A = require('./lib/aliases.js');
const CAP = require('./lib/capabilities.js');

// 需要取值的旗标缺值时不能静默用默认值——`--platform` 缺值若默默当成
// wechat，稿件会被投到错误的平台，而用户以为他指定过了。

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o' || a === '--out') { args.out = argv[++i]; continue; }
    if (a === '--platform') {
      const v = argv[i + 1];
      if (v === undefined || v.indexOf('--') === 0) { args.missingValue = '--platform'; continue; }
      args.platform = v; i++; continue;
    }
    if (a.indexOf('--platform=') === 0) { args.platform = a.slice('--platform='.length); continue; }
    if (a === '--browser') {
      const v = argv[i + 1];
      if (v === undefined || v.indexOf('--') === 0) { args.missingValue = '--browser'; continue; }
      args.browser = v; i++; continue;
    }
    if (a.indexOf('--browser=') === 0) { args.browser = a.slice('--browser='.length); continue; }
    // spool 目录：**必须能在命令行上指到别处**。缺省是 ~/.pubkit/spool，而那是
    // 宿主真正在扫的目录——一次手滑的 `push` 就会把稿件送进用户的编辑器。
    // 2026-11 的验收就是这么污染真实家目录的（本 CLI 当时没有这个旗标，
    // 只能靠 PUBKIT_SPOOL_DIR 环境变量兜）。
    if (a === '--spool-dir') {
      const v = argv[i + 1];
      if (v === undefined || v.indexOf('--') === 0) { args.missingValue = '--spool-dir'; continue; }
      args.spoolDir = v; i++; continue;
    }
    if (a.indexOf('--spool-dir=') === 0) { args.spoolDir = a.slice('--spool-dir='.length); continue; }
    if (a === '--strict') { args.strict = true; continue; }
    if (a === '--json') { args.json = true; continue; }
    if (a === '--html') { args.html = argv[++i]; continue; }
    if (a === '-h' || a === '--help') { args.help = true; continue; }
    args._.push(a);
  }
  return args;
}

function readSpec(p) {
  let raw;
  try {
    raw = fs.readFileSync(p, 'utf8');
  } catch (e) {
    fail('读不到规格文件 ' + p + '：' + e.message);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    fail('规格文件不是合法 JSON（' + p + '）：' + e.message);
  }
  if (!doc || typeof doc !== 'object') fail('规格文件顶层必须是对象');
  if (!Array.isArray(doc.blocks) || doc.blocks.length === 0) {
    fail('规格文件缺少 blocks 数组（至少一个组件）');
  }
  return doc;
}

function fail(msg) {
  console.error('[mp-layout] ' + msg);
  process.exit(1);
}

// 用法/稿件级错误：退出码 2。
// 与 fail()（退出码 1，用法/文件错误）分开，因为 push 的失败原因要能被
// 脚本区分：1 = 你命令写错了，2 = 稿件本身有问题。
function failUsage(msg) {
  console.error('[mp-layout] ' + msg);
  process.exit(2);
}

// ── build：只渲染落盘 ──
//
// 旧交接里 build 默认起本地 http 服务、页面里再点「导入微信公众号」。
// 那个交接已经移除：build 只产出一个自包含的本地预览页，注入编辑器走插件侧
// 入口。产物页带 <!--pv-body--> 标记，`push` 按它切正文。
function cmdBuild(args) {
  const specPath = args._[1];
  if (!specPath) fail('用法：node cli.js build <spec.json> [-o out.html] [--strict]');
  const doc = readSpec(specPath);

  let result;
  try {
    result = R.render(doc);
  } catch (e) {
    fail('渲染失败：' + e.message);
  }

  const out = args.out || defaultOutName(doc.title);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, result.html, 'utf8');

  const c = result.compliance;
  console.log('[mp-layout] 已生成 ' + out + '（' + result.html.length + ' 字节）');
  console.log('[mp-layout] 组件 ' + result.stats.svgCount + ' 个 SVG · 图片 ' +
    result.stats.imageCount + ' 张 · 内联样式 ' + result.stats.styleBytes + ' 字节');
  console.log('[mp-layout] 合规：error ' + c.errors.length + ' · warning ' + c.warnings.length);
  for (const e of c.errors) console.log('  [error] ' + e.code + ' — ' + e.why);
  for (const w of c.warnings) console.log('  [warn ] ' + w.code + ' — ' + w.why);

  if (c.errors.length > 0) {
    console.log('[mp-layout] 注意：产物含合规错误，导入微信后对应效果可能不生效。');
    if (args.strict) {
      console.error('[mp-layout] --strict 模式：存在 error，退出码 2');
      process.exit(2);
    }
  }

  console.log('[mp-layout] 下一步：node cli.js push ' + out);
  return 0;
}

function defaultOutName(title) {
  const safe = String(title || 'article').replace(/[^\w一-龥-]+/g, '-').slice(0, 40);
  return path.join('out', safe + '.html');
}

// 取不到值时要报错而不是默默用默认值的旗标，见 parseArgs。
// ── push：把文章页写成 v2 spool 稿件 ──
//
// 产物：<spool>/<id>-<platform>.json + <spool>/assets/<id>/<n>.<ext>。
// 传输层零 Base64：dataURL 图片在 push 里解码落盘，html 里改写成绝对路径。
// 落盘走「资产先写、spool JSON 先 .tmp 再 rename」的原子写约定——宿主每 500ms
// 扫一遍 spool，任何时刻读到半包 JSON 都会丢稿。
function cmdPush(args) {
  if (args.missingValue === '--platform') {
    failUsage('--platform 缺少取值。用法：node cli.js push <file.html> [--platform wechat|xhs] [--browser <id>] [--spool-dir <目录>]');
  }
  if (args.missingValue === '--browser') {
    failUsage('--browser 缺少取值。用法：node cli.js push <file.html> [--platform wechat|xhs] [--browser <id>] [--spool-dir <目录>]');
  }
  if (args.missingValue === '--spool-dir') {
    failUsage('--spool-dir 缺少取值。用法：node cli.js push <file.html> [--platform wechat|xhs] [--browser <id>] [--spool-dir <目录>]');
  }

  const file = args._[1];
  if (!file) {
    failUsage('用法：node cli.js push <file.html> [--platform wechat|xhs] [--browser <id>] [--spool-dir <目录>]');
  }

  // platform 的合法性：命令写错了 → 退出码 1。
  //
  // **不预设 'wechat'**：--platform 缺席时平台由产物页自己声明
  // （<head> 里 <meta name="pubkit-platform">，render.js 按 doc.platform 写）。
  // 这里写死 'wechat' 会让 readPlatformFromHtml 永远走不到——用旧 CLI push
  // 一篇小红书产物页会被当成公众号稿投出去。读不到 meta 才缺省 wechat。
  // 取值发生在读文件之后（html 到这儿才在手），合法性校验仍在这里做。
  let platform = null;
  if (args.platform !== undefined) {
    const v = String(args.platform).trim().toLowerCase();
    if (P.SUPPORTED_PLATFORMS.indexOf(v) === -1) {
      // 「x 请走 skill/pubkit」这句指路只给归一后恰为 'x' 的值——与库路径
      // lib/push.js 的 normalizePlatform 同判据（那里早就门控，只有 CLI 分支漏了）。
      // 别的非法值（zhihu / wechatt / 手滑打错）是真的打错了字，拼上指路会让
      // 它以为自己的平台被支持、只是入口选错——误导比没有指路更糟。
      console.error('[mp-layout] platform 只支持 ' + P.SUPPORTED_PLATFORMS.join(' / ') +
        '（收到 "' + args.platform + '"）'
        + (v === 'x'
          ? '。x 平台请走 skill/pubkit 的 publish 入口（本入口是公众号排版线的旧 push，只认 wechat / xhs）'
          : ''));
      process.exit(1);
    }
    platform = v;
  }
  let targetBrowser = null;
  if (args.browser !== undefined) {
    try {
      targetBrowser = B.normalizeTargetBrowser(args.browser);
    } catch (e) {
      console.error('[mp-layout] ' + e.message);
      process.exit(1);
    }
  }

  // 读文件：稿件级的失败 → 退出码 2。
  let html;
  try {
    html = fs.readFileSync(file, 'utf8');
  } catch (e) {
    failUsage('读不到文章文件 ' + file + '：' + e.message);
  }

  // --platform 缺席 → 读产物页自己声明的平台；读不到才缺省 wechat。
  // 取到的值可能是 'x'（render 支持渲染 X 稿）或干脆是非法值——那两种情况都交给
  // buildPushPayload 的 normalizePlatform 报错（它知道 x 该走哪个入口），
  // 不在这里静默降级。
  if (platform === null) {
    platform = P.readPlatformFromHtml(html) || 'wechat';
  }

  // 组稿（纯函数）。到这里 platform / browser 已经合法，剩下唯一的稿件级
  // 失败是「取不到标题」——按协议，无标题稿件直接报错，不投空稿。
  const spoolDir = args.spoolDir || P.defaultSpoolDir();
  let built;
  try {
    built = P.buildPushPayload(html, {
      platform: platform,
      targetBrowser: targetBrowser,
      spoolDir: spoolDir,
    });
  } catch (e) {
    failUsage(e.message);
  }

  const written = P.writeFiles(built.files);
  const spoolFile = written[written.length - 1];
  const payload = built.payload;

  console.log('[mp-layout] 已投放稿件：' + spoolFile);
  console.log('[mp-layout] spool 目录：' + spoolDir);
  console.log('[mp-layout] 稿件 id：' + payload.id);
  console.log('[mp-layout] 图片 ' + payload.images.length + ' 张（已落盘资产 ' +
    (written.length - 1) + ' 个）');
  if (targetBrowser) {
    console.log('[mp-layout] 目标浏览器 ' + targetBrowser);
  }
  console.log('[mp-layout] 下一步：打开目标浏览器，插件会自动打开编辑器并填入正文（payload 显式 autoInject:false 时在侧边栏点「一键填入」）。');
  return 0;
}

// ── browsers：本机浏览器 / 宿主 / 扩展探测 ──
function cmdBrowsers(args) {
  const rows = B.detectBrowsers();
  if (args.json) {
    process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    return 0;
  }
  console.log('本机浏览器（' + rows.length + ' 个）：');
  if (rows.length === 0) {
    console.log('  （没检测到 Chromium 系浏览器；用 --json 看原始结果）');
  }
  for (const r of rows) {
    console.log('  - ' + r.id + '（' + r.label + '）' +
      (r.hostRegistered ? '宿主已注册' : '宿主未注册') +
      (r.extensionPath ? ' 扩展 ' + (r.extensionVersion || '?') : ' 未检测到扩展'));
    console.log('      ' + r.userDataDir);
  }
  console.log('（宿主未注册时：bash agent/register.sh --extension-id <扩展 ID>）');
  return 0;
}

function cmdComponents(args) {
  if (args.json) {
    // 机器可读形态：canonical 组件 + 它们的别名（清单中文名 / 编号 / 英文别名）
    // + roadmap 的状态分布。
    const components = R.listComponents().map(function (type) {
      const meta = A.COMPONENT_META[type] || {};
      const al = A.aliasesOf(type);
      return {
        type: type,
        displayName: meta.displayName || type,
        aliases: al.names.concat(al.ids.map(String)).concat(al.en),
        freedom: meta.freedom || 'medium',
        props: meta.props || [],
      };
    });
    const rs = A.roadmapSummary();
    const payload = {
      components: components,
      roadmap: {
        total: rs.total,
        implemented: rs.implemented,
        mapped: rs.mapped,
        planned: rs.planned,
        unsupported: rs.unsupported,
        categories: rs.categories,
      },
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return 0;
  }
  console.log('可用组件：');
  for (const name of R.listComponents()) console.log('  - ' + name);
  console.log('（每个组件还可以用清单里的中文名或编号调用，见 `node cli.js roadmap`）');
  return 0;
}

// ── capabilities：Agent 用的机器可读契约 ──
//
// 为什么要有这条命令：Agent 写 spec 时最容易犯的错是「猜参数名」——
// 把 frontBg 写成 frontBackground、忘了 ratio 与 height 二选一、给 tracks:0
// （组件会抛错）。能力清单把这些契约事实变成一次查询就能拿到的东西。
//
// 无 type：24 个组件的总览表（人类可读）。
// 有 type：该组件的完整 props 契约 + 可直接抄的 example。type 接受
//         英文 canonical / 清单中文名 / 清单编号三种写法。
// --json：机器可读形态，与 lib/capabilities.js 的库输出**逐字节同构**。
//
// 未知 type 走别名层的错误（带 code 与建议），退出码 1。
// **不把 stack 打给用户**——调用方是 Agent，stack 是噪声。
function cmdCapabilities(args) {
  const type = args._[1];

  if (type === undefined) {
    if (args.json) {
      process.stdout.write(JSON.stringify(CAP.capabilities(), null, 2) + '\n');
      return 0;
    }
    console.log('能力清单（共 ' + R.listComponents().length + ' 个组件）：');
    console.log('');
    console.log('  ' + pad('type', 22) + pad('中文名', 18) + pad('自由度', 8) +
      pad('props', 7) + pad('别名', 6) + '说明');
    for (const comp of CAP.capabilities().components) {
      const aliasCount = comp.aliases.names.length + comp.aliases.ids.length +
        comp.aliases.en.length;
      console.log('  ' + pad(comp.type, 22) + pad(comp.displayName, 18) +
        pad(comp.freedom, 8) + pad(String(comp.props.length), 7) +
        pad(String(aliasCount), 6) + comp.summary);
    }
    console.log('');
    console.log('（看单个组件的完整 props 契约：node cli.js capabilities <type>；');
    console.log('  type 可用英文 canonical / 清单中文名 / 清单编号三种写法）');
    console.log('（机器可读形态：node cli.js capabilities --json）');
    return 0;
  }

  let comp;
  try {
    comp = CAP.capabilitiesFor(type);
  } catch (e) {
    // 别名层的错误自带 suggestions（三个最接近的组件）——把它们打出来，
    // 这比只说「未知组件」有用得多。stack 不打给用户。
    console.error('[mp-layout] ' + e.message);
    if (e.suggestions && e.suggestions.length) {
      console.error('  最近的可用组件：' + e.suggestions.map(function (s) {
        // 建议项可能没有 type（清单项还没映射到组件），那栏只打中文名。
        return s.type ? (s.type + '（' + s.displayName + '）') : s.displayName;
      }).join(' / '));
    }
    if (e.hint) console.error('  ' + e.hint);
    process.exit(1);
  }

  if (args.json) {
    process.stdout.write(JSON.stringify(comp, null, 2) + '\n');
    return 0;
  }

  console.log('组件 ' + comp.type + '（' + comp.displayName + '）');
  console.log('  自由度：' + comp.freedom);
  console.log('  说明：' + comp.summary);
  console.log('  别名：');
  if (comp.aliases.names.length) console.log('    中文名：' + comp.aliases.names.join(' / '));
  if (comp.aliases.ids.length) console.log('    编号：' + comp.aliases.ids.join(' / '));
  if (comp.aliases.en.length) console.log('    英文别名：' + comp.aliases.en.join(' / '));
  console.log('');
  console.log('  props（' + comp.props.length + ' 个）：');
  for (const p of comp.props) {
    console.log('    ' + pad(p.name, 18) + pad(p.type, 9) +
      pad(p.required ? '必填' : '可选', 7) +
      '默认 ' + JSON.stringify(p.default) +
      (p.enum ? '  取值 ' + JSON.stringify(p.enum) : ''));
    console.log('        ' + p.description);
  }
  console.log('');
  console.log('  最小可渲染示例：');
  console.log('    ' + JSON.stringify(comp.example));
  return 0;
}

// 表格对齐用的补空格（中文按两个字符宽算，避免列错位）。
function pad(s, w) {
  const str = String(s === null || s === undefined ? '' : s);
  let width = 0;
  for (const ch of str) width += /[一-龥＀-￯]/.test(ch) ? 2 : 1;
  return str + ' '.repeat(Math.max(1, w - width));
}

// ── roadmap：清单 748 项到本组件体系的落位情况 ──
//
// 分状态（已实现 / 已映射 / 待实现 / 平台不支持）、分类别、分族，
// 最后给出下一批待实现的 P0/P1 条目——这是「还想做什么」的唯一入口。
function cmdRoadmap(args) {
  const rs = A.roadmapSummary();
  const next = A.nextBatch(12);
  if (args.json) {
    process.stdout.write(JSON.stringify({
      total: rs.total,
      status: {
        implemented: rs.implemented,
        mapped: rs.mapped,
        planned: rs.planned,
        unsupported: rs.unsupported,
      },
      categories: rs.categories,
      families: rs.families,
      next: next,
    }, null, 2) + '\n');
    return 0;
  }
  console.log('组件 roadmap（共 ' + rs.total + ' 项）：');
  console.log('  已实现 implemented   ' + rs.implemented);
  console.log('  已映射 mapped        ' + rs.mapped);
  console.log('  待实现 planned       ' + rs.planned);
  console.log('  平台不支持 unsupported ' + rs.unsupported);
  console.log('');
  console.log('按类别：');
  for (const c of rs.categories) console.log('  ' + c.name + ' — ' + c.count);
  console.log('');
  console.log('按族：');
  for (const f of rs.families) {
    console.log('  ' + f.name + '（' + f.status + (f.canonical ? ' · canonical=' + f.canonical : '') +
      '）— ' + f.count + ' 项 · ' + f.description);
  }
  console.log('');
  const nextAll = A.nextBatchAll();
  console.log('下一批待实现（P0/P1 共 ' + nextAll.length + ' 条，先列前 ' + next.length + ' 条）：');
  for (const it of next) {
    console.log('  #' + it.id + ' ' + it.name + '  [' + it.family + ' / ' + it.priority + ']');
  }
  return 0;
}

function cmdValidate(args) {
  const specPath = args._[1];
  if (!specPath) fail('用法：node cli.js validate <spec.json>');
  const doc = readSpec(specPath);
  let body;
  try {
    body = R.renderBody(doc.blocks);
  } catch (e) {
    fail('渲染失败：' + e.message);
  }
  const c = V.validate(body);
  console.log('[mp-layout] error ' + c.errors.length + ' · warning ' + c.warnings.length);
  for (const e of c.errors) console.log('  [error] ' + e.code + ' — ' + e.why);
  for (const w of c.warnings) console.log('  [warn ] ' + w.code + ' — ' + w.why);
  if (c.errors.length > 0 && args.strict) process.exit(2);
  return 0;
}

// ── check：发布前检查 ──
// 与 validate 的区别：validate 只回答「这段 HTML 会不会生效」，
// check 回答「这篇文章现在能不能发布、卡住的是什么」，并把渲染层 error 一并升级为阻断项。
// --json 时 stdout 只有一份 JSON，人类可读的提示走 stderr，便于 `| jq` 直接消费。
const C_RESET = '\x1b[0m';
const C_RED = '\x1b[31m';
const C_YELLOW = '\x1b[33m';
const C_GREEN = '\x1b[32m';
const C_DIM = '\x1b[2m';

// 只在 TTY 上着色。管道/CI 里带 ANSI 转义会污染日志，也可能让 `grep` 失灵。
function painter(enabled) {
  return function (color, text) {
    return enabled ? color + text + C_RESET : text;
  };
}

function readTextFile(p, what) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (e) {
    fail('读不到' + what + ' ' + p + '：' + e.message);
  }
}

function parseJsonFile(p, what) {
  const raw = readTextFile(p, what);
  try {
    return JSON.parse(raw);
  } catch (e) {
    fail(what + '不是合法 JSON（' + p + '）：' + e.message);
  }
}

function exitCodeFor(result, strict) {
  if (!strict) return 0;
  if (result.blocking.length > 0) return 2;
  if (result.warnings.length > 0) return 3;
  return 0;
}

function formatIssue(paint, i, idx) {
  const level = i.level === 'blocking' ? paint(C_RED, '[阻断]') : paint(C_YELLOW, '[警告]');
  const lines = [];
  lines.push('  ' + level + ' ' + (idx + 1) + '. ' + i.title + '  ' + paint(C_DIM, '(' + i.code + ')'));
  if (i.where) lines.push('         位置：' + i.where);
  if (i.detail) lines.push('         说明：' + i.detail);
  if (i.fix) lines.push('         修复：' + i.fix);
  return lines.join('\n');
}

function renderReport(result) {
  const color = !!process.stdout.isTTY;
  const paint = painter(color);
  const out = [];
  out.push('[mp-layout] 发布前检查');
  const s = result.stats || {};
  const bits = [];
  if (s.titleLength !== undefined) bits.push('标题 ' + s.titleLength + ' 字');
  if (s.blockCount !== undefined) bits.push('块 ' + s.blockCount);
  if (s.bodyChars !== undefined) bits.push('正文 ' + s.bodyChars + ' 字');
  if (s.svgCount !== undefined) bits.push('SVG ' + s.svgCount);
  if (s.images) {
    bits.push('图片 ' + (s.images.total !== undefined ? s.images.total : s.images.imageCount)
      + '（mmbiz ' + s.images.mmbiz + ' · 需上传 ' + s.images.needsUpload
      + ' · 内嵌 ' + s.images.dataURL + '）');
  }
  if (s.styleBytes !== undefined) bits.push('内联样式 ' + s.styleBytes + ' 字节');
  if (bits.length) out.push('[mp-layout] ' + bits.join(' · '));

  if (result.blocking.length > 0) {
    out.push('');
    out.push(paint(C_RED, '阻断项 ' + result.blocking.length + ' 条（不修不能发布）'));
    result.blocking.forEach(function (i, k) { out.push(formatIssue(paint, i, k)); });
  }
  if (result.warnings.length > 0) {
    out.push('');
    out.push(paint(C_YELLOW, '警告项 ' + result.warnings.length + ' 条（能发，建议改）'));
    result.warnings.forEach(function (i, k) { out.push(formatIssue(paint, i, k)); });
  }
  out.push('');
  if (result.publishable) {
    const tail = result.warnings.length > 0
      ? '（有 ' + result.warnings.length + ' 条警告，不影响发布）'
      : '';
    out.push(paint(C_GREEN, '✅ 可以发布') + tail);
  } else {
    out.push(paint(C_RED, '❌ 有 ' + result.blocking.length + ' 个阻断项，修完才能发布'));
  }
  return out.join('\n');
}

function cmdCheck(args) {
  const strict = !!args.strict;
  let result;

  if (args.html) {
    const page = readTextFile(args.html, '文章页 ');
    const found = C.extractPayload(page);
    if (!found.payload) {
      // 页面里没有正文，说明它不是 render.js 的产物。这里仍然当成一篇
      // 「正文 = 整页」来查是没有意义的（整页必然含页面外壳、且不是微信正文），
      // 直接报文件级错误，比给一份全是误报的报告更诚实。
      fail('在 ' + args.html + ' 里找不到文章内容（需要 <!--pv-body--> 标记，'
        + '或旧产物的 <script type="application/json">）；确认它是 `node cli.js build` 的产物');
    }
    result = C.checkArticle(found);
  } else {
    const specPath = args._[1];
    if (!specPath) fail('用法：node cli.js check <spec.json> [--strict] [--json]  或  node cli.js check --html <article.html>');
    const doc = parseJsonFile(specPath, '规格文件');
    result = C.check(doc);
  }

  if (args.json) {
    const payload = {
      publishable: result.publishable,
      summary: result.summary,
      blocking: result.blocking,
      warnings: result.warnings,
      stats: result.stats,
      exitCode: exitCodeFor(result, strict),
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  } else {
    console.log(renderReport(result));
  }
  return exitCodeFor(result, strict);
}

// 子命令返回的退出码必须真正传出去：check 的 --strict 靠 2/3 区分「有阻断」与
// 「只有警告」，只 `return 2` 而进程自然结束的话退出码永远是 0，CI 就废了。
function main() {
  const code = run();
  if (typeof code === 'number' && code !== 0) process.exitCode = code;
  return code;
}

function run() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];

  if (args.help || !cmd) {
    console.log([
      'mp-wechat-layout CLI',
      '',
      '  node cli.js build <spec.json> [-o out.html] [--strict]',
      '  node cli.js push <file.html> [--platform wechat|xhs] [--browser <id>] [--spool-dir <目录>]',
      '  node cli.js browsers [--json]',
      '  node cli.js validate <spec.json> [--strict]',
      '  node cli.js check <spec.json> [--strict] [--json]',
      '  node cli.js check --html <article.html> [--strict] [--json]',
      '  node cli.js components [--json]',
      '  node cli.js capabilities [type] [--json]',
      '  node cli.js roadmap [--json]',
      '',
      '流程：build 只渲染落盘（本地预览）→ push 投 spool → 插件侧边栏「稿件预览」卡',
      '      → 正文默认自动填入（autoInject:false 时点「一键填入」）→ 用户自己点发布。',
      'push 的 spool 目录：--spool-dir 优先，其次 PUBKIT_SPOOL_DIR，默认 ~/.pubkit/spool。',
      'push 的平台：--platform 优先，其次读产物页 <head> 里 <meta name="pubkit-platform">，',
      '      读不到才缺省 wechat。x 平台不走本入口，请用 skill/pubkit 的 publish。',
      'browsers 列出本机浏览器、宿主 manifest 与扩展检测结果（--json 机器可读）。',
      '',
      'check 是发布前检查：标题/正文/图片/组件参数/自包含性 + 渲染层合规。',
      '--strict 退出码：0 全过、2 有阻断项、3 只有警告；--json 输出机器可读结果。',
      '',
      'capabilities 是 Agent 用的机器可读契约：组件集合 + 每个组件的 props 契约',
      '（name/type/required/default/enum/description）+ 可主题化的 token + 块级保留键。',
      'type 可用英文 canonical / 清单中文名 / 清单编号三种写法。',
      '',
      'spec.json: { "title": "...", "blocks": [ { "type": "swipe-gallery", "images": [...] } ] }',
    ].join('\n'));
    return 0;
  }

  if (cmd === 'build') return cmdBuild(args);
  if (cmd === 'push') return cmdPush(args);
  if (cmd === 'browsers') return cmdBrowsers(args);
  if (cmd === 'components') return cmdComponents(args);
  if (cmd === 'capabilities') return cmdCapabilities(args);
  if (cmd === 'roadmap') return cmdRoadmap(args);
  if (cmd === 'validate') return cmdValidate(args);
  if (cmd === 'check') return cmdCheck(args);
  fail('未知命令 "' + cmd + '"，用 --help 看用法');
}

if (require.main === module) main();

module.exports = { main, parseArgs };
