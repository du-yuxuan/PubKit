#!/usr/bin/env node
/* 产出可发布件：扩展 + 一个 Skill zip / 站点包 / RELEASE_MANIFEST.json。
 *
 * 用法：node tools/build-release.mjs [--no-verify] [--no-site]
 *   默认会对每个 zip 做「解包回读」校验（见下）；--no-verify 只在没有可用
 *   解压工具的机器上兜底，正常发布流程不要关。
 *   --no-site 跳过 scripts/build-site.mjs 与 site/ 复制，仍然打两个 zip +
 *   RELEASE_MANIFEST.json；用于公开源码仓库这种不带站点部署面的发布。
 *   默认行为（不带 --no-site）保持不变。
 *
 * 为什么版本号只从 plugin/manifest.json 读：
 *   版本号有且只有一个事实源。popup 的 <h1> 是它的镜像（tests/t_popup.js
 *   会断言两者一致），所以这里再抄一份字面量只会多一个漂移点。升版本是
 *   发布决策，不是构建脚本的职责——脚本只负责把 manifest 里的值带进文件名。
 *
 * 为什么自己写 zip，不用 npm 包，也不用 PowerShell Compress-Archive：
 *   · 仓库几乎没有运行时依赖（根 package.json 只有 @部署目录/blobs），为一次
 *     打包引入 archiver / adm-zip 等于给发布链加一棵供应链树；
 *   · Compress-Archive 只有 Windows 有。这个仓库之前在 macOS 上开发，构建
 *     脚本不能把「在哪台机器上打包」变成隐含前提；
 *   · zip 的 store/deflate 子集很小（本地头 + 中央目录 + EOCD），用 Node 的
 *     zlib.deflateRawSync 就够。没有 Zip64：两个 zip 的体积离 4GB 差着几个
 *     数量级，真超了脚本会明确报错，而不是写出一个坏包。
 *
 * 为什么 zip 里的时间戳固定为 1980-01-01：
 *   文件 mtime 会随 checkout / 拷贝而变，写进 zip 就导致同一份源码打出的
 *   字节不同。固定时间戳之后，同一份源码跑两次得到**逐字节相同**的 zip；
 *   RELEASE_MANIFEST.json 里另有真实的 UTC 构建时间，需要审计时看那里。
 *
 * 为什么拒绝打包 junk（node_modules / .git / .build / .DS_Store / *.log /
 * .env / 本机宿主目录）：
 *   · node_modules 是几万文件的本机状态，进包只会让「扩展装不上」变得难查；
 *   · 本机宿主目录/ 是 agent/register.sh 按**本机**生成的宿主注册产物，里面
 *     烤着本机 node 绝对路径与扩展 ID，换台机器就是错的；
 *   · .env 是密钥；.DS_Store / *.log / .build 是编辑器与构建的噪音。
 *   被跳过的条目会逐条打印——静默丢文件比打错包更难查。
 *
 * 为什么站点包是「复制 public/」而不是「移动」：
 *   public/ 是 scripts/build-site.mjs 的产物（也是 Netlify 的部署面）。
 *   移动会把它从仓库根抹掉，下一次本地起服务 / netlify dev 就少一层；
 *   复制则让两边各自可用，代价只是多占一份磁盘（约 5MB）。
 *
 * 为什么默认把每个 zip 解回来逐字节比对：
 *   「看起来能解压」和「真能解压」是两件事。手写 zip 最容易错的是中央目录
 *   偏移、CRC、EOCD 计数——这些错了以后资源管理器可能只报一句「压缩包无效」。
 *   所以每次构建都用系统解压器（Windows: Expand-Archive；其它平台:
 *   unzip，退回 tar）解到临时目录，按相对路径集合 + SHA-256 与来源比对。
 *   这一步不过，构建就失败，不会留下一个「看着像发布件」的坏包。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ── 路径：一切从脚本自身位置派生（import.meta.url），不看 cwd ────────────
// 从仓库根跑、从 tools/ 里跑、从别的目录跑，产物必须一模一样。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = path.join(ROOT, 'release');
const PUBLIC = path.join(ROOT, 'public');

const SRC = {
  extension: path.join(ROOT, 'plugin'),
  pubkitSkill: path.join(ROOT, 'skill', 'pubkit'),
};

// 许可证 / 第三方声明随 zip 分发。PolyForm Noncommercial 的 Notices 条款要求
// 每个拿到副本的人也拿到条款与 Required Notice；扩展 / Skill 单独下载时没有
// 仓库根文档，所以直接放进 zip 根。源码 monorepo 里这些文件在 github-release/，
// 公开导出仓库里在根目录；两处都认，避免同一份构建脚本在两个树里行为不一致。
const LEGAL_FILES = {
  license: 'LICENSE',
  commercial: 'COMMERCIAL.md',
  thirdParty: 'THIRD_PARTY_NOTICES.md',
};

function resolveRepoFile(name) {
  const candidates = [path.join(ROOT, name), path.join(ROOT, 'github-release', name)];
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) {
    throw new Error('找不到 ' + name + '（应在仓库根或 github-release/）');
  }
  return hit;
}

function legalEntry(name) {
  return { rel: name, abs: resolveRepoFile(name) };
}

const VERIFY = !process.argv.includes('--no-verify');
const NO_SITE = process.argv.includes('--no-site');

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

// ── junk 过滤 ────────────────────────────────────────────────────────────
// 目录名级：本机状态 / 中间产物，任何一层出现都不打。
const SKIP_DIRS = new Set(['.git', 'node_modules', '.build', '.cache']);
// 文件级：系统噪音 + 密钥 + 日志/临时文件。
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', '.env']);
const SKIP_FILE_RE = /\.(log|tmp|swp)$/i;
// 路径级：本机宿主目录/ 是按本机生成的宿主注册产物（见文件头）。
// 当前产物都不打 agent/，这条是给「以后把 agent/ 加进来源」留的闸。
const SKIP_PATHS = new Set(['本机宿主目录']);

function collectFiles(srcDir) {
  const files = [];
  const skipped = [];
  (function walk(dir, relDir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const e of entries) {
      const relPath = relDir ? relDir + '/' + e.name : e.name;
      const abs = path.join(dir, e.name);
      // 不跟符号链接：链接可能指向来源目录之外，打进去等于把没审过的文件
      // 悄悄发布出去。插件 / skill 目录里目前没有链接，遇到就报错。
      if (e.isSymbolicLink()) {
        throw new Error('拒绝打包符号链接：' + rel(abs) + '（可能指向来源目录之外）');
      }
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || SKIP_PATHS.has(relPath)) {
          skipped.push(relPath + '/');
          continue;
        }
        walk(abs, relPath);
      } else if (e.isFile()) {
        if (SKIP_FILES.has(e.name) || SKIP_FILE_RE.test(e.name)) {
          skipped.push(relPath);
          continue;
        }
        files.push({ rel: relPath, abs });
      }
    }
  })(srcDir, '');
  return { files, skipped };
}

function warnSkipped(srcDir, skipped) {
  for (const s of skipped) {
    // 目录在 collectFiles 里带尾斜杠，这里别再补一个，免得打印出 `foo//`。
    const clean = s.replace(/\/+$/, '');
    console.warn('[build-release] 跳过 junk：' + rel(srcDir) + '/' + clean +
      (s.endsWith('/') ? '/' : ''));
  }
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// ── CRC-32（zip 用的 IEEE 802.3 多项式，反射式）────────────────────────────
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ── 最小 zip writer（store + deflate，无 Zip64、无加密）────────────────────
// 结构：每个文件一个本地头 + 数据，最后是中央目录 + EOCD。
// 文件名统一 UTF-8（通用标志位 bit 11），路径分隔符统一 '/'。
const DOS_TIME = 0;        // 00:00:00
const DOS_DATE = 0x0021;   // 1980-01-01（DOS 日期从 1980 起算）

function writeZip(zipPath, files) {
  if (files.length > 0xFFFF) {
    throw new Error('文件数 ' + files.length + ' 超过 65535，需要 Zip64（本脚本未实现）');
  }
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const f of files) {
    const data = fs.readFileSync(f.abs);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    // 小文件 / 已压缩内容 deflate 反而更大，这种情况用 store（method 0）。
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const name = Buffer.from(f.rel, 'utf8');
    const crc = crc32(data);
    if (offset > 0xFFFFFFFF) {
      throw new Error('zip 偏移超过 4GB，需要 Zip64（本脚本未实现）');
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);   // 本地文件头签名
    local.writeUInt16LE(20, 4);           // 解压所需版本 2.0
    local.writeUInt16LE(0x0800, 6);       // bit 11：文件名是 UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);           // extra 长度
    localChunks.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // 中央目录头签名
    central.writeUInt16LE(20, 4);         // version made by（MS-DOS）
    central.writeUInt16LE(20, 6);         // version needed
    central.writeUInt16LE(0x0800, 8);     // UTF-8 标志
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);         // extra
    central.writeUInt16LE(0, 32);         // comment
    central.writeUInt16LE(0, 34);         // 起始磁盘号
    central.writeUInt16LE(0, 36);         // internal attrs
    central.writeUInt32LE(0, 38);         // external attrs（DOS 普通文件）
    central.writeUInt32LE(offset, 42);    // 本地头偏移
    centralChunks.push(central, name);

    offset += local.length + name.length + payload.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  if (offset > 0xFFFFFFFF || centralDir.length > 0xFFFFFFFF) {
    throw new Error('zip 偏移或中央目录超过 4GB，需要 Zip64（本脚本未实现）');
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);      // EOCD 签名
  eocd.writeUInt16LE(0, 4);               // 本磁盘号
  eocd.writeUInt16LE(0, 6);               // 中央目录起始磁盘号
  eocd.writeUInt16LE(files.length, 8);    // 本磁盘条目数
  eocd.writeUInt16LE(files.length, 10);   // 总条目数
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);         // 中央目录偏移
  eocd.writeUInt16LE(0, 20);              // comment 长度

  fs.writeFileSync(zipPath, Buffer.concat(localChunks.concat([centralDir, eocd])));
}

// ── 解包回读：用系统解压器，验证「真的能打开」────────────────────────────
// Windows 用 Expand-Archive（Windows 自带的 ZIP 实现）；其它平台用 unzip，
// 没有就退回 tar（libarchive 认 zip）。unzip 存在但解失败时不回退——那说明
// 包真的有问题，换工具成功只会掩盖它。
function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference="Stop"; Expand-Archive -LiteralPath ' + q(zipPath) +
      ' -DestinationPath ' + q(destDir) + ' -Force',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    return 'Expand-Archive';
  }
  try {
    execFileSync('unzip', ['-q', zipPath, '-d', destDir], { stdio: ['ignore', 'pipe', 'pipe'] });
    return 'unzip';
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  execFileSync('tar', ['-xf', zipPath, '-C', destDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  return 'tar';
}

function walkExtracted(dir) {
  const out = [];
  (function walk(d, relDir) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const relPath = relDir ? relDir + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), relPath);
      else out.push(relPath);
    }
  })(dir, '');
  return out.sort();
}

function verifyZip(zipPath, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-release-verify-'));
  try {
    const tool = extractZip(zipPath, tmp);
    const want = files.map((f) => f.rel).sort();
    const got = walkExtracted(tmp);
    const missing = want.filter((x) => !got.includes(x));
    const extra = got.filter((x) => !want.includes(x));
    if (missing.length || extra.length) {
      throw new Error('解包文件集与来源不一致（缺 ' + JSON.stringify(missing) +
        '，多 ' + JSON.stringify(extra) + '）');
    }
    for (const f of files) {
      const a = sha256File(f.abs);
      const b = sha256File(path.join(tmp, f.rel));
      if (a !== b) throw new Error('解包内容与来源不一致：' + f.rel);
    }
    return { tool, files: files.length };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ── 构建步骤 ─────────────────────────────────────────────────────────────
function readVersion() {
  const p = path.join(SRC.extension, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error('读不到 ' + rel(p) + '：' + e.message);
  }
  if (typeof manifest.version !== 'string' || !/^\d+(\.\d+){0,3}$/.test(manifest.version)) {
    throw new Error(rel(p) + ' 的 version 不是可用的版本号：' + JSON.stringify(manifest.version));
  }
  return manifest.version;
}

function readGitCommit() {
  // 只读命令：不 add / 不 commit / 不改工作区。
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch (e) {
    console.warn('[build-release] 警告：git rev-parse HEAD 失败，清单里记 unknown（' +
      String(e.message).split('\n')[0] + '）');
    return 'unknown';
  }
}

function buildSite() {
  // 站点包不重实现：直接调仓库里那条唯一的事实源脚本。
  // 它会 rm -rf public/ 再重建，所以这里不需要自己清。
  console.log('[build-release] 调用 scripts/build-site.mjs 重建 public/ …');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-site.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (!fs.existsSync(path.join(PUBLIC, 'index.html'))) {
    throw new Error('scripts/build-site.mjs 跑完仍没有 public/index.html');
  }
}

function copyTree(srcDir, destDir) {
  const { files, skipped } = collectFiles(srcDir);
  warnSkipped(srcDir, skipped);
  fs.mkdirSync(destDir, { recursive: true });
  for (const f of files) {
    const out = path.join(destDir, f.rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(f.abs, out);
  }
  return files;
}

function dirStats(dir) {
  const { files } = collectFiles(dir);
  return {
    files: files.length,
    bytes: files.reduce((n, f) => n + fs.statSync(f.abs).size, 0),
  };
}

function addZip(name, srcDir, mustHave, extraFiles = []) {
  const { files, skipped } = collectFiles(srcDir);
  warnSkipped(srcDir, skipped);
  if (!files.length) throw new Error('来源目录为空：' + rel(srcDir));
  if (mustHave && !files.some((f) => f.rel === mustHave)) {
    throw new Error(rel(srcDir) + ' 里找不到 ' + mustHave + '（zip 根目录结构不对）');
  }
  const allFiles = files.concat(extraFiles);
  const seen = new Set();
  for (const f of allFiles) {
    if (seen.has(f.rel)) throw new Error(name + ' 里有重复文件：' + f.rel);
    seen.add(f.rel);
  }
  const out = path.join(RELEASE, name);
  writeZip(out, allFiles);
  let verified = '';
  if (VERIFY) {
    const v = verifyZip(out, allFiles);
    verified = '，' + v.tool + ' 解包回读 ' + v.files + ' 个文件逐字节一致';
  } else {
    verified = '，未做解包回读（--no-verify）';
  }
  console.log('[build-release] 写出 ' + name + '：' + allFiles.length + ' 个文件，' +
    fs.statSync(out).size + ' bytes' + verified);
  const source = rel(srcDir) + '/' +
    (extraFiles.length ? ' + ' + extraFiles.map((f) => f.rel).join(' + ') : '');
  return {
    name,
    kind: 'zip',
    path: name,
    source,
    bytes: fs.statSync(out).size,
    files: allFiles.length,
    sha256: sha256File(out),
  };
}

function main() {
  const version = readVersion();
  const gitCommit = readGitCommit();

  console.log('[build-release] 版本 ' + version + '（来源 plugin/manifest.json）');
  console.log('[build-release] 输出目录 ' + rel(RELEASE) + '/（先清空，保证可重复）');

  fs.rmSync(RELEASE, { recursive: true, force: true });
  fs.mkdirSync(RELEASE, { recursive: true });

  if (NO_SITE) {
    console.log('[build-release] --no-site：跳过 scripts/build-site.mjs 与 site/ 复制');
  } else {
    buildSite();
  }

  const artifacts = [];
  // 扩展：plugin/ 的**内容**必须是 zip 根（manifest.json 在根），这样
  // chrome://extensions →「加载已解压的扩展程序」选解压目录就能用。
  // LICENSE / THIRD_PARTY_NOTICES 也放在根；Chrome 会忽略这两个非扩展文件。
  artifacts.push(addZip('pubkit-extension-' + version + '.zip', SRC.extension, 'manifest.json', [
    legalEntry(LEGAL_FILES.license),
    legalEntry(LEGAL_FILES.thirdParty),
  ]));
  artifacts.push(addZip('pubkit-skill-' + version + '.zip', SRC.pubkitSkill, 'SKILL.md', [
    legalEntry(LEGAL_FILES.license),
  ]));

  // 站点包：目录而不是 zip（Netlify 直接吃目录；zip 反而多一步解压）。
  // --no-site 时不构建也不复制，清单里明确记一笔，避免读者以为站点包被漏掉。
  if (!NO_SITE) {
    const siteDest = path.join(RELEASE, 'site');
    const siteFiles = copyTree(PUBLIC, siteDest);
    const site = dirStats(siteDest);
    if (site.files !== siteFiles.length) {
      throw new Error('站点包复制后文件数不一致：期望 ' + siteFiles.length + '，实际 ' + site.files);
    }
    console.log('[build-release] 写出 site/：' + site.files + ' 个文件，' + site.bytes + ' bytes（复制自 public/）');
    artifacts.push({
      name: 'site',
      kind: 'directory',
      path: 'site/',
      source: 'public/',
      generator: 'scripts/build-site.mjs',
      bytes: site.bytes,
      files: site.files,
    });
  }

  const manifest = {
    name: 'PubKit release',
    version,
    versionSource: 'plugin/manifest.json',
    builtAt: new Date().toISOString(),
    gitCommit,
    artifacts,
  };
  if (NO_SITE) {
    manifest.site = { skipped: true, reason: '--no-site' };
  }
  const manifestPath = path.join(RELEASE, 'RELEASE_MANIFEST.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  // 末尾的产物清单：路径 + 字节数 + 文件数（+ zip 的 sha256 前 12 位）。
  console.log('');
  console.log('[build-release] 产物清单：');
  for (const a of artifacts) {
    const p = path.join(RELEASE, a.path);
    const hash = a.sha256 ? '  sha256 ' + a.sha256.slice(0, 12) + '…' : '';
    console.log('  ' + rel(p).padEnd(48) + '  ' + String(a.bytes).padStart(9) +
      ' bytes  ' + String(a.files).padStart(3) + ' 个文件' + hash);
  }
  const total = artifacts.reduce((n, a) => n + a.bytes, 0);
  console.log('  ' + '合计'.padEnd(48) + '  ' + String(total).padStart(9) + ' bytes');
  console.log('[build-release] 清单：' + rel(manifestPath));
  console.log('[build-release] 完成。release/ 已进 .gitignore，不要提交。');
}

// 只有「直接运行本脚本」（node tools/build-release.mjs）才构建；被别的脚本
// import 复用下面的 writeZip / collectFiles / verifyZip 时不触发 main()，
// 否则 import 一瞬间就会 rm -rf release/ 并重建站点。
const invokedDirectly = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  try {
    main();
  } catch (e) {
    console.error('[build-release] 失败：' + (e && e.stack ? e.stack : e));
    process.exit(1);
  }
}

// 供 tools/ 下的组包脚本复用（见 tools/build-bundle.mjs）：同一个 zip writer、
// 同一套 junk 过滤、同一个解包回读校验，不再另写一份 zip 实现。
export { writeZip, collectFiles, verifyZip };