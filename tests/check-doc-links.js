// Markdown 相对链接存在性检查。
// 只校验 `[text](target)` 形式的本地路径；http(s)、#anchor、mailto 跳过。
// 为什么用脚本而不是人眼：文档散在 docs/ skill/ tests/ 三层，相对路径（../）很容易写错一格。
// SKIP_DIRS 里的目录不进扫描：.superpowers（SDD 工作区，未入库）、verify-out（E2E 产物）
// 与 github-release / dist（构建/导出产物目录，未入库）：github-release 是公开发布仓库的
// **暂存目录**，里面的 README 链接是相对「组装后的公开仓库根」写的，docs/ 与 skill/ 由
// 发布会话另行拷入，在暂存目录里天然解析不到；dist 是导出代理把整棵仓库拷一份的组装副本，
// 扫它等于把同一批链接验两遍、数字随副本存删漂移。两者都排除，保证「0 broken」只取决于
// 已跟踪内容，而不是别的 agent 写到一半的中间态。
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.superpowers', 'verify-out', 'github-release', 'dist']);

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), out);
    } else if (/\.md$/i.test(e.name)) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

const LINK_RE = /\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
let checked = 0;
const dead = [];

for (const file of walk(ROOT, [])) {
  const text = fs.readFileSync(file, 'utf8');
  let m;
  while ((m = LINK_RE.exec(text)) !== null) {
    const target = m[1];
    if (/^(https?:|mailto:|#|tel:)/i.test(target)) continue;
    const clean = decodeURI(target.split('#')[0]);
    if (!clean) continue;
    checked++;
    const abs = clean.startsWith('/') ? path.join(ROOT, clean) : path.resolve(path.dirname(file), clean);
    if (!fs.existsSync(abs)) {
      const line = text.slice(0, m.index).split('\n').length;
      dead.push(path.relative(ROOT, file) + ':' + line + '  ->  ' + target);
    }
  }
}

console.log('checked ' + checked + ' local links in ' + walk(ROOT, []).length + ' markdown files');
if (dead.length) {
  console.log('DEAD LINKS (' + dead.length + '):');
  dead.forEach(d => console.log('  ' + d));
  process.exit(1);
}
console.log('no dead links');
