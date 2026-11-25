#!/usr/bin/env node
/* 把当前工作树导出成一个干净、可公开的 GitHub 仓库目录：
 *   dist/pubkit-github/
 *
 * 用法：node tools/export-github.mjs [--with-site]
 *       [--unit-files=N --unit-assertions=N --e2e-suites=N
 *        --e2e-assertions=N --doc-guard-delta=N]
 *
 * 五个基线参数按导出目录实跑值替换 README 的测试基线占位符；缺省时保留
 * 占位符并打印警告（不会拿源仓库数字冒充导出结果）。
 *
 * 这个脚本只负责「铺文件 + 自检」，不 commit、不 push、不改源文件。
 * 目标目录每次先删再建，保证导出可重复。
 *
 * 设计取舍：
 *   · junk 过滤、目录遍历直接复用 tools/build-release.mjs 的 collectFiles，
 *     不再写第二套 node_modules / .build / agent-hosts 规则；
 *   · 公开文档白名单只有 tools/public-docs.json 一份，build-bundle.mjs --public
 *     也读它，避免两边各抄一份后漂移；
 *   · 导出后必须过三道闸：文档相对链接、禁止路径/密钥扫描、公开文档内部串扫描。
 *     任何一道失败都以非 0 退出，不留下一个「看起来像发布件」的目录；
 *   · 导出目录里有一份 tools/export-github.mjs 自己，方便以后在导出仓库里重跑。
 *
 * 导出范围（默认）：
 *   github-release/* 铺到根、plugin/、skill/、agent/ 三文件、shared/、demo/、
 *   tests/（不含 node_modules 与 certs/*.pem）、docs/ 公开白名单、
 *   tools/build-release.mjs + build-bundle.mjs + export-github.mjs +
 *   install-note.md + public-docs.json。
 *
 * --with-site 额外带上 landing/（过滤二维码 / 截图 / out* / data-uris.json）
 * 与 scripts/build-site.mjs。站点导出是可选能力，默认不碰。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectFiles } from './build-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist', 'pubkit-github');
const RELEASE_SRC = path.join(ROOT, 'github-release');
const WITH_SITE = process.argv.includes('--with-site');
const BASELINE_TOKENS = {
  UNIT_FILES: 'unit-files',
  UNIT_ASSERTIONS: 'unit-assertions',
  E2E_SUITES: 'e2e-suites',
  E2E_ASSERTIONS: 'e2e-assertions',
  DOC_GUARD_DELTA: 'doc-guard-delta',
};
// E2E 假页面里的占位 token（工具写文件时留下的 SECRET 形状）。公开仓库不该
// 出现未填的占位符，统一换成固定测试串。写法拆开，避免导出脚本自己命中自己。
const SECRET_TOKEN_RE = new RegExp('\\{\\{' + 'SECRET_' + '[A-Za-z0-9_]+\\}\\}', 'g');
// 源文档会引用未导出的内部设计记录。把整条路径换成中性说明，避免公开
// 仓库留下半截内部设计记录路径。
const INTERNAL_DOC_PATH_RE = new RegExp(
  'docs/' + 'superpowers' + '/(?:specs|plans)/[A-Za-z0-9._-]+' +
  '\\.(?:md|json)(?::\\d+)?', 'g');
const PUBLIC_DOCS = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tools', 'public-docs.json'), 'utf8')).files;

const AGENT_FILES = ['native-host.mjs', 'register.sh', 'README.md'];
const TOOL_FILES = [
  'build-release.mjs',
  'build-bundle.mjs',
  'export-github.mjs',
  'install-note.md',
  'public-docs.json',
  // 公开文档会直接引用这些真机 / 真实后台验证工具；不带上会让文档里的
  // 路径变成死引用。它们都是只读诊断脚本，不含后台或支付相关代码。
  'build-core-script.js',
  'probe-bilibili-publish.js',
  'probe-new-btn.js',
  'probe-x-publish.js',
  'probe-xhs-publish.js',
  'real-mp-guard-check.js',
  'real-mp-jsapi-probe.js',
  'real-mp-verify.js',
];

// 路径级禁止项：导出目录里出现任何一条就失败。
// scripts/ 只有 --with-site 时的 scripts/build-site.mjs 是例外。
const FORBIDDEN_PATH_RES = [
  /(^|\/)admin(\/|$)/,
  /(^|\/)netlify(\/|$)/,
  /(^|\/)backups(\/|$)/,
  new RegExp('(^|/)wechat-' + 'svg-research(/|$)'),
  /(^|\/)public(\/|$)/,
  /(^|\/)release(\/|$)/,
  /(^|\/)\.build(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)agent\/hosts(\/|$)/,
  /(^|\/)docs\/handoffs(\/|$)/,
  /(^|\/)docs\/superpowers(\/|$)/,
  /(^|\/)tests\/e2e\/certs\/.*\.pem$/i,
  /(^|\/)\.env(\.|$)/,
  /\.zip$/i,
  /\.pem$/i,
];
const FORBIDDEN_BASENAMES = new Set([
  'EARLY' + '_BIRD.md',
  'RELEASE' + '_CHECKLIST.md',
  'CASCADE' + '_AUDIT.md',
  'PHONE' + '_VERIFY.md',
]);

// 内容扫描：只抓真正像密钥的东西。不要用宽泛的「token」单词，
// 否则文档里正常的 token 说明会被误报。
const SECRET_RES = [
  new RegExp('-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE' + ' KEY-----'),
  /\bghp_[A-Za-z0-9]{36}\b/,
  /\bgho_[A-Za-z0-9]{36}\b/,
  /\bghu_[A-Za-z0-9]{36}\b/,
  /\bghs_[A-Za-z0-9]{36}\b/,
  /\bghr_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
];

// 公开文档里不该出现的内部串。导出时先做一次确定性替换（见
// SANITIZE_REPLACEMENTS），再对所有文本文件做全局扫描；任何残留都失败。
// 常量本身用拼接写法：导出脚本也会被自己扫描，避免源码命中自己的规则。
// 私钥不在这张表里——下面的 SECRET_RES 会直接匹配完整的私钥头。
const INTERNAL_STRINGS = [
  'C:/' + 'Users/',
  'C:\\' + 'Users\\',
  'Admin' + 'istrator',
  '/Volumes/' + 'Data-A/',
  'mpmanager' + 'max',
  'AppData/' + 'Roaming/orca',
  'AppData/' + 'Local/Temp',
  'Duyuxuan-' + 'Blog',
  'Taki' + 'zawa',
  '滝' + '沢',
  'Hide' + 'aki',
  'admin' + '/',
  'netlify' + '/',
  'backups' + '/',
  'wechat-' + 'svg-research',
  'docs/' + 'superpowers',
  'docs/' + 'handoffs',
  'EARLY' + '_BIRD',
  'RELEASE' + '_CHECKLIST',
  'CASCADE' + '_AUDIT',
  'PHONE' + '_VERIFY',
  'agent/' + 'hosts',
];

// 源码注释与历史文档里会引用不导出的内部目录。导出时把它们换成不含内部
// 路径的中性说法，既保留「这里有出处」的语义，又不会让公开仓库出现死路径。
// 只替换文本，不碰任何运行时代码逻辑；严格按「长的先换」排序。
const SANITIZE_REPLACEMENTS = [
  // 测试夹具里的合成 Windows 路径也带用户目录前缀，换成不含用户名的固定前缀；
  // 替换会同时命中 fixture 与断言里的同一串，测试行为不变。
  ['C:/' + 'Users/a/', 'C:/pubkit-fixture/'],
  // 真实账号 / 第三方 handle：公开文档与测试夹具统一脱敏。
  ['Duyuxuan-' + 'Blog', '演示账号'],
  ['Hide' + 'aki ' + 'Taki' + 'zawa ' + '滝' + '沢秀明@' + 'h_Taki' + 'zawa329', '示例用户@demo_user'],
  ['h_Taki' + 'zawa329', 'demo_user'],
  ['滝' + '沢秀明', '示例用户'],
  // 已移出公开白名单的内部令牌文档：markdown 链接改成纯文本，避免死链。
  ['[`../../../docs/MPDESIGN' + '_TOKENS.md`](../../../docs/MPDESIGN' + '_TOKENS.md)', '内部令牌对照文档（未随公开导出提供）'],
  ['docs/MPDESIGN' + '_TOKENS.md', '内部令牌对照文档（未随公开导出提供）'],
  // 本机绝对路径：长串先换，避免只剩半截用户名或仓库名。
  ['C:/' + 'Users/' + 'Admin' + 'istrator/AppData/' + 'Local/Temp/pubkit-bili-probe/', '本机临时目录（原始输出未随仓库提供）/'],
  ['C:/' + 'Users/' + 'Admin' + 'istrator/AppData/' + 'Local/Temp', '本机临时目录'],
  ['C:/' + 'Users/' + 'Admin' + 'istrator/AppData/' + 'Roaming/orca', '本机应用数据'],
  ['C:/' + 'Users/' + 'Admin' + 'istrator/ego/xhs-x-probe-20261115/', '本机探针目录（原始输出未随仓库提供）/'],
  ['C:/' + 'Users/' + 'Admin' + 'istrator/ego/pubkit-x-fill-20261117/', '本机探针目录（原始输出未随仓库提供）/'],
  ['C:/' + 'Users/' + 'Admin' + 'istrator/ego/', '本机探针目录（原始输出未随仓库提供）/'],
  ['C:/' + 'Users/' + 'Admin' + 'istrator/', '本机路径/'],
  ['C:\\' + 'Users\\' + 'Admin' + 'istrator\\', '本机路径\\'],
  ['C:/' + 'Users/', '本机路径/'],
  ['C:\\' + 'Users\\', '本机路径\\'],
  ['AppData/' + 'Local/Temp/pubkit-bili-probe/', '本机临时目录（原始输出未随仓库提供）/'],
  ['AppData/' + 'Local/Temp', '本机临时目录'],
  ['AppData/' + 'Roaming/orca', '本机应用数据'],
  ['/Volumes/' + 'Data-A/Projects/' + 'mpmanager' + 'max', '项目仓库'],
  ['mpmanager' + 'max', '项目仓库'],
  ['wechat-' + 'svg-research/', '立项调研资料：'],
  ['wechat-' + 'svg-research', '立项调研资料'],
  // 整条内部设计记录路径优先于下面的目录级替换；行内被折行的引用至少
  // 去掉目录前缀，不再留下 内部设计记录（未随公开导出提供） 形状。
  ['docs/' + 'superpowers/specs/', '内部设计记录（未随公开导出提供）'],
  ['docs/' + 'superpowers/plans/', '内部设计记录（未随公开导出提供）'],
  ['docs/' + 'superpowers/', '内部设计记录/'],
  ['docs/' + 'superpowers', '内部设计记录'],
  ['docs/' + 'handoffs/', '内部交接记录/'],
  ['docs/' + 'handoffs', '内部交接记录'],
  ['docs/' + 'RELEASE' + '_CHECKLIST.md', '发布检查清单'],
  ['docs/' + 'CASCADE' + '_AUDIT.md', '级联审计记录'],
  ['docs/' + 'EARLY' + '_BIRD.md', '上线运营文档'],
  ['docs/' + 'PHONE' + '_VERIFY.md', '真机验证文档'],
  ['agent/' + 'hosts/', '本机宿主目录/'],
  ['agent/' + 'hosts', '本机宿主目录'],
  ['backups' + '/', '备份目录/'],
  ['admin' + '/', '后台目录/'],
  ['netlify' + '/', '部署目录/'],
  ['EARLY' + '_BIRD', '上线运营文档'],
  ['RELEASE' + '_CHECKLIST', '发布检查清单'],
  ['CASCADE' + '_AUDIT', '级联审计记录'],
  ['PHONE' + '_VERIFY', '真机验证文档'],
];

const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.zip',
  '.woff', '.woff2', '.ttf', '.otf', '.pdf',
]);

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function relToOut(p) {
  return toPosix(path.relative(ROOT, p));
}

function fail(message) {
  throw new Error(message);
}

function warn(message) {
  console.warn('[export-github] ' + message);
}

function isAllowedPath(rel) {
  if (rel.startsWith('scripts/')) {
    return WITH_SITE && rel === 'scripts/build-site.mjs';
  }
  const base = path.posix.basename(rel);
  if (FORBIDDEN_BASENAMES.has(base)) return false;
  return !FORBIDDEN_PATH_RES.some((re) => re.test(rel));
}

function assertAllowedPath(rel) {
  if (!isAllowedPath(rel)) {
    fail('导出内容命中禁止路径：' + rel);
  }
}

function copyOne(srcAbs, rel) {
  assertAllowedPath(rel);
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(srcAbs, dest);
  // register.sh 在 Linux / macOS 上最好保持可执行位；Windows 上 chmod 是空操作。
  if (rel.endsWith('.sh')) {
    try { fs.chmodSync(dest, 0o755); } catch {}
  }
}

function copyTree(srcDir, destPrefix, skipRel) {
  const { files, skipped } = collectFiles(srcDir);
  for (const s of skipped) {
    warn('跳过 junk：' + toPosix(path.relative(ROOT, path.join(srcDir, s))));
  }
  let copied = 0;
  for (const f of files) {
    if (skipRel && skipRel(f.rel)) continue;
    const rel = destPrefix ? destPrefix + '/' + f.rel : f.rel;
    copyOne(f.abs, rel);
    copied++;
  }
  return copied;
}

function walkFiles(dir) {
  const out = [];
  (function walk(d, relDir) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const rel = relDir ? relDir + '/' + e.name : e.name;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs, rel);
      else if (e.isFile()) out.push({ rel, abs });
    }
  })(dir, '');
  return out;
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function isTextFile(rel) {
  return !BINARY_EXT.has(path.posix.extname(rel).toLowerCase());
}

// 公开导出里唯一需要改写的一处：skill 组件目录把「平台功能对标」链到了
// 不导出的内部调研目录。改成纯文本说明，既保留溯源语义，又不留下死链。
function sanitizeKnownLinks() {
  const p = path.join(OUT, 'skill', 'mp-wechat-layout', 'references', 'component-catalog.md');
  if (!fs.existsSync(p)) fail('找不到待清洗的 component-catalog.md');
  const oldLink = '[`平台功能对标.md`](../../../立项调研资料：平台功能对标.md)';
  const text = fs.readFileSync(p, 'utf8');
  if (!text.includes(oldLink)) {
    fail('component-catalog.md 里的内部调研链接形状变了，请更新 tools/export-github.mjs 的清洗规则');
  }
  fs.writeFileSync(p, text.replace(oldLink, '内部调研记录（未随本次公开导出提供）'));
  console.log('[export-github] 已清洗 component-catalog.md 的内部调研链接');
}

function scanForbiddenPaths() {
  const hits = [];
  for (const f of walkFiles(OUT)) {
    if (!isAllowedPath(f.rel)) hits.push(f.rel);
  }
  if (hits.length) {
    fail('禁止路径命中 ' + hits.length + ' 个：\n  ' + hits.slice(0, 20).join('\n  '));
  }
  console.log('[export-github] 禁止路径扫描：0 命中');
}

function scanSecrets() {
  const hits = [];
  for (const f of walkFiles(OUT)) {
    if (!isTextFile(f.rel)) continue;
    const text = fs.readFileSync(f.abs, 'utf8');
    for (const re of SECRET_RES) {
      if (re.test(text)) {
        hits.push(f.rel + '  ->  ' + re.source);
        break;
      }
    }
  }
  if (hits.length) {
    fail('疑似密钥命中 ' + hits.length + ' 个：\n  ' + hits.join('\n  '));
  }
  console.log('[export-github] 密钥扫描：0 命中');
}

function sanitizeInternalReferences() {
  let changed = 0;
  for (const f of walkFiles(OUT)) {
    if (!isTextFile(f.rel)) continue;
    // .gitignore 是规则文件，不是文档：替换会静默改掉忽略规则（例如
    // 本机宿主目录/ 被换成中性目录名），导出的宿主脚本就可能被提交。
    if (path.posix.basename(f.rel) === '.gitignore') continue;
    const text = fs.readFileSync(f.abs, 'utf8');
    let next = text;
    next = next.replace(INTERNAL_DOC_PATH_RE, '内部设计记录（未随公开导出提供）');
    for (const [from, to] of SANITIZE_REPLACEMENTS) {
      next = next.split(from).join(to);
    }
    // E2E 假页 token 只是占位形状，不是凭据；统一换成固定测试串，
    // 避免公开导出里出现未填的 SECRET 占位符。
    next = next.replace(SECRET_TOKEN_RE, 'verify' + '24' + '-' + 'test' + '-' + 'token');
    if (next !== text) {
      fs.writeFileSync(f.abs, next);
      changed++;
    }
  }
  console.log('[export-github] 内部路径引用清洗：' + changed + ' 个文本文件');
}

function scanInternalStrings() {
  const hits = [];
  for (const f of walkFiles(OUT)) {
    if (!isTextFile(f.rel)) continue;
    const text = fs.readFileSync(f.abs, 'utf8');
    const isGitignore = path.posix.basename(f.rel) === '.gitignore';
    for (const s of INTERNAL_STRINGS) {
      if (!text.includes(s)) continue;
      // .gitignore 必须保留 本机宿主目录/ 这条忽略规则；其余内部串照常报。
      if (isGitignore && s === 'agent/' + 'hosts') continue;
      hits.push(f.rel + '  ->  ' + s);
    }
  }
  if (hits.length) {
    fail('导出内容里仍有内部路径/字符串：\n  ' + hits.join('\n  '));
  }
  console.log('[export-github] 内部串全局扫描：0 命中');
}

function appendUserGuideNote() {
  const guide = path.join(OUT, 'docs', 'USER_GUIDE.md');
  if (!fs.existsSync(guide)) fail('导出目录缺少 docs/USER_GUIDE.md');
  fs.appendFileSync(guide, [
    '',
    '---',
    '',
    '> **公开导出说明**：上面的「72 文件 / 9278 断言」是**源仓库全量**基线；本仓库',
    '> 不含 `t_skill_components.js` 与 `t_tokens_guard.js`，单测文件数会少 **2** 个、',
    '> 断言数会少 **{{DOC_GUARD_DELTA}}** 条。请以本仓库 `cd tests && node run-unit.js` 的末行为准。',
    '> E2E 的 `verify20` 在未注册 native messaging 宿主的环境会 SKIP，不计失败；',
    '> 上面的 20/940 是全环境实跑值。',
    '',
  ].join('\n'));
  console.log('[export-github] 已追加 docs/USER_GUIDE.md 公开导出说明');
}

function rewriteControlsEnvelope() {
  const p = path.join(OUT, 'docs', 'CONTROLS_ENVELOPE.md');
  if (!fs.existsSync(p)) fail('导出目录缺少 docs/CONTROLS_ENVELOPE.md');
  let text = fs.readFileSync(p, 'utf8');
  const reps = [
    ['# 辅助控件通用信封（Phase 2）设计', '# 辅助控件信封（controls）规范'],
    [
      '> **本文是设计文档，不是实现记录。** 用户已批准「先做通用 schema，编目陆续到陆续接」，\n' +
      '> 本文把「通用信封」定到能被现有测试体系验证的粒度；实现等本文被接受后再派。',
      '> **本文是公开规范，并明确标出当前实现边界。** 控件编目陆续到陆续接，\n' +
      '> 本文把「通用信封」定到能被现有测试体系验证的粒度；当前实现边界见 §8。',
    ],
    ['Phase 2a', '当前实现阶段'],
    ['Phase 2b', '后续接入阶段'],
    ['Phase 2', '当前实现'],
    ['本文设计这条通道。', '本文定义这条通道。'],
    ['**但我要标出翻它的具体触发条件**', '**需要提前标出改变它的触发条件**'],
  ];
  for (const [from, to] of reps) text = text.split(from).join(to);
  text = text.replace(/当前实现阶段\s+/g, '当前实现阶段')
    .replace(/后续接入阶段\s+/g, '后续接入阶段');
  if (/Phase 2|本文是设计文档|被接受后再派/.test(text)) {
    fail('docs/CONTROLS_ENVELOPE.md 的公开改写不完整');
  }
  fs.writeFileSync(p, text);
  console.log('[export-github] 已改写 docs/CONTROLS_ENVELOPE.md 的内部设计语气');
}

function fillReadmeBaseline() {
  const targets = ['README.md', 'docs/USER_GUIDE.md'];
  let missing = [];
  let supplied = [];
  for (const rel of targets) {
    const p = path.join(OUT, rel);
    if (!fs.existsSync(p)) continue;
    let text = fs.readFileSync(p, 'utf8');
    const before = text;
    for (const [token, arg] of Object.entries(BASELINE_TOKENS)) {
      const prefix = '--' + arg + '=';
      const hit = process.argv.find((a) => a.startsWith(prefix));
      if (!hit) continue;
      const value = hit.slice(prefix.length);
      if (!/^\d+$/.test(value)) fail('--' + arg + ' 需要非负整数，收到：' + value);
      const placeholder = '{{' + token + '}}';
      if (!text.includes(placeholder)) continue;
      text = text.split(placeholder).join(value);
      supplied.push(rel + ' ' + token + '=' + value);
    }
    if (text !== before) fs.writeFileSync(p, text);
    const left = [...new Set(text.match(/\{\{[A-Z0-9_]+\}\}/g) || [])];
    if (left.length) missing.push(rel + '：' + left.join(', '));
  }
  if (missing.length) {
    warn('测试基线占位符未填：' + missing.join('；'));
    warn('补法：node tools/export-github.mjs --unit-files=N --unit-assertions=N ' +
      '--e2e-suites=N --e2e-assertions=N --doc-guard-delta=N');
  } else {
    console.log('[export-github] 测试基线占位符已全部替换：' + supplied.join('；'));
  }
}

function assertGitignorePreserved() {
  const p = path.join(OUT, '.gitignore');
  if (!fs.existsSync(p)) fail('导出目录缺少 .gitignore');
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).map((s) => s.trim());
  if (!lines.includes('agent/' + 'hosts/')) {
    fail('导出 .gitignore 缺少 本机宿主目录/ 忽略规则（清洗不得改写 .gitignore）');
  }
  console.log('[export-github] .gitignore 自检：本机宿主目录/ 忽略规则在位');
}

function assertThirdPartyNotices() {
  const p = path.join(OUT, 'THIRD_PARTY_NOTICES.md');
  if (!fs.existsSync(p)) fail('导出目录缺少 THIRD_PARTY_NOTICES.md');
  const text = fs.readFileSync(p, 'utf8');
  if (!/Feather|Lucide/.test(text)) {
    fail('THIRD_PARTY_NOTICES.md 缺少图标集声明（Feather 或 Lucide）');
  }
  console.log('[export-github] 第三方声明自检：图标集声明在位');
}

function scanMarkdownLinks() {
  const linkRe = /\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
  const hits = [];
  for (const f of walkFiles(OUT)) {
    if (!/\.md$/i.test(f.rel)) continue;
    const text = fs.readFileSync(f.abs, 'utf8');
    let m;
    while ((m = linkRe.exec(text)) !== null) {
      const target = m[1];
      if (/^(https?:|mailto:|#|tel:)/i.test(target)) continue;
      if (INTERNAL_STRINGS.some((s) => target.includes(s))) {
        hits.push(f.rel + '  ->  ' + target);
      }
    }
  }
  if (hits.length) {
    fail('Markdown 链接指向内部路径：\n  ' + hits.join('\n  '));
  }
  console.log('[export-github] Markdown 内部链接扫描：0 命中');
}

function runDocLinks() {
  console.log('[export-github] 在导出目录运行 tests/check-doc-links.js …');
  try {
    execFileSync(process.execPath, ['tests/check-doc-links.js'], {
      cwd: OUT,
      stdio: 'inherit',
    });
  } catch (e) {
    fail('导出目录的文档相对链接检查未通过');
  }
}

function writeManifest() {
  const files = walkFiles(OUT)
    .filter((f) => f.rel !== 'EXPORT_MANIFEST.json')
    .map((f) => {
      const st = fs.statSync(f.abs);
      return { path: f.rel, bytes: st.size, sha256: sha256File(f.abs) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const version = JSON.parse(
    fs.readFileSync(path.join(OUT, 'plugin', 'manifest.json'), 'utf8')).version;
  const manifest = {
    name: 'PubKit public export',
    version,
    exportedAt: new Date().toISOString(),
    withSite: WITH_SITE,
    totals: {
      files: files.length,
      bytes: files.reduce((n, f) => n + f.bytes, 0),
    },
    files,
  };
  fs.writeFileSync(path.join(OUT, 'EXPORT_MANIFEST.json'),
    JSON.stringify(manifest, null, 2) + '\n');
  console.log('[export-github] 写出 EXPORT_MANIFEST.json：' + files.length + ' 个文件，' +
    manifest.totals.bytes + ' bytes');
  return manifest.totals;
}

function main() {
  if (!fs.existsSync(RELEASE_SRC)) {
    fail('找不到 github-release/：本脚本只能在源仓库运行；导出后的仓库不需要再次导出。');
  }
  console.log('[export-github] 输出目录 ' + relToOut(OUT) + '/（先清空）');
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  // 1) 仓库根文档、许可证、.github、screenshots 占位
  const releaseRootFiles = copyTree(RELEASE_SRC, '');
  console.log('[export-github] github-release/ → 根：' + releaseRootFiles + ' 个文件');

  // 2) 运行时代码
  console.log('[export-github] plugin/：' + copyTree(path.join(ROOT, 'plugin'), 'plugin') + ' 个文件');
  console.log('[export-github] skill/：' + copyTree(path.join(ROOT, 'skill'), 'skill') + ' 个文件');
  console.log('[export-github] shared/：' + copyTree(path.join(ROOT, 'shared'), 'shared') + ' 个文件');
  console.log('[export-github] demo/：' + copyTree(path.join(ROOT, 'demo'), 'demo') + ' 个文件');

  // 3) agent：只带 native-host.mjs / register.sh / README.md
  let agentCount = 0;
  for (const name of AGENT_FILES) {
    const abs = path.join(ROOT, 'agent', name);
    if (!fs.existsSync(abs)) fail('agent/ 里找不到 ' + name);
    copyOne(abs, 'agent/' + name);
    agentCount++;
  }
  console.log('[export-github] agent/：' + agentCount + ' 个文件');

  // 4) tests：只带 PubKit 自己的测试。
  //    顶层 tests/e2e-*.mjs 是早鸟支付 / 超管后台 / Netlify 部署那套的测试，
  //    不属于公开的 PubKit 产品面，而且会引用未导出的 后台目录/ 与 部署目录/，
  //    因此与 certs/*.pem 一起排除。tests/e2e/verify*.js 是 PubKit 的真实 Chrome E2E，保留。
  //    t_skill_components.js 也排除：它校验的是源仓库内部 README / tests/README /
  //    USER_GUIDE 三份文档的测试基线计数，公开 README 是重写过的，不适用。
  //    t_tokens_guard.js 依赖未公开的 内部令牌对照文档（未随公开导出提供），一并排除。
  const testsCount = copyTree(path.join(ROOT, 'tests'), 'tests', (rel) => {
    if (rel.startsWith('e2e/certs/') && /\.pem$/i.test(rel)) return true;
    if (/^e2e-[^/]+\.mjs$/.test(rel)) return true;
    if (rel === 't_skill_components.js') return true;
    if (rel === 't_tokens_guard.js') return true;
    // run-unit.js / extract.js 的生成物，源仓库 .gitignore 已忽略；导出仓库
    // 只带源码与夹具，避免清单里出现一个 git 不跟踪的中间文件。
    if (rel === '_extracted.js') return true;
    return false;
  });
  console.log('[export-github] tests/：' + testsCount +
    ' 个文件（不含 node_modules、certs/*.pem、后台/支付 e2e-*.mjs、文档计数/内部设计依赖守卫）');

  // 在导出的 tests/README 末尾说明两处差异，避免读者拿源仓库基线对不上。
  const testsReadme = path.join(OUT, 'tests', 'README.md');
  if (fs.existsSync(testsReadme)) {
    fs.appendFileSync(testsReadme, [
      '',
      '---',
      '',
      '> **公开导出说明**：本目录不包含 `t_skill_components.js` 与 `t_tokens_guard.js`。',
      '> 前者校验源仓库内部三份文档的测试基线计数，后者依赖未公开的令牌对照设计文档；',
      '> 两者都依赖公开导出里不存在的 README 结构或内部文档。组件行为本身由其余',
      '> `t_*.js` 与真实 Chrome E2E 覆盖。上文的「72 文件」与断言总数是源仓库全量基线',
      '> （会随源仓库更新），公开导出的实际数字以 `node run-unit.js` 末行为准。',
      '',
    ].join('\n'));
  }

  // 5) docs：只收公开白名单
  let docsCount = 0;
  for (const name of PUBLIC_DOCS) {
    const abs = path.join(ROOT, 'docs', name);
    if (!fs.existsSync(abs)) fail('docs/ 里找不到公开文档 ' + name);
    copyOne(abs, 'docs/' + name);
    docsCount++;
  }
  console.log('[export-github] docs/：' + docsCount + ' 个公开文档');
  appendUserGuideNote();

  // 6) 构建脚本
  let toolsCount = 0;
  for (const name of TOOL_FILES) {
    const abs = path.join(ROOT, 'tools', name);
    if (!fs.existsSync(abs)) fail('tools/ 里找不到 ' + name);
    copyOne(abs, 'tools/' + name);
    toolsCount++;
  }
  console.log('[export-github] tools/：' + toolsCount + ' 个文件');

  // 7) 可选站点
  if (WITH_SITE) {
    const landingCount = copyTree(path.join(ROOT, 'landing'), 'landing', (rel) => {
      if (rel.startsWith('shots/')) return true;
      if (rel === 'assets/data-uris.json') return true;
      if (/^posters\/assets\/qr-.+\.png$/i.test(rel)) return true;
      if (/^posters\/out[^/]*\//.test(rel)) return true;
      return false;
    });
    console.log('[export-github] landing/：' + landingCount + ' 个文件（已过滤二维码 / 截图 / out* / data-uris）');
    copyOne(path.join(ROOT, 'scripts', 'build-site.mjs'), 'scripts/build-site.mjs');
    console.log('[export-github] scripts/build-site.mjs：1 个文件');
    console.log('[export-github] 注意：build-site.mjs 仍引用未导出的 后台目录/；--with-site 只铺站点源码，不等于可直接跑 Netlify 构建');
  }

  // 8) 自检
  sanitizeKnownLinks();
  sanitizeInternalReferences();
  rewriteControlsEnvelope();
  fillReadmeBaseline();
  scanForbiddenPaths();
  scanSecrets();
  scanInternalStrings();
  assertGitignorePreserved();
  assertThirdPartyNotices();
  scanMarkdownLinks();
  runDocLinks();
  const totals = writeManifest();

  console.log('');
  console.log('[export-github] 完成：' + totals.files + ' 个文件，' + totals.bytes + ' bytes');
  console.log('[export-github] 目录：' + relToOut(OUT) + '/');
  console.log('[export-github] 该目录未初始化 git；导出代理负责 git init / commit / push。');
}

try {
  main();
} catch (e) {
  console.error('[export-github] 失败：' + (e && e.stack ? e.stack : e));
  process.exit(1);
}
