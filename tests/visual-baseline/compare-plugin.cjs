// 插件 UI 的整页像素比对（B5）。与 B3 的 compare.cjs 互补：那个按
// [data-block] 逐块比，本脚本按 shoot-plugin.cjs 拍的两个状态整页比。
//
// 用法：
//   node compare-plugin.cjs <beforeDir> <afterDir> [--tolerance N] [--diff-dir D]
//
// 退出码：0 = 全部一致，1 = 有差异（可直接接进 CI）。
'use strict';

const fs = require('fs');
const path = require('path');
const png = require('./png.cjs');

const args = process.argv.slice(2);
const beforeDir = args[0], afterDir = args[1];
if (!beforeDir || !afterDir) {
  console.error('用法：node compare-plugin.cjs <beforeDir> <afterDir> [--tolerance N] [--diff-dir D]');
  process.exit(2);
}
const tolIdx = args.indexOf('--tolerance');
const tolerance = tolIdx >= 0 ? Number(args[tolIdx + 1]) : 0;
const diffIdx = args.indexOf('--diff-dir');
const diffDir = diffIdx >= 0 ? args[diffIdx + 1] : null;

const beforeStates = JSON.parse(fs.readFileSync(path.join(beforeDir, 'index.json'), 'utf8')).states;
const afterStates = JSON.parse(fs.readFileSync(path.join(afterDir, 'index.json'), 'utf8')).states;

if (beforeStates.length !== afterStates.length) {
  console.error('状态数不一致：before ' + beforeStates.length + ' / after ' + afterStates.length);
  process.exit(1);
}

let anyDiff = false;
for (let i = 0; i < beforeStates.length; i++) {
  const label = beforeStates[i].state;
  const a = png.decode(fs.readFileSync(path.join(beforeDir, label + '.png')));
  const b = png.decode(fs.readFileSync(path.join(afterDir, label + '.png')));
  const d = png.diff(a, b, tolerance);
  if (d.sizeMismatch) {
    console.log(label + ': 尺寸不一致 before ' + d.a.w + 'x' + d.a.h + ' / after ' + d.b.w + 'x' + d.b.h);
    anyDiff = true;
    continue;
  }
  const pct = (d.diffPixels / d.totalPixels * 100).toFixed(3);
  console.log(label + ': ' + d.diffPixels + '/' + d.totalPixels + ' 像素不同（' + pct + '%），maxDelta ' + d.maxDelta);
  if (d.diffPixels > 0) {
    anyDiff = true;
    if (diffDir) {
      fs.mkdirSync(diffDir, { recursive: true });
      fs.writeFileSync(path.join(diffDir, label + '.png'),
        png.encode(a.width, a.height, d.mask));
    }
  }
}
console.log(anyDiff ? 'COMPARE RESULT: 有差异' : 'COMPARE RESULT: 全部一致');
process.exit(anyDiff ? 1 : 0);
