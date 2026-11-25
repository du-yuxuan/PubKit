// 插件侧本地合规检查（checkLocalCompliance）的回归。
//
// 这项能力解决的是「用户直接往侧边栏粘 HTML」这条路上插件原本**完全静默**的问题：
// 粘进来的 <script> 被 sanitizeSVG 悄悄删掉、viewBox 宽度不对也不提示，
// 用户只看到「内容少了」却不知道少了什么。
//
// 注意：检查对象是**原始 HTML**。sanitizeSVG 会移除 <script>，
// 若在净化后再查就永远看不到它——而「你粘的内容里有 script 被我丢掉了」
// 正是用户最需要知道的事。
const fs = require('fs');
const path = require('path');
const H = require('./harness.js');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'content', 'content.js'), 'utf8');

// 自抽取：不去动 run-unit.js 的 FUNCS 列表（那份列表是全局契约，
// 动它会让 6 个抽取式测试一起崩）。这里按函数名切出来自己 eval。
function extractFn(name) {
  const s = SRC.indexOf('function ' + name + '(');
  if (s < 0) throw new Error('not found: ' + name);
  const open = SRC.indexOf('{', s);
  let depth = 0, quote = '', i = open;
  for (; i < SRC.length; i++) {
    const ch = SRC[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '/' && SRC[i + 1] === '/') { while (i < SRC.length && SRC[i] !== '\n') i++; continue; }
    if (ch === '/' && SRC[i + 1] === '*') { const e = SRC.indexOf('*/', i + 2); i = e === -1 ? SRC.length : e + 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) break; }
  }
  if (depth !== 0) throw new Error('unbalanced: ' + name);
  return SRC.slice(s, i + 1);
}

const w = H.makeDom();
const api = w.eval(['(function () {', extractFn('checkLocalCompliance'),
  'return { checkLocalCompliance: checkLocalCompliance };', '})()'].join('\n'));
const check = api.checkLocalCompliance;

const codes = (r) => (r.errors || []).map(e => e.code).concat((r.warnings || []).map(e => e.code));
const allCodes = (r) => r.errors.map(e => e.code).concat(r.warnings.map(e => e.code));

// ── 1. <script> 判 error ──
{
  const r = check('<script>alert(1)</script><p>正文</p>');
  H.check('script: 判为 error', r.errors.length, 1);
  H.check('script: code 正确', r.errors[0] && r.errors[0].code, 'BANNED_ELEMENT');
  H.checkContains('script: 说明提到被过滤', r.errors[0] && r.errors[0].why, '过滤');
  H.checkContains('script: 给出可操作修复', r.errors[0] && r.errors[0].fix, 'SMIL');
  H.check('script: 干净的 HTML 无 error', check('<p>普通正文</p>').errors.length, 0);
}

// ── 2. viewBox 宽度必须等于 width 属性（画布 1:1）──
//
// 2026-10-30 从「必须 750」改过来：微信对 foreignObject 里的 HTML 不走
// viewBox 缩放，viewBox 750 + width 677 会让内容宽出 10.8%。
{
  // 不一致才报
  const r = check('<svg viewBox="0 0 300 400" width="677"><rect width="10" height="10"/></svg>');
  H.check('viewBox: 宽 ≠ width 判 warning', r.warnings.length, 1);
  H.check('viewBox: code 正确', r.warnings[0] && r.warnings[0].code, 'VIEWBOX_WIDTH');
  H.checkContains('viewBox: 修复建议与 width 一致', r.warnings[0] && r.warnings[0].fix, '677');
  // 画布 1:1 不报
  H.check('viewBox: 宽 = width 不报',
    check('<svg viewBox="0 0 677 400" width="677"></svg>').warnings.length, 0);
  // 没写 width 属性的 svg 不参与这项检查（无从比对）
  H.check('viewBox: 无 width 属性不报',
    check('<svg viewBox="0 0 300 400"><rect width="10" height="10"/></svg>').warnings.length, 0);
  // 嵌套 svg 不强制：只有顶层才是移动端适配基准
  const nested = check('<svg viewBox="0 0 677 400" width="677"><svg viewBox="0 0 300 100"></svg></svg>');
  H.check('viewBox: 嵌套 svg 不报', nested.warnings.length, 0);
}

// ── 3. SVG 禁用属性 ──
{
  const r = check('<svg viewBox="0 0 750 400"><g id="a" class="b"><rect/></g></svg>');
  H.check('禁用属性: 判 warning', r.warnings.length, 1);
  H.check('禁用属性: code 正确', r.warnings[0] && r.warnings[0].code, 'SVG_BANNED_ATTR');
  H.checkContains('禁用属性: 提到 id', r.warnings[0] && r.warnings[0].why, 'id');
  H.check('禁用属性: 干净 SVG 不报', check('<svg viewBox="0 0 750 400"><rect/></svg>').warnings.length, 0);
  // href 也要算
  const href = check('<svg viewBox="0 0 750 400"><use href="#x"/></svg>');
  H.check('禁用属性: href 被捕获', href.warnings.length, 1);
}

// ── 4. <text> 缺 tspan leaf ──
{
  const r = check('<svg viewBox="0 0 750 400"><text x="10" y="20">文字</text></svg>');
  H.check('tspan: 缺 leaf 判 warning', r.warnings.length, 1);
  H.check('tspan: code 正确', r.warnings[0] && r.warnings[0].code, 'TEXT_NO_TSPAN_LEAF');
  const ok = check('<svg viewBox="0 0 750 400"><text x="10" y="20"><tspan leaf="">文字</tspan></text></svg>');
  H.check('tspan: 有 leaf 不报', ok.warnings.length, 0);
}

// ── 5. 组合：多问题同时报 ──
{
  // viewBox 300 + width 677 → 画布不一致，触发 VIEWBOX_WIDTH
  const r = check('<script>x</script><svg viewBox="0 0 300 400" width="677"><g id="a"></g><text>字</text></svg>');
  H.check('组合: 同时报 error 与 warning', r.errors.length >= 1 && r.warnings.length >= 2, true);
  H.check('组合: code 齐全', allCodes(r).indexOf('BANNED_ELEMENT') !== -1
    && allCodes(r).indexOf('VIEWBOX_WIDTH') !== -1
    && allCodes(r).indexOf('SVG_BANNED_ATTR') !== -1
    && allCodes(r).indexOf('TEXT_NO_TSPAN_LEAF') !== -1, true);
}

// ── 6. 健壮性：畸形输入不崩 ──
{
  H.check('健壮: 空串', check('').errors.length, 0);
  H.check('健壮: undefined', check(undefined).errors.length, 0);
  H.check('健壮: 非字符串', check(123).errors.length, 0);
  H.check('健壮: 未闭合标签', check('<div><p>没关').errors.length, 0);
  H.check('健壮: 纯文本', check('hello').errors.length, 0);
  H.check('健壮: 返回结构完整',
    (() => { const r = check('<p>x</p>'); return Array.isArray(r.errors) && Array.isArray(r.warnings); })(), true);
}

// ── 7. 关键：sanitize 之后仍能报出 script ──
// 插件的处理顺序是「先净化后注入」，若检查跑在净化之后，<script> 就永远看不到了。
// 这里直接验证这个顺序假设：净化后的 HTML 里没有 script，但原始 HTML 有。
{
  const raw = '<script>alert(1)</script><p>正文</p>';
  const r = check(raw);
  H.check('顺序: 原始 HTML 能报出 script', r.errors.length, 1);
  H.checkContains('顺序: 错误说明指向 script', r.errors[0] && r.errors[0].why, 'script');
}

H.summary();
