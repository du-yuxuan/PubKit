#!/usr/bin/env node
/* 组「总压缩包」：插件 + Skill + agent + 文档 + 安装说明，一个 zip 交付。
 *
 * 用法：node tools/build-bundle.mjs [--public]
 *
 *   --public  文档只收 tools/public-docs.json 里的公开白名单（与
 *             tools/export-github.mjs 共用同一份清单）。默认仍收 docs/ 顶层
 *             全部 .md，保持原行为不变。
 *
 * 复用而非重写：zip writer（writeZip）、junk 过滤（collectFiles）、解包回读
 * （verifyZip）全部从 ./build-release.mjs import——同一套实现，不再抄一份。
 * build-release.mjs 顶部的 invokedDirectly 守卫保证 import 它不会触发整场构建。
 *
 * 内部结构（务必保持这个形状）：
 *   extension/             ← plugin/ 的全部内容（manifest.json 在 extension/manifest.json）
 *   skill/pubkit/          ← skill/pubkit/ 全部内容
 *   agent/                 ← native-host.mjs / register.sh / README.md（**不含** 本机宿主目录/）
 *   docs/                  ← docs/ 顶层 .md（**不含** 内部交接记录/ 与 内部设计记录/）
 *   安装说明.md             ← tools/install-note.md（面向没看过仓库的人）
 * 不含站点（site/、落地页、admin 后台都不要），也不含外部排版 skill。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeZip, collectFiles, verifyZip } from './build-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = path.join(ROOT, 'release');
const INSTALL_NOTE_SRC = path.join(ROOT, 'tools', 'install-note.md');
const PUBLIC_DOCS_SRC = path.join(ROOT, 'tools', 'public-docs.json');
const PUBLIC_ONLY = process.argv.includes('--public');

// 许可证 / 商用授权 / 第三方声明随完整包根分发：PolyForm Noncommercial 的
// Notices 条款要求每个拿到副本的人也拿到条款与 Required Notice。源码 monorepo
// 里这些文件在 github-release/，公开导出仓库里在根目录；两处都认。
const LEGAL_FILES = ['LICENSE', 'COMMERCIAL.md', 'THIRD_PARTY_NOTICES.md'];

function resolveRepoFile(name) {
  const candidates = [path.join(ROOT, name), path.join(ROOT, 'github-release', name)];
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) {
    throw new Error('找不到 ' + name + '（应在仓库根或 github-release/）');
  }
  return hit;
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

const version = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'plugin', 'manifest.json'), 'utf8')).version;
if (typeof version !== 'string' || !version) {
  throw new Error('读不到 plugin/manifest.json 的 version');
}

let PUBLIC_DOC_FILES = null;
if (PUBLIC_ONLY) {
  PUBLIC_DOC_FILES = JSON.parse(fs.readFileSync(PUBLIC_DOCS_SRC, 'utf8')).files;
  if (!Array.isArray(PUBLIC_DOC_FILES) || !PUBLIC_DOC_FILES.length) {
    throw new Error(PUBLIC_DOCS_SRC + ' 的 files 必须是非空数组');
  }
}

// agent/ 只带这三个文件：native-host.mjs + register.sh + README.md。
// 明确排除 本机宿主目录/（按每台机器生成的注册产物）以及两个按机器生成/残留的
// 陈旧文件（pubkit-host.sh 是旧版 register.sh 写在 agent/ 根的 wrapper，
// native-host.mjs.skill-copy 是历史副本）——它们都不进发布件。
const AGENT_FILES = ['native-host.mjs', 'register.sh', 'README.md'];

function withPrefix(prefix, files) {
  return files.map((f) => ({ rel: prefix + '/' + f.rel, abs: f.abs }));
}

function collectTopLevelMd(dir, onlyNames) {
  const names = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => e.name)
    .sort();

  if (!onlyNames) {
    return names.map((name) => ({ rel: name, abs: path.join(dir, name) }));
  }

  // --public：白名单是唯一事实源（tools/public-docs.json）。缺文件直接报错，
  // 不静默少收——发布包的文档清单不该在没人注意的时候缩水。
  // docs/public/<name> 存在时优先用公开变体（与 export-github.mjs 一致）。
  const present = new Set(names);
  const missing = onlyNames.filter((name) => !present.has(name));
  if (missing.length) {
    throw new Error('tools/public-docs.json 里的文件在 docs/ 中不存在：' + missing.join(', '));
  }
  return onlyNames.slice().sort().map((name) => {
    const publicVariant = path.join(dir, 'public', name);
    const abs = fs.existsSync(publicVariant) ? publicVariant : path.join(dir, name);
    return { rel: name, abs };
  });
}

// 安装说明写到临时文件（writeZip 只从磁盘读），回读校验通过后再删。
const installTmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-bundle-')),
  '安装说明.md');
fs.writeFileSync(installTmp, fs.readFileSync(INSTALL_NOTE_SRC));

const entries = [];
const sections = [];

{
  const { files, skipped } = collectFiles(path.join(ROOT, 'plugin'));
  for (const s of skipped) console.warn('[build-bundle] 跳过 junk：plugin/' + s);
  if (!files.some((f) => f.rel === 'manifest.json')) {
    throw new Error('plugin/ 里没有 manifest.json');
  }
  entries.push(...withPrefix('extension', files));
  sections.push(['extension/', files.length]);
}
{
  const { files } = collectFiles(path.join(ROOT, 'skill', 'pubkit'));
  if (!files.some((f) => f.rel === 'SKILL.md')) throw new Error('skill/pubkit/ 里没有 SKILL.md');
  if (!files.some((f) => f.rel === 'lib/shared/push.js')) {
    throw new Error('skill/pubkit/lib/shared/push.js 缺失（共享投递实现必须随包）');
  }
  entries.push(...withPrefix('skill/pubkit', files));
  sections.push(['skill/pubkit/', files.length]);
}
{
  const agentDir = path.join(ROOT, 'agent');
  const picked = AGENT_FILES.map((name) => {
    const abs = path.join(agentDir, name);
    if (!fs.existsSync(abs)) throw new Error('agent/ 里找不到 ' + name);
    return { rel: 'agent/' + name, abs };
  });
  entries.push(...picked);
  sections.push(['agent/', picked.length]);
}
{
  const docs = collectTopLevelMd(path.join(ROOT, 'docs'), PUBLIC_DOC_FILES);
  entries.push(...withPrefix('docs', docs));
  sections.push([PUBLIC_ONLY ? 'docs/ (public)' : 'docs/', docs.length]);
}
{
  const legal = LEGAL_FILES.map((name) => ({ rel: name, abs: resolveRepoFile(name) }));
  entries.push(...legal);
  sections.push(['LICENSE / COMMERCIAL / THIRD_PARTY', legal.length]);
}
entries.push({ rel: '安装说明.md', abs: installTmp });
sections.push(['安装说明.md', 1]);

// ── 结构自检：必须存在 / 必须不存在 ─────────────────────────────────────
const rels = new Set(entries.map((e) => e.rel));
if (rels.size !== entries.length) {
  throw new Error('总包里有重复文件路径');
}
const mustHave = [
  'extension/manifest.json',
  'skill/pubkit/SKILL.md',
  'skill/pubkit/lib/shared/push.js',
  'agent/native-host.mjs',
  'agent/register.sh',
  'agent/README.md',
  '安装说明.md',
  ...LEGAL_FILES,
];
for (const m of mustHave) {
  if (!rels.has(m)) throw new Error('总包缺少必需文件：' + m);
}
const mustNotHave = [
  'agent/' + 'hosts',
  'site',
  'docs/' + 'handoffs',
  'docs/' + 'superpowers',
  'skill/' + 'mp-wechat-layout',
];
for (const bad of mustNotHave) {
  const hit = entries.find((e) => e.rel === bad || e.rel.startsWith(bad + '/'));
  if (hit) throw new Error('总包混入了应排除的路径：' + hit.rel);
}

const out = path.join(RELEASE, 'PubKit-' + version + '-complete.zip');
writeZip(out, entries);
let verified;
try {
  const v = verifyZip(out, entries);
  verified = v.tool + ' 解包回读 ' + v.files + ' 个文件逐字节一致';
} finally {
  fs.rmSync(path.dirname(installTmp), { recursive: true, force: true });
}

// build-release 先写 RELEASE_MANIFEST.json（扩展 + Skill）。完整包在它之后
// 才生成，所以在这里把完整包追加进去，保证 Release 附带的清单覆盖三个 zip。
// 重复跑 build-bundle 时按 name 替换，不堆重复条目。
const manifestPath = path.join(RELEASE, 'RELEASE_MANIFEST.json');
const bundleArtifact = {
  name: path.basename(out),
  kind: 'zip',
  path: path.basename(out),
  source: 'extension/ + skill/pubkit/ + agent/ + docs/ + 安装说明.md + ' + LEGAL_FILES.join(' / '),
  bytes: fs.statSync(out).size,
  files: entries.length,
  sha256: sha256File(out),
};
let manifest;
if (fs.existsSync(manifestPath)) {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} else {
  console.warn('[build-bundle] 警告：release/RELEASE_MANIFEST.json 不存在，先写一份只含完整包的清单；' +
    '正常发布流程应先跑 build-release.mjs');
  manifest = { name: 'PubKit release', version, artifacts: [] };
}
manifest.version = version;
manifest.artifacts = (Array.isArray(manifest.artifacts) ? manifest.artifacts : [])
  .filter((a) => a.name !== bundleArtifact.name);
manifest.artifacts.push(bundleArtifact);
manifest.builtAt = new Date().toISOString();
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log('[build-bundle] RELEASE_MANIFEST.json 已纳入完整包（共 ' +
  manifest.artifacts.length + ' 个 zip 产物）');

console.log('[build-bundle] 版本 ' + version + '（来源 plugin/manifest.json）');
if (PUBLIC_ONLY) {
  console.log('[build-bundle] --public：docs/ 只收 tools/public-docs.json 的 ' +
    PUBLIC_DOC_FILES.length + ' 份公开文档');
}
console.log('[build-bundle] 写出 ' + rel(out) + '：' + entries.length + ' 个文件，' +
  fs.statSync(out).size + ' bytes，' + verified);
console.log('[build-bundle] 内部结构：');
for (const [name, n] of sections) {
  console.log('    ' + name.padEnd(26) + String(n).padStart(3) + ' 个文件');
}
