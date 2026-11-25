// 三方白名单一致性回归：shared/wechat-limits.json ↔ content.js 常量 ↔ skill/lib/limits.js。
// 仅「读」content.js（绝对不修改），用正则抽取 SVG_BANNED_ATTRS / SVG_BANNED_ELEMENTS 常量。
// 任一集合漂移都让测试明确报出差异明细。
const H = require('./harness.js');
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const limitsPath = path.join(REPO, 'shared', 'wechat-limits.json');
const contentPath = path.join(REPO, 'plugin', 'content', 'content.js');
const skillLimits = require(path.join(REPO, 'skill', 'mp-wechat-layout', 'lib', 'limits.js'));

// 1) 真相源 JSON
const json = JSON.parse(fs.readFileSync(limitsPath, 'utf8'));
const jsonBannedAttrs = json.bannedAttrs.map(a => a.name.toLowerCase()).sort();
const jsonBannedElements = json.bannedElements.map(e => e.tag.toLowerCase()).sort();

// 2) content.js 常量（只读抽取）
// 内容是 JS 数组字面量（单引号字符串），不能直接 JSON.parse，用 vm/Function 求值更安全。
const src = fs.readFileSync(contentPath, 'utf8');
function extractArray(name) {
  const re = new RegExp('const ' + name + '\\s*=\\s*(\\[[^\\]]*\\])');
  const m = re.exec(src);
  if (!m) throw new Error('找不到常量 ' + name);
  const arr = (new Function('return ' + m[1] + ';'))();
  return arr.map(s => String(s).toLowerCase()).sort();
}
const contentBannedAttrs = extractArray('SVG_BANNED_ATTRS');
const contentBannedElements = extractArray('SVG_BANNED_ELEMENTS');

// 3) skill limits.js 导出的展平集合
const skillBannedAttrs = skillLimits.BANNED_ATTR_NAMES.slice().sort();
const skillBannedElements = skillLimits.BANNED_ELEMENT_TAGS.slice().sort();

function diff(a, b) {
  const sa = new Set(a), sb = new Set(b);
  const onlyA = a.filter(x => !sb.has(x));
  const onlyB = b.filter(x => !sa.has(x));
  return { onlyA, onlyB };
}

function checkSet(label, expected, actual) {
  const d = diff(expected, actual);
  const same = d.onlyA.length === 0 && d.onlyB.length === 0;
  if (same) {
    H.check(label, true, true);
  } else {
    console.log('  FAIL ' + label);
    if (d.onlyA.length) console.log('    content.js/JSON 有但 limits.js 缺: ' + JSON.stringify(d.onlyA));
    if (d.onlyB.length) console.log('    limits.js 有但 content.js/JSON 缺: ' + JSON.stringify(d.onlyB));
    H.check(label, false, true); // 强制失败并保留明细
  }
}

// JSON 是真相源，另两方应以它为基准对齐。
checkSet('bannedAttrs: JSON == content.js', jsonBannedAttrs, contentBannedAttrs);
checkSet('bannedAttrs: JSON == skill limits.js', jsonBannedAttrs, skillBannedAttrs);
checkSet('bannedElements: JSON == content.js', jsonBannedElements, contentBannedElements);
checkSet('bannedElements: JSON == skill limits.js', jsonBannedElements, skillBannedElements);

// 结构性健全性：JSON 关键字段齐全
H.checkTrue('JSON 含 smilAnimatable', !!json.smilAnimatable && !!json.smilAnimatable.animate);
H.checkTrue('JSON 含 animationEvents', Array.isArray(json.animationEvents) && json.animationEvents.length >= 4);
H.check('JSON canvas.width==677', json.canvas.width, 677);
H.check('JSON 样式预算=50000', json.limits.styleBudgetChars, 50000);

H.summary();
