// 逐块像素比对两个截图目录。
//
// 用法：
//   node compare.cjs <dirA> <dirB> [--tolerance N] [--diff-dir DIR]
//
// 判据：
//   · 尺寸不一致 → 直接算失败（width/height 变了就是布局回归，不是审美回归）
//   · 不同像素数 / 总像素 > ratio → 失败
//   · tolerance 是「每通道差 > N 才算不同像素」，默认 0（最严）
'use strict';

const fs = require('fs');
const path = require('path');
const png = require('./png.cjs');

const args = process.argv.slice(2);
const dirA = args[0], dirB = args[1];
function opt(name, dflt) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; }
const tolerance = Number(opt('--tolerance', 0));
const diffDir = opt('--diff-dir', null);
if (!dirA || !dirB) {
  console.error('用法：node compare.cjs <dirA> <dirB> [--tolerance N] [--diff-dir DIR]');
  process.exit(2);
}
if (diffDir) fs.mkdirSync(diffDir, { recursive: true });

const files = fs.readdirSync(dirA).filter((f) => /^b\d+\.png$/.test(f)).sort();
if (!files.length) { console.error('A 目录里没有 bNN.png：' + dirA); process.exit(2); }

// 几何比对：shoot.cjs 对零高度块（spacer-collapse 的设计终点就是 height 0）
// 不截图，那种块的「视觉」= 它的盒子尺寸，所以在 index.json 里比。
function boxes(dir) {
  const f = path.join(dir, 'index.json');
  if (!fs.existsSync(f)) return null;
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const m = {};
  for (const b of j.blocks) m[b.id] = b;
  return m;
}
const ba = boxes(dirA), bb = boxes(dirB);
if (ba && bb) {
  const ids = Object.keys(ba).sort();
  const geo = [];
  for (const id of ids) {
    const x = ba[id], y = bb[id];
    if (!y) { geo.push([id, 'BLOCK 只在 A 有']); continue; }
    if (x.w !== y.w || x.h !== y.h) geo.push([id, 'BOX ' + x.w + 'x' + x.h + ' vs ' + y.w + 'x' + y.h]);
  }
  if (geo.length) {
    console.log('── 几何差异 ──');
    const gw = Math.max.apply(null, geo.map((r) => r[0].length));
    for (const r of geo) console.log('  ' + r[0].padEnd(gw) + '  ' + r[1]);
    console.log('');
    fail += geo.length;
  } else {
    console.log('几何：' + ids.length + ' 块盒子尺寸全部一致。');
  }
}

let pass = 0, fail = 0;
const rows = [];
for (const f of files) {
  const pa = path.join(dirA, f), pb = path.join(dirB, f);
  if (!fs.existsSync(pb)) { fail++; rows.push([f, 'MISSING in B']); continue; }
  const a = png.decode(fs.readFileSync(pa)), b = png.decode(fs.readFileSync(pb));
  const d = png.diff(a, b, tolerance);
  if (d.sizeMismatch) {
    fail++; rows.push([f, 'SIZE ' + d.a.w + 'x' + d.a.h + ' vs ' + d.b.w + 'x' + d.b.h]);
    continue;
  }
  if (d.diffPixels === 0) {
    pass++; rows.push([f, 'identical ' + a.width + 'x' + a.height]);
    continue;
  }
  const ratio = d.diffPixels / d.totalPixels;
  fail++;
  rows.push([f, 'DIFF ' + d.diffPixels + '/' + d.totalPixels + ' (' + (ratio * 100).toFixed(3) + '%) maxΔ=' + d.maxDelta]);
  if (diffDir && d.mask) {
    fs.writeFileSync(path.join(diffDir, f), png.encode(a.width, a.height, d.mask));
  }
}

const w = Math.max.apply(null, rows.map((r) => r[0].length));
for (const r of rows) console.log('  ' + r[0].padEnd(w) + '  ' + r[1]);
console.log('');
console.log('COMPARE RESULT: ' + pass + ' identical, ' + fail + ' different  (tolerance=' + tolerance + ')');
process.exit(fail ? 1 : 0);
