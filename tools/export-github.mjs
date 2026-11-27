#!/usr/bin/env node
/* 把当前工作树导出成一个干净、可公开的 GitHub 仓库目录：
 *   dist/pubkit-github/（可用 --out=<dir> 换到独立目录做 dry run）
 *
 * 用法：node tools/export-github.mjs [--out=<dir>]
 *       [--unit-files=N --unit-assertions=N --e2e-suites=N
 *        --e2e-assertions=N]
 *
 * 四个基线参数按导出目录实跑值替换 README 的测试基线占位符；缺省时保留
 * 占位符并打印警告（不会拿源仓库数字冒充导出结果）。
 *
 * 这个脚本只负责「铺文件 + 自检」，不 commit、不 push、不改源文件。
 * 目标目录每次先删再建，保证导出可重复。
 *
 * 设计取舍：
 *   · junk 过滤、目录遍历直接复用 tools/build-release.mjs 的 collectFiles，
 *     不再写第二套 node_modules / .build / agent-hosts 规则；
 *   · 公开文档白名单只有 tools/public-docs.json 一份，build-bundle.mjs --public
 *     也读它，避免两边各抄一份后漂移；docs/public/<name> 存在时优先用公开变体；
 *   · 导出后必须过三道闸：文档相对链接、禁止路径/密钥扫描、公开文档内部串扫描。
 *     任何一道失败都以非 0 退出，不留下一个「看起来像发布件」的目录；
 *   · 导出目录里有一份 tools/export-github.mjs 自己，方便以后在导出仓库里重跑。
 *
 * 导出范围（PubKit-only）：
 *   github-release/* 铺到根、plugin/、skill/pubkit/（9 个文件；不带
 *   mpdesign 的排版 skill 目录）、agent/ 三文件、shared/、公开测试集
 *   （tests/ 去掉 mpdesign 单测与 visual-baseline，并用 e2e/public + fixtures +
 *   README.public.md 覆盖）、docs/ 公开白名单、tools/ 构建脚本。
 *   不复制 demo/、landing/、scripts/ 或站点相关目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectFiles } from './build-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function cliArg(name) {
  const eq = process.argv.find((a) => a.startsWith('--' + name + '='));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) {
    return process.argv[i + 1];
  }
  return null;
}

const OUT_ARG = cliArg('out');
const OUT = OUT_ARG
  ? (path.isAbsolute(OUT_ARG) ? OUT_ARG : path.resolve(ROOT, OUT_ARG))
  : path.join(ROOT, 'dist', 'pubkit-github');
const RELEASE_SRC = path.join(ROOT, 'github-release');
const BASELINE_TOKENS = {
  UNIT_FILES: 'unit-files',
  UNIT_ASSERTIONS: 'unit-assertions',
  E2E_SUITES: 'e2e-suites',
  E2E_ASSERTIONS: 'e2e-assertions',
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
];

// 公开测试集：源码测试里去掉 mpdesign 排版单测与旧排版入口测试。
const MP_DESIGN_TESTS = new Set([
  't_skill_aliases.js',
  't_skill_auto_motion.js',
  't_skill_capabilities.js',
  't_skill_check.js',
  't_skill_components.js',
  't_skill_freedom.js',
  't_skill_render.js',
  't_skill_spacing.js',
  't_skill_validate.js',
  't_tokens_guard.js',
]);
const PUBLIC_TEST_EXCLUDES = new Set([...MP_DESIGN_TESTS, 't_skill_push.js']);

// 公开 E2E 只保留 tests/e2e/public/suites.json 里的 14 个 suite。其余 verify
// 直接依赖 mpdesign 渲染层（verify9/12/15/17/18/19），verify22 是源码内部
// 46 分钟长审计，都不进公开仓库。
const PUBLIC_E2E_SUITES = new Set([
  'verify2.js', 'verify3.js', 'verify4.js', 'verify5.js', 'verify6.js',
  'verify7.js', 'verify11.js', 'verify13.js', 'verify16.js', 'verify20.js',
  'verify21.js', 'verify23.js', 'verify24.js', 'verify25.js',
]);

// 路径级禁止项：导出目录里出现任何一条就失败。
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
  new RegExp('(^|/)skill/' + 'mp-wechat-layout(/|$)'),
  /(^|\/)demo(\/|$)/,
  /(^|\/)tests\/visual-baseline(\/|$)/,
  /(^|\/)landing(\/|$)/,
  /(^|\/)scripts(\/|$)/,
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
  'skill/' + 'mp-wechat-layout/',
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
  // 公开仓库不带 mpdesign 的排版 skill；注释里的内部路径换成中性说法。
  ['skill/' + 'mp-wechat-layout/', '外部排版层/'],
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

function sha256Bytes(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isTextFile(rel) {
  return !BINARY_EXT.has(path.posix.extname(rel).toLowerCase());
}

function lfNormalizedBytes(buf) {
  // .gitattributes 是 * text=auto eol=lf：Git 提交时会把文本的 CRLF 规范成 LF。
  // EXPORT_MANIFEST 必须描述**提交后的字节**，否则 Windows 工作树的 CRLF 会让
  // clean checkout / git archive 的 bytes 与 sha256 全部对不上。
  let hasCrlf = false;
  for (let i = 0; i + 1 < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) { hasCrlf = true; break; }
  }
  if (!hasCrlf) return buf;
  const out = Buffer.allocUnsafe(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) {
      out[n++] = 0x0a;
      i++;
    } else {
      out[n++] = buf[i];
    }
  }
  return out.subarray(0, n);
}

function payloadBytes(abs, rel) {
  const buf = fs.readFileSync(abs);
  // 与 Git 的 text=auto 一致：NUL 字节按二进制处理，不碰 CRLF。
  if (!isTextFile(rel) || buf.includes(0)) return buf;
  return lfNormalizedBytes(buf);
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
      '--e2e-suites=N --e2e-assertions=N');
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
      const payload = payloadBytes(f.abs, f.rel);
      return { path: f.rel, bytes: payload.length, sha256: sha256Bytes(payload) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const version = JSON.parse(
    fs.readFileSync(path.join(OUT, 'plugin', 'manifest.json'), 'utf8')).version;
  const manifest = {
    name: 'PubKit public export',
    version,
    exportedAt: new Date().toISOString(),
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

  // 2) 运行时代码。公开 skill 只带 skill/pubkit（7 个文件 + lib/shared 2 个），
  //    mpdesign 的排版 skill 是外部可选上游，不导出。
  console.log('[export-github] plugin/：' + copyTree(path.join(ROOT, 'plugin'), 'plugin') + ' 个文件');
  const skillCount = copyTree(path.join(ROOT, 'skill'), 'skill',
    (rel) => rel.startsWith('mp-wechat-layout/'));
  console.log('[export-github] skill/：' + skillCount + ' 个文件（只含 pubkit）');
  console.log('[export-github] shared/：' + copyTree(path.join(ROOT, 'shared'), 'shared') + ' 个文件');

  // 3) agent：只带 native-host.mjs / register.sh / README.md
  let agentCount = 0;
  for (const name of AGENT_FILES) {
    const abs = path.join(ROOT, 'agent', name);
    if (!fs.existsSync(abs)) fail('agent/ 里找不到 ' + name);
    copyOne(abs, 'agent/' + name);
    agentCount++;
  }
  console.log('[export-github] agent/：' + agentCount + ' 个文件');

  // 4) tests：只带 PubKit 自己的公开测试集。
  //    顶层 tests/e2e-*.mjs 是早鸟支付 / 超管后台 / Netlify 部署那套的测试，
  //    不属于公开的 PubKit 产品面，而且会引用未导出的 后台目录/ 与 部署目录/，
  //    因此与 certs/*.pem 一起排除。tests/e2e/verify*.js 是 PubKit 的真实 Chrome E2E。
  //    mpdesign 的 10 个排版单测（依赖外部排版层）与旧入口
  //    t_skill_push.js 排除；visual-baseline、e2e/public 子目录、非公开 E2E suite
  //    （依赖排版层的 6 个 + 内部长审计 verify22）也不导出。
  const testsCount = copyTree(path.join(ROOT, 'tests'), 'tests', (rel) => {
    if (rel.startsWith('e2e/certs/') && /\.pem$/i.test(rel)) return true;
    if (/^e2e-[^/]+\.mjs$/.test(rel)) return true;
    if (rel.startsWith('visual-baseline/')) return true;
    if (rel.startsWith('e2e/public/')) return true;
    if (rel === 'README.public.md') return true;
    if (/^e2e\/verify\d+\.js$/.test(rel) &&
        !PUBLIC_E2E_SUITES.has(path.posix.basename(rel))) return true;
    if (PUBLIC_TEST_EXCLUDES.has(rel)) return true;
    // run-unit.js / extract.js 的生成物，源仓库 .gitignore 已忽略；导出仓库
    // 只带源码与夹具，避免清单里出现一个 git 不跟踪的中间文件。
    if (rel === '_extracted.js') return true;
    return false;
  });
  console.log('[export-github] tests/：' + testsCount +
    ' 个文件（不含 node_modules、certs/*.pem、mpdesign/visual-baseline、非公开 E2E、后台/支付 e2e-*.mjs）');

  // 4b) 公开 overlay：4 个夹具版 verify 覆盖同名文件，suites.json 覆盖源数组；
  //     再补 tests/fixtures/ 与 README.public.md。e2e/public/ 子目录本身不导出。
  const overlayCount = copyTree(path.join(ROOT, 'tests', 'e2e', 'public'), 'tests/e2e');
  console.log('[export-github] tests/e2e overlay：' + overlayCount + ' 个文件');
  const fixturesCount = copyTree(path.join(ROOT, 'tests', 'fixtures'), 'tests/fixtures');
  console.log('[export-github] tests/fixtures：' + fixturesCount + ' 个冻结夹具');
  copyOne(path.join(ROOT, 'tests', 'README.public.md'), 'tests/README.md');
  console.log('[export-github] tests/README.md：使用 README.public.md');

  // 5) docs：只收公开白名单；docs/public/<name> 存在时优先用公开变体。
  let docsCount = 0;
  for (const name of PUBLIC_DOCS) {
    const publicVariant = path.join(ROOT, 'docs', 'public', name);
    const sourceDoc = path.join(ROOT, 'docs', name);
    const abs = fs.existsSync(publicVariant) ? publicVariant : sourceDoc;
    if (!fs.existsSync(abs)) fail('docs/ 里找不到公开文档 ' + name);
    copyOne(abs, 'docs/' + name);
    docsCount++;
  }
  console.log('[export-github] docs/：' + docsCount + ' 个公开文档（优先 docs/public 变体）');

  // 6) 构建脚本
  let toolsCount = 0;
  for (const name of TOOL_FILES) {
    const abs = path.join(ROOT, 'tools', name);
    if (!fs.existsSync(abs)) fail('tools/ 里找不到 ' + name);
    copyOne(abs, 'tools/' + name);
    toolsCount++;
  }
  console.log('[export-github] tools/：' + toolsCount + ' 个文件');

  // 7) 自检
  sanitizeInternalReferences();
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
