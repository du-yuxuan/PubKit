// P3a auto-motion（自动编排动效）的回归。
//
// 这个组件把清单里 11 条散落的动效需求收成 9 个 effect 预设。测试要钉住的是
// 「预设语义」而不是某段 HTML 的字面量，所以按层拆成 14 组：
//
//   1. 9 种 effect 都能渲染、validate 0 error、无禁用 token、画布契约正确
//   2. 每条动画的 values / keyTimes / keySplines 段数自洽（少一段浏览器整条丢弃）
//   3. scale 类 from/to 与 center-shrink「只缩不淡」
//   4. rotate 围绕画布中心、slide 四个方向、shake 的 7 段固定时钟
//   5. stamp 的三层嵌套、limited 的 keyTimes 与总时长
//   6. switch 的单层覆盖 + 自动回位：3 种 mode、热区必须在动画 g 内、auto begin 0s、
//      时间轴公式（淡出 dur / 停 hold / 淡回 cycle − dur − hold）
//   7. click / auto / loop / fill freeze 的组合规则（click+loop 只允许 switch）
//   8. ★ loop 循环边界无闪帧：opacity 首值 = 末值、transform 首段 = 末段
//   9. 主题 token（颜色 / switch 时长 / stagger）真的进产物
//  10. 非法输入必须带组件名报错，不静默降级
//  11. 11 个 roadmap 别名都能渲染，且 canonical / 中文名 / 编号逐字节一致
//  12. capabilities 契约：18 个 props、示例可渲染、26 个组件
//  13. roadmap 状态：11 项 mapped、preset 精确、statusCounts 自洽
//  14. 确定性：重复渲染逐字节一致，theme undefined / {} 等价
'use strict';

const H = require('./harness.js');
const path = require('path');
const fs = require('fs');

const LIB = path.join(__dirname, '..', 'skill', 'mp-wechat-layout');
const R = require(path.join(LIB, 'lib', 'render.js'));
const V = require(path.join(LIB, 'lib', 'validate.js'));
const C = require(path.join(LIB, 'lib', 'capabilities.js'));
const A = require(path.join(LIB, 'lib', 'aliases.js'));
const T = require(path.join(LIB, 'lib', 'tokens.js'));

const SRC_PATH = path.join(LIB, 'components', 'auto-motion.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf8');

const ITEMS1 = [{ lines: ['甲'] }];
const ITEMS2 = [{ lines: ['甲'] }, { lines: ['乙'] }];
const ITEMS3 = [{ lines: ['甲'] }, { lines: ['乙'] }, { lines: ['丙'] }];

const EFFECTS = ['scale-in', 'scale-out', 'center-shrink', 'rotate-out',
  'slide-out', 'shake-out', 'stamp-in', 'limited', 'switch'];

function render(props) {
  return R.renderBlock(Object.assign({ type: 'auto-motion' },
    JSON.parse(JSON.stringify(props))));
}

function tags(html, name) {
  const re = new RegExp('<' + name + '\\b[^>]*>', 'g');
  return html.match(re) || [];
}

function attr(tag, name) {
  const m = new RegExp('\\b' + name + '="([^"]*)"').exec(tag);
  return m ? m[1] : null;
}

function segs(v) {
  return String(v).split(';');
}

// 找到包含 index 处内容的最内层 <g> 的完整片段。
// switch 的验收要求「begin="click" 的动画所在 g 必须包含热区」，
// 用正则圈块会被嵌套 g 截断，所以按标签栈配平。
function enclosingG(html, idx) {
  const re = /<g\b[^>]*>|<\/g>/g;
  const stack = [];
  let m;
  while ((m = re.exec(html)) !== null && m.index < idx) {
    if (m[0] === '</g>') stack.pop();
    else stack.push(m.index);
  }
  if (!stack.length) return null;
  const start = stack[stack.length - 1];
  re.lastIndex = start;
  let depth = 0;
  while ((m = re.exec(html)) !== null) {
    if (m[0] === '</g>') {
      depth--;
      if (depth === 0) return html.slice(start, m.index + 4);
    } else {
      depth++;
    }
  }
  return null;
}

function throws(label, props, needle) {
  let err = null;
  try { render(props); } catch (e) { err = e; }
  H.checkTrue(label + '：抛错', !!err);
  if (err) {
    H.checkContains(label + '：错误带组件名', err.message, 'auto-motion');
    if (needle) H.checkContains(label + '：错误说明', err.message, needle);
  }
}

// ── 1. 9 种 effect 的渲染 / 合规 / 画布契约 ──
{
  const cases = {
    'scale-in': { items: ITEMS1 },
    'scale-out': { items: ITEMS1 },
    'center-shrink': { items: ITEMS1 },
    'rotate-out': { items: ITEMS1 },
    'slide-out': { items: ITEMS1 },
    'shake-out': { items: ITEMS1 },
    'stamp-in': { items: ITEMS1 },
    'limited': { items: ITEMS1 },
    'switch': { items: ITEMS2 },
  };
  for (const e of EFFECTS) {
    const html = render(cases[e]);
    H.checkContains('effect ' + e + '：渲染出 svg', html, '<svg ');
    H.checkContains('effect ' + e + '：viewBox 677×500', html, 'viewBox="0 0 677 500"');
    H.checkContains('effect ' + e + '：width=677', html, 'width="677"');
    H.checkContains('effect ' + e + '：height=500', html, 'height="500"');
    H.checkContains('effect ' + e + '：slice 保比例', html, 'preserveAspectRatio="xMidYMin slice"');
    H.check('effect ' + e + '：validate 0 error', V.validate(html).errors.length, 0);
    H.check('effect ' + e + '：恰好一份 mp-style-type',
      (html.match(/<mp-style-type\b/g) || []).length, 1);
    H.checkNotContains('effect ' + e + '：无 script', html, '<script');
    H.checkNotContains('effect ' + e + '：无 style 元素', html, '<style');
    H.checkNotContains('effect ' + e + '：无 defs', html, '<defs');
    H.check('effect ' + e + '：无 id 属性', /\bid\s*=/.test(html), false);
    H.check('effect ' + e + '：无 class 属性', /\bclass\s*=/.test(html), false);
    H.check('effect ' + e + '：无 href 属性', /\bhref\s*=/.test(html), false);
    H.checkTrue('effect ' + e + '：至少一条动画',
      tags(html, 'animate').length + tags(html, 'animateTransform').length > 0);
  }
}

// ── 2. values / keyTimes / keySplines 段数自洽 ──
{
  const variants = [];
  for (const e of EFFECTS) {
    variants.push([e + ' auto', Object.assign({ effect: e, items: ITEMS1 },
      e === 'switch' ? { items: ITEMS2 } : {})]);
    variants.push([e + ' loop', Object.assign({ effect: e, loop: true, items: ITEMS1 },
      e === 'switch' ? { items: ITEMS2 } : {})]);
    variants.push([e + ' linear', Object.assign({ effect: e, easing: false, items: ITEMS1 },
      e === 'switch' ? { items: ITEMS2 } : {})]);
  }
  variants.push(['switch click scale', { effect: 'switch', trigger: 'click', mode: 'scale', items: ITEMS2 }]);
  variants.push(['switch click rotate', { effect: 'switch', trigger: 'click', mode: 'rotate', items: ITEMS2 }]);
  variants.push(['switch click fade', { effect: 'switch', trigger: 'click', mode: 'fade', items: ITEMS2 }]);
  variants.push(['switch loop', { effect: 'switch', loop: true, items: ITEMS2 }]);

  let valueBad = 0;
  let ktBad = 0;
  let splineBad = 0;
  let linearBad = 0;
  let clockBad = 0;
  for (const v of variants) {
    const html = render(v[1]);
    const list = tags(html, 'animate').concat(tags(html, 'animateTransform'));
    for (const tag of list) {
      const values = segs(attr(tag, 'values'));
      const keyTimes = segs(attr(tag, 'keyTimes'));
      if (values.length !== keyTimes.length) valueBad++;
      const ks = attr(tag, 'keySplines');
      const mode = attr(tag, 'calcMode');
      if (v[1].easing === false) {
        if (ks !== null || mode !== 'linear') linearBad++;
      } else if (!ks || segs(ks).length !== values.length - 1 || mode !== 'spline') {
        splineBad++;
      }
      const nums = keyTimes.map(Number);
      if (nums[0] !== 0 || nums[nums.length - 1] !== 1) clockBad++;
      for (let i = 1; i < nums.length; i++) if (!(nums[i] > nums[i - 1])) clockBad++;
    }
  }
  H.check('段数：values 与 keyTimes 全部一致', valueBad, 0);
  H.check('段数：keySplines = values−1 且 calcMode=spline', splineBad, 0);
  H.check('段数：easing=false 时 linear 且无 keySplines', linearBad, 0);
  H.check('段数：keyTimes 首 0 尾 1 且严格递增', clockBad, 0);
}

// ── 3. scale 类 from/to 与 center-shrink ──
{
  const si = render({ effect: 'scale-in', items: ITEMS1 });
  H.check('scale-in：scale 0.6 → 1', attr(tags(si, 'animateTransform')[0], 'values'), '0.6;1');
  H.check('scale-in：opacity 0 → 1', attr(tags(si, 'animate')[0], 'values'), '0;1');
  H.checkContains('scale-in：基值 opacity=0', si, '<g opacity="0">');
  H.checkContains('scale-in：围绕画布中心', si, 'translate(338.5 250)');
  H.checkContains('scale-in：反向平移回内容坐标', si, 'translate(-338.5 -250)');

  const si2 = render({ effect: 'scale-in', items: ITEMS1, from: 0.2, to: 1.4 });
  H.check('scale-in：from/to 可覆盖', attr(tags(si2, 'animateTransform')[0], 'values'), '0.2;1.4');

  const so = render({ effect: 'scale-out', items: ITEMS1 });
  H.check('scale-out：scale 1 → 0.6', attr(tags(so, 'animateTransform')[0], 'values'), '1;0.6');
  H.check('scale-out：opacity 1 → 0', attr(tags(so, 'animate')[0], 'values'), '1;0');
  H.checkContains('scale-out：基值 opacity=1', so, '<g opacity="1">');

  const cs = render({ effect: 'center-shrink', items: ITEMS1 });
  H.check('center-shrink：scale 1 → 0.8', attr(tags(cs, 'animateTransform')[0], 'values'), '1;0.8');
  H.check('center-shrink：没有 opacity 动画', tags(cs, 'animate').length, 0);
  H.checkContains('center-shrink：opacity 恒 1', cs, '<g opacity="1">');

  const cs2 = render({ effect: 'center-shrink', items: ITEMS1, from: 1, to: 0.5 });
  H.check('center-shrink：to 可覆盖', attr(tags(cs2, 'animateTransform')[0], 'values'), '1;0.5');
}

// ── 4. rotate / slide / shake ──
{
  const ro = render({ effect: 'rotate-out', items: ITEMS1 });
  H.check('rotate-out：默认 -180° 绕画布中心',
    attr(tags(ro, 'animateTransform')[0], 'values'), '0 338.5 250;-180 338.5 250');
  H.check('rotate-out：opacity 1 → 0', attr(tags(ro, 'animate')[0], 'values'), '1;0');

  const ro2 = render({ effect: 'rotate-out', items: ITEMS1, width: 600, height: 400, angle: -90 });
  H.check('rotate-out：angle 与画布中心可覆盖',
    attr(tags(ro2, 'animateTransform')[0], 'values'), '0 300 200;-90 300 200');

  const dirs = {
    left: '0 0;-677 0',
    right: '0 0;677 0',
    up: '0 0;0 -677',
    down: '0 0;0 677',
  };
  for (const d of Object.keys(dirs)) {
    const html = render({ effect: 'slide-out', items: ITEMS1, direction: d });
    H.check('slide-out：' + d + ' 方向', attr(tags(html, 'animateTransform')[0], 'values'), dirs[d]);
  }
  const sd = render({ effect: 'slide-out', items: ITEMS1, direction: 'right', distance: 120 });
  H.check('slide-out：distance 可覆盖', attr(tags(sd, 'animateTransform')[0], 'values'), '0 0;120 0');

  const sh = render({ effect: 'shake-out', items: ITEMS1 });
  const shTr = tags(sh, 'animateTransform')[0];
  H.check('shake-out：7 段位移', attr(shTr, 'values'), '0 0;-8 0;8 0;-6 0;6 0;0 0;0 0');
  H.check('shake-out：7 段 keyTimes', attr(shTr, 'keyTimes'), '0;0.1;0.2;0.3;0.4;0.6;1');
  H.check('shake-out：opacity 1;1;0', attr(tags(sh, 'animate')[0], 'values'), '1;1;0');
  H.check('shake-out：opacity keyTimes 0;0.6;1', attr(tags(sh, 'animate')[0], 'keyTimes'), '0;0.6;1');
}

// ── 5. stamp 三层 / limited 时钟 ──
{
  const st = render({ effect: 'stamp-in', items: ITEMS1 });
  H.check('stamp-in：3 条动画（opacity + scale + rotate）',
    tags(st, 'animate').length + tags(st, 'animateTransform').length, 3);
  H.check('stamp-in：scale 2 → 1', attr(tags(st, 'animateTransform')[0], 'values'), '2;1');
  H.check('stamp-in：rotate -15° → 0°',
    attr(tags(st, 'animateTransform')[1], 'values'), '-15 338.5 250;0 338.5 250');
  H.check('stamp-in：opacity 0 → 1', attr(tags(st, 'animate')[0], 'values'), '0;1');
  const stAnims = tags(st, 'animate').concat(tags(st, 'animateTransform'));
  H.check('stamp-in：三条动画同 begin',
    stAnims.every(function (t) { return attr(t, 'begin') === '0s'; }), true);
  H.check('stamp-in：三条动画同 dur',
    stAnims.every(function (t) { return attr(t, 'dur') === '0.8s'; }), true);
  H.checkContains('stamp-in：外层 scale 围绕画布中心', st, 'translate(338.5 250)');

  const li = render({ effect: 'limited', items: ITEMS1 });
  H.check('limited：总时长 hold + dur = 2.8s', attr(tags(li, 'animate')[0], 'dur'), '2.8s');
  H.check('limited：opacity 1;1;0', attr(tags(li, 'animate')[0], 'values'), '1;1;0');
  H.check('limited：keyTimes 0;hold/(hold+dur);1',
    attr(tags(li, 'animate')[0], 'keyTimes'), '0;0.714286;1');

  const li2 = render({ effect: 'limited', items: ITEMS1, hold: 3, dur: 0.4 });
  H.check('limited：hold/dur 可覆盖（3.4s）', attr(tags(li2, 'animate')[0], 'dur'), '3.4s');
  H.check('limited：keyTimes 随 hold/dur 变',
    attr(tags(li2, 'animate')[0], 'keyTimes'), '0;0.882353;1');
}

// ── 6. switch：单层覆盖 + 自动回位 ──
{
  for (const mode of ['scale', 'rotate', 'fade']) {
    const html = render({ effect: 'switch', trigger: 'click', mode: mode, items: ITEMS2 });
    H.check('switch/' + mode + '：opacity 1;0;0;1',
      attr(tags(html, 'animate')[0], 'values'), '1;0;0;1');
    H.check('switch/' + mode + '：4 段 keyTimes',
      segs(attr(tags(html, 'animate')[0], 'keyTimes')).length, 4);
    H.check('switch/' + mode + '：begin=click', attr(tags(html, 'animate')[0], 'begin'), 'click');
    H.check('switch/' + mode + '：fill=freeze', attr(tags(html, 'animate')[0], 'fill'), 'freeze');
    H.check('switch/' + mode + '：restart=never', attr(tags(html, 'animate')[0], 'restart'), 'never');
    H.check('switch/' + mode + '：非 loop 不重复', attr(tags(html, 'animate')[0], 'repeatCount'), null);

    // 底层 B：静态、常显、不接点击；顶层 A：内容组让出命中，热区接点击。
    H.checkContains('switch/' + mode + '：底层 B pointer-events:none',
      html, '<g pointer-events="none" opacity="1">');
    H.checkContains('switch/' + mode + '：A 内容组 pointer-events:none', html, '<g pointer-events="none"><rect');
    H.checkTrue('switch/' + mode + '：B 在 A 之前（A 覆盖在上）',
      html.indexOf('pointer-events="none" opacity="1"') < html.indexOf('begin="click"'));

    // ★ 验收硬条件：begin="click" 的动画所在 <g> 必须包含热区 ★
    const clickIdx = html.indexOf('begin="click"');
    const parent = enclosingG(html, clickIdx);
    H.checkTrue('switch/' + mode + '：动画有祖先 g', !!parent);
    if (parent) {
      H.checkContains('switch/' + mode + '：动画 g 内含热区', parent, 'fill="transparent" opacity="0"');
      H.checkContains('switch/' + mode + '：动画 g 内含 A 内容', parent, '甲');
      H.checkTrue('switch/' + mode + '：热区不是动画的兄弟',
        parent.indexOf('begin="click"') < parent.indexOf('fill="transparent" opacity="0"'));
    }

    if (mode === 'rotate') {
      H.check('switch/rotate：A 退场旋转 0 → -90',
        attr(tags(html, 'animateTransform')[0], 'values'),
        '0 338.5 250;-90 338.5 250;-90 338.5 250;0 338.5 250');
    }
    if (mode === 'fade') {
      H.check('switch/fade：没有 transform 动画', tags(html, 'animateTransform').length, 0);
    }
    if (mode === 'scale') {
      H.check('switch/scale：A 退场缩放 1 → 1.2',
        attr(tags(html, 'animateTransform')[0], 'values'), '1;1.2;1.2;1');
    }
  }

  const auto = render({ effect: 'switch', items: ITEMS2 });
  H.check('switch/auto：begin=0s', attr(tags(auto, 'animate')[0], 'begin'), '0s');
  H.check('switch/auto：无热区', auto.indexOf('fill="transparent" opacity="0"'), -1);
  H.checkNotContains('switch/auto：没有 click 触发', auto, 'begin="click"');

  const loop = render({ effect: 'switch', loop: true, items: ITEMS2 });
  H.check('switch/loop：所有动画 indefinite',
    tags(loop, 'animate').concat(tags(loop, 'animateTransform'))
      .every(function (t) { return attr(t, 'repeatCount') === 'indefinite'; }), true);

  const hold0 = render({ effect: 'switch', trigger: 'click', hold: 0, items: ITEMS2 });
  const hk = attr(tags(hold0, 'animate')[0], 'keyTimes');
  H.check('switch/hold=0：keyTimes 严格递增且留极小平台', hk, '0;0.066667;0.066668;1');
}

// ── 6b. switch 的时间轴公式：淡出 dur / 停在 0 共 hold / 淡回 cycle − dur − hold ──
//
// 文档里最容易写错的一条：A 淡回**不是瞬时的**。opacity 动画是
// values="1;0;0;1" + keyTimes="0;dur/cycle;(dur+hold)/cycle;1"，动画自身的
// dur = cycle，所以三段是：
//
//   0 → dur/cycle                    A 由 1 淡到 0（dur 秒）
//   dur/cycle → (dur+hold)/cycle     A 停在 0（hold 秒）
//   (dur+hold)/cycle → 1             A 由 0 淡回 1（cycle − dur − hold 秒）
//
// 淡回时长 = cycle − dur − hold；cycle <= dur + hold 时组件直接抛错（排不出
// 正的淡回时长）。hold:0 时 dur/cycle 与 (dur+hold)/cycle 相等，组件给 holdEnd
// 一个 1e-6 的极小平台，保证 keyTimes 严格递增（浏览器整条丢弃等值 keyTimes）。
{
  function fmt(n) { return String(Math.round(n * 1e6) / 1e6); }

  const cases = [
    { dur: 0.4, hold: 2, cycle: 6 },
    { dur: 1, hold: 0.5, cycle: 4 },
    { dur: 0.8, hold: 0, cycle: 3 },
    { dur: 2, hold: 1, cycle: 3.001 },
  ];
  for (const c of cases) {
    const html = render({ effect: 'switch', trigger: 'click', items: ITEMS2,
      dur: c.dur, hold: c.hold, cycle: c.cycle });
    const tag = tags(html, 'animate')[0];
    const kt = segs(attr(tag, 'keyTimes'));
    const label = 'switch 时序(' + c.dur + '/' + c.hold + '/' + c.cycle + ')';
    H.check(label + '：4 段 keyTimes', kt.length, 4);
    H.check(label + '：首段 0', kt[0], '0');
    H.check(label + '：末段 1', kt[3], '1');
    H.check(label + '：淡出段 = dur/cycle', kt[1], fmt(c.dur / c.cycle));
    H.check(label + '：停留段止于 (dur+hold)/cycle', kt[2],
      c.hold > 0 ? fmt((c.dur + c.hold) / c.cycle) : fmt(c.dur / c.cycle + 1e-6));
    H.checkTrue(label + '：keyTimes 严格递增',
      Number(kt[0]) < Number(kt[1]) && Number(kt[1]) < Number(kt[2]) && Number(kt[2]) < Number(kt[3]));
    H.check(label + '：动画自身 dur = cycle', attr(tag, 'dur'), fmt(c.cycle) + 's');
    // 淡回时长：从 keyTimes 反算末段占比，换算成秒必须等于 cycle − dur − hold
    const fadeBack = (1 - Number(kt[2])) * c.cycle;
    H.checkTrue(label + '：淡回时长 = cycle − dur − hold',
      Math.abs(fadeBack - (c.cycle - c.dur - c.hold)) < 1e-3);
    H.checkTrue(label + '：淡回时长为正（A 只在 cycle 时刻回到 1）', fadeBack > 0);
    // 淡出段与停留段的秒数也钉住：淡出 dur 秒、停留 hold 秒
    H.checkTrue(label + '：淡出段 = dur 秒',
      Math.abs(Number(kt[1]) * c.cycle - c.dur) < 1e-3);
    H.checkTrue(label + '：停留段 = hold 秒',
      Math.abs((Number(kt[2]) - Number(kt[1])) * c.cycle - c.hold) < 1e-3);
  }

  // hold:0 的极小平台：holdEnd = fadeEnd + 1e-6
  const h0 = render({ effect: 'switch', trigger: 'click', items: ITEMS2, dur: 0.4, hold: 0, cycle: 6 });
  const h0kt = segs(attr(tags(h0, 'animate')[0], 'keyTimes'));
  H.checkTrue('switch hold=0：holdEnd 比 fadeEnd 大 1e-6',
    Math.abs((Number(h0kt[2]) - Number(h0kt[1])) - 1e-6) < 1e-9);
  H.checkTrue('switch hold=0：淡回时长 = cycle − dur（hold 不占时间）',
    Math.abs((1 - Number(h0kt[2])) * 6 - (6 - 0.4)) < 1e-3);

  // cycle <= dur + hold 必须报错：淡回时长排不出正值
  throws('switch cycle = dur + hold', { effect: 'switch', items: ITEMS2, dur: 2, hold: 2, cycle: 4 },
    'cycle 必须大于 dur + hold');
  throws('switch cycle < dur + hold', { effect: 'switch', items: ITEMS2, dur: 2, hold: 2, cycle: 3.9 },
    'cycle 必须大于 dur + hold');
}

// ── 7. click / auto / loop / freeze 组合 ──
{
  const auto = render({ effect: 'scale-in', items: ITEMS3, stagger: 0.3 });
  const begins = tags(auto, 'animate').map(function (t) { return attr(t, 'begin'); });
  H.check('auto：stagger 逐项起步', JSON.stringify(begins), JSON.stringify(['0s', '0.3s', '0.6s']));
  H.check('auto：非 loop 全部 fill=freeze',
    tags(auto, 'animate').every(function (t) { return attr(t, 'fill') === 'freeze'; }), true);
  H.check('auto：非 loop 无 repeatCount',
    tags(auto, 'animate').every(function (t) { return attr(t, 'repeatCount') === null; }), true);

  const click = render({ effect: 'scale-in', trigger: 'click', items: ITEMS3, stagger: 0.3 });
  const cbegins = tags(click, 'animate').map(function (t) { return attr(t, 'begin'); });
  H.check('click：stagger 逐项 click 偏移',
    JSON.stringify(cbegins), JSON.stringify(['click', 'click+0.3s', 'click+0.6s']));
  H.check('click：非 loop 全部 fill=freeze',
    tags(click, 'animate').every(function (t) { return attr(t, 'fill') === 'freeze'; }), true);
  H.check('click：非 loop 无 repeatCount',
    tags(click, 'animate').every(function (t) { return attr(t, 'repeatCount') === null; }), true);

  // 每个 item 的动画 g 内自带热区；不能是共享顶层热区。
  const clickAnims = tags(click, 'animate');
  let hotspotMissing = 0;
  for (const t of clickAnims) {
    const idx = click.indexOf(t);
    const parent = enclosingG(click, idx);
    if (!parent || parent.indexOf('fill="transparent" opacity="0"') < 0) hotspotMissing++;
  }
  H.check('click：每条动画的 g 都自带热区', hotspotMissing, 0);
  H.check('click：热区数量 = item 数', (click.match(/fill="transparent" opacity="0"/g) || []).length, 3);

  const delay = render({ effect: 'scale-in', items: [
    { lines: ['甲'], delay: 1 }, { lines: ['乙'], delay: 0.5 },
  ], stagger: 0 });
  H.check('item.delay 覆盖顶层 delay',
    JSON.stringify(tags(delay, 'animate').map(function (t) { return attr(t, 'begin'); })),
    JSON.stringify(['1s', '0.5s']));

  const loop = render({ effect: 'scale-in', loop: true, items: ITEMS1 });
  H.check('auto+loop：repeatCount=indefinite',
    tags(loop, 'animate').every(function (t) { return attr(t, 'repeatCount') === 'indefinite'; }), true);

  for (const e of EFFECTS) {
    if (e === 'switch') continue;
    throws('click+loop 拒绝 — ' + e,
      { effect: e, trigger: 'click', loop: true, items: ITEMS1 }, 'loop=true');
  }
}

// ── 8. ★ loop 循环边界无闪帧 ★ ──
{
  let opBad = 0;
  let trBad = 0;
  let firstNotZero = 0;
  for (const e of EFFECTS) {
    const props = { effect: e, loop: true, items: e === 'switch' ? ITEMS2 : ITEMS1 };
    const html = render(props);
    for (const t of tags(html, 'animate')) {
      const v = segs(attr(t, 'values'));
      if (v[0] !== v[v.length - 1]) opBad++;
      // 出场类 / 入场类 loop 都从不可见开始、以不可见结束。
      if (e !== 'switch' && v[0] !== '0') firstNotZero++;
    }
    for (const t of tags(html, 'animateTransform')) {
      const v = segs(attr(t, 'values'));
      if (v[0] !== v[v.length - 1]) trBad++;
    }
  }
  H.check('loop：opacity 首值 = 末值（无 0→1 闪帧）', opBad, 0);
  H.check('loop：transform 首段 = 末段（无跳变）', trBad, 0);
  H.check('loop：非 switch 的 opacity 首值都是 0', firstNotZero, 0);

  const so = render({ effect: 'scale-out', loop: true, items: ITEMS1 });
  H.check('loop/scale-out：opacity 0;1;1;0', attr(tags(so, 'animate')[0], 'values'), '0;1;1;0');
  H.check('loop/scale-out：scale 1;1;0.6;1',
    attr(tags(so, 'animateTransform')[0], 'values'), '1;1;0.6;1');

  // ★ stamp-in 的盖章动作必须在可见段（tIn 之后）发生 ★
  // 首段 = 第二段 = 末段都是 2，说明 tIn 可见时仍停在起点；若写成
  // 2;1;1;2，2→1 会落在不可见的淡入段里，看到的是「已盖好的章反向弹回」。
  const st = render({ effect: 'stamp-in', loop: true, items: ITEMS1 });
  const stScale = segs(attr(tags(st, 'animateTransform')[0], 'values'));
  const stRotate = segs(attr(tags(st, 'animateTransform')[1], 'values'));
  H.check('loop/stamp-in：scale 2;2;1;2',
    attr(tags(st, 'animateTransform')[0], 'values'), '2;2;1;2');
  H.check('loop/stamp-in：scale 首段 = 第二段 = 末段',
    stScale[0] === stScale[1] && stScale[0] === stScale[stScale.length - 1], true);
  H.check('loop/stamp-in：rotate -15°;-15°;0°;-15°',
    attr(tags(st, 'animateTransform')[1], 'values'),
    '-15 338.5 250;-15 338.5 250;0 338.5 250;-15 338.5 250');
  H.check('loop/stamp-in：rotate 首段 = 第二段 = 末段',
    stRotate[0] === stRotate[1] && stRotate[0] === stRotate[stRotate.length - 1], true);
  H.check('loop/stamp-in：opacity 仍 0;1;1;0',
    attr(tags(st, 'animate')[0], 'values'), '0;1;1;0');

  // center-shrink 循环不再在最后 4% 可见地快弹回：缩 → 长回弹 → 停在 1。
  const cs = render({ effect: 'center-shrink', loop: true, items: ITEMS1 });
  H.check('loop/center-shrink：scale 1;0.8;1;1',
    attr(tags(cs, 'animateTransform')[0], 'values'), '1;0.8;1;1');
  H.check('loop/center-shrink：末段停在 1（无快回弹）',
    segs(attr(tags(cs, 'animateTransform')[0], 'values')).slice(-2).join(';'), '1;1');

  const ro = render({ effect: 'rotate-out', loop: true, items: ITEMS1 });
  H.check('loop/rotate-out：rotate 起点;起点;终点;起点',
    attr(tags(ro, 'animateTransform')[0], 'values'),
    '0 338.5 250;0 338.5 250;-180 338.5 250;0 338.5 250');

  const sd = render({ effect: 'slide-out', loop: true, items: ITEMS1 });
  H.check('loop/slide-out：translate 起点;起点;终点;起点',
    attr(tags(sd, 'animateTransform')[0], 'values'), '0 0;0 0;-677 0;0 0');

  const sh = render({ effect: 'shake-out', loop: true, items: ITEMS1 });
  H.check('loop/shake-out：opacity 0;1;1;0', attr(tags(sh, 'animate')[0], 'values'), '0;1;1;0');
  H.check('loop/shake-out：opacity keyTimes 0;0.1;0.6;1',
    attr(tags(sh, 'animate')[0], 'keyTimes'), '0;0.1;0.6;1');
  H.check('loop/shake-out：位移仍是 7 段',
    segs(attr(tags(sh, 'animateTransform')[0], 'values')).length, 7);

  const li = render({ effect: 'limited', loop: true, items: ITEMS1 });
  H.check('loop/limited：opacity 0;1;1;0', attr(tags(li, 'animate')[0], 'values'), '0;1;1;0');
  H.check('loop/limited：keyTimes 0;0.05;holdEnd;1',
    attr(tags(li, 'animate')[0], 'keyTimes'), '0;0.05;0.714286;1');
  H.checkContains('loop/limited：基值 opacity=0', li, '<g opacity="0">');

  const sw = render({ effect: 'switch', loop: true, items: ITEMS2 });
  H.check('loop/switch：opacity 首尾都是 1',
    attr(tags(sw, 'animate')[0], 'values'), '1;0;0;1');
}

// ── 9. 主题 token ──
{
  const base = render({ effect: 'scale-in', items: ITEMS1 });
  H.checkContains('主题：默认底色用 night.bg', base, T.color.night.bg);
  H.checkContains('主题：默认字色用 night.ink', base, T.color.night.ink);

  const themed = T.withTheme({ color: { night: { bg: '#010203', ink: '#0a0b0c' } } },
    function () { return render({ effect: 'scale-in', items: ITEMS1 }); });
  H.checkContains('主题：night.bg 覆盖进产物', themed, '#010203');
  H.checkContains('主题：night.ink 覆盖进产物', themed, '#0a0b0c');
  H.checkNotContains('主题：默认产物不含覆盖色', base, '#010203');

  const sw = T.withTheme({ motion: { dur: { switch: 1.2 } } },
    function () { return render({ effect: 'switch', items: ITEMS2 }); });
  // switch 的 dur 属性是 A→B→A 的总时长 cycle；motion.dur.switch 控制
  // A 的淡出段占比（fadeEnd = dur / cycle），所以看 keyTimes 而不是 dur。
  H.check('主题：switch 淡出段读 motion.dur.switch',
    attr(tags(sw, 'animate')[0], 'keyTimes'), '0;0.2;0.533333;1');

  const stag = T.withTheme({ motion: { stagger: { item: 0.5 } } },
    function () { return render({ effect: 'scale-in', items: ITEMS2 }); });
  H.check('主题：stagger 默认读 motion.stagger.item',
    JSON.stringify(tags(stag, 'animate').map(function (t) { return attr(t, 'begin'); })),
    JSON.stringify(['0s', '0.5s']));
}

// ── 10. 非法输入 ──
{
  throws('items 缺失', {}, 'items');
  throws('items 空数组', { items: [] }, 'items');
  throws('items 非数组', { items: 'x' }, 'items');
  throws('effect 非法', { items: ITEMS1, effect: 'bogus' }, 'effect');
  throws('trigger 非法', { items: ITEMS1, trigger: 'hover' }, 'trigger');
  throws('mode 非法', { items: ITEMS1, mode: 'zoom' }, 'mode');
  throws('direction 非法', { items: ITEMS1, direction: 'diagonal' }, 'direction');
  throws('loop 非布尔', { items: ITEMS1, loop: 'yes' }, 'loop');
  throws('easing 非布尔', { items: ITEMS1, easing: 1 }, 'easing');
  throws('switch 只有 1 项', { items: ITEMS1, effect: 'switch' }, '恰好 2');
  throws('switch 有 3 项', { items: ITEMS3, effect: 'switch' }, '恰好 2');
  throws('switch cycle 太小', { items: ITEMS2, effect: 'switch', cycle: 1 }, 'cycle');
  throws('limited hold=0', { items: ITEMS1, effect: 'limited', hold: 0 }, 'hold');
  throws('item 无内容', { items: [{}] }, 'lines / src / html');
  throws('item 两种内容', { items: [{ lines: ['甲'], src: 'x' }] }, 'lines / src / html');
  throws('lines 为空', { items: [{ lines: [] }] }, 'lines');
  throws('lines 非字符串', { items: [{ lines: [1] }] }, 'lines');
  throws('src 非字符串', { items: [{ src: 123 }] }, 'src');
  throws('html 非字符串', { items: [{ html: 1 }] }, 'html');
  throws('dur=0', { items: ITEMS1, dur: 0 }, 'dur');
  throws('delay 负数', { items: ITEMS1, delay: -1 }, 'delay');
  throws('distance=0', { items: ITEMS1, distance: 0 }, 'distance');
  throws('width=0', { items: ITEMS1, width: 0 }, 'width');
  throws('height 负数', { items: ITEMS1, height: -1 }, 'height');
  throws('stagger 负数', { items: ITEMS1, stagger: -1 }, 'stagger');
  throws('cycle=0', { items: ITEMS1, cycle: 0 }, 'cycle');
  throws('item 不是对象', { items: [null] }, 'items[0]');
  throws('item.dur=0', { items: [{ lines: ['甲'], dur: 0 }] }, 'dur');
  throws('item.delay 负数', { items: [{ lines: ['甲'], delay: -1 }] }, 'delay');
  throws('item.from 非数值', { items: [{ lines: ['甲'], from: 'x' }] }, 'from');
  throws('item.distance=0', { items: [{ lines: ['甲'], distance: 0 }] }, 'distance');
}

// ── 11. 11 个 roadmap 别名 ──
{
  const ROADMAP = JSON.parse(fs.readFileSync(
    path.join(LIB, 'references', 'component-roadmap.json'), 'utf8'));
  const EXPECT = {
    339: { effect: 'switch', mode: 'scale', trigger: 'click' },
    340: { effect: 'switch', mode: 'scale', trigger: 'click', from: 1.2, to: 0.8 },
    142: { effect: 'center-shrink', to: 0.8 },
    105: { effect: 'limited', hold: 3, dur: 0.4 },
    2628: { effect: 'shake-out' },
    2467: { effect: 'stamp-in' },
    2125: { effect: 'slide-out', direction: 'up' },
    1244: { effect: 'scale-out', to: 0.6 },
    1728: { effect: 'switch', mode: 'rotate', trigger: 'click' },
    6: { effect: 'rotate-out', angle: -180 },
    77: { effect: 'slide-out', direction: 'left', trigger: 'click' },
  };

  for (const idStr of Object.keys(EXPECT)) {
    const id = Number(idStr);
    const preset = EXPECT[id];
    const item = ROADMAP.items.filter(function (x) { return x.id === id; })[0];
    H.check('别名 #' + id + '：roadmap 存在', !!item, true);
    if (!item) continue;
    const items = preset.effect === 'switch' ? ITEMS2 : ITEMS1;
    const byId = R.renderBlock(Object.assign({ type: id, items: items }));
    const byName = R.renderBlock(Object.assign({ type: item.name, items: items }));
    const byCanonical = R.renderBlock(Object.assign({ type: 'auto-motion' }, preset, { items: items }));
    H.checkContains('别名 #' + id + '：渲染出动画', byId, '<animate');
    H.check('别名 #' + id + '：编号与中文名逐字节一致', byId, byName);
    H.check('别名 #' + id + '：preset 与 canonical 逐字节一致', byId, byCanonical);
    H.check('别名 #' + id + '：validate 0 error', V.validate(byId).errors.length, 0);
  }
}

// ── 12. capabilities 契约 ──
{
  const cap = C.capabilitiesFor('auto-motion');
  H.check('capabilities：type', cap.type, 'auto-motion');
  H.check('capabilities：中文名', cap.displayName, '自动编排动效');
  H.check('capabilities：freedom=high', cap.freedom, 'high');
  H.check('capabilities：18 个 props', cap.props.length, 18);
  H.check('capabilities：props 名单',
    JSON.stringify(cap.props.map(function (p) { return p.name; })),
    JSON.stringify(['items', 'effect', 'trigger', 'mode', 'dur', 'delay', 'hold', 'cycle',
      'loop', 'stagger', 'easing', 'direction', 'distance', 'angle', 'from', 'to',
      'height', 'width']));
  H.check('capabilities：只有 items 必填',
    JSON.stringify(cap.props.filter(function (p) { return p.required; })
      .map(function (p) { return p.name; })), JSON.stringify(['items']));
  H.checkTrue('capabilities：summary 写明 switch 自动回位',
    cap.summary.indexOf('switch') >= 0 && cap.summary.indexOf('自动回位') >= 0);
  H.checkTrue('capabilities：example 可渲染', !!cap.example);
  if (cap.example) {
    const ex = R.renderBlock(cap.example);
    H.check('capabilities：example validate 0 error', V.validate(ex).errors.length, 0);
  }
  H.check('capabilities：清单中文名解析到同一组件',
    C.capabilitiesFor('切换放大').type, 'auto-motion');
  H.check('capabilities：编号 339 解析到同一组件', C.capabilitiesFor(339).type, 'auto-motion');
  H.check('capabilities：11 个别名', cap.aliases.ids.length, 11);

  // props 表必须与源码里的 props.<name> 一一对应（防止文档漂移）。
  let missing = 0;
  for (const p of cap.props) {
    if (!new RegExp('\\bprops\\.' + p.name + '\\b').test(SRC)) missing++;
  }
  H.check('capabilities：每个 prop 都在源码里被读取', missing, 0);

  const all = C.capabilities();
  H.check('capabilities：26 个组件', all.components.length, 26);
  H.check('capabilities：清单含 auto-motion',
    all.components.filter(function (c) { return c.type === 'auto-motion'; }).length, 1);
}

// ── 13. roadmap 状态 ──
{
  const ROADMAP = JSON.parse(fs.readFileSync(
    path.join(LIB, 'references', 'component-roadmap.json'), 'utf8'));
  const EXPECT = {
    339: { effect: 'switch', mode: 'scale', trigger: 'click' },
    340: { effect: 'switch', mode: 'scale', trigger: 'click', from: 1.2, to: 0.8 },
    142: { effect: 'center-shrink', to: 0.8 },
    105: { effect: 'limited', hold: 3, dur: 0.4 },
    2628: { effect: 'shake-out' },
    2467: { effect: 'stamp-in' },
    2125: { effect: 'slide-out', direction: 'up' },
    1244: { effect: 'scale-out', to: 0.6 },
    1728: { effect: 'switch', mode: 'rotate', trigger: 'click' },
    6: { effect: 'rotate-out', angle: -180 },
    77: { effect: 'slide-out', direction: 'left', trigger: 'click' },
  };

  for (const idStr of Object.keys(EXPECT)) {
    const id = Number(idStr);
    const item = ROADMAP.items.filter(function (x) { return x.id === id; })[0];
    H.check('roadmap #' + id + '：status=mapped', item && item.status, 'mapped');
    H.check('roadmap #' + id + '：mapsTo=auto-motion', item && item.mapsTo, 'auto-motion');
    H.check('roadmap #' + id + '：preset 精确', item && item.preset, EXPECT[id]);
    H.check('roadmap #' + id + '：resolveType 可用', A.resolveType(id).type, 'auto-motion');
  }

  const summary = A.roadmapSummary();
  H.check('roadmap：total 748', summary.total, 748);
  H.check('roadmap：implemented 4', summary.implemented, 4);
  H.check('roadmap：mapped 71', summary.mapped, 71);
  H.check('roadmap：planned 536', summary.planned, 536);
  H.check('roadmap：unsupported 137', summary.unsupported, 137);
  H.check('roadmap：statusCounts 之和 748',
    summary.implemented + summary.mapped + summary.planned + summary.unsupported, 748);
  H.check('roadmap：statusCounts 与 JSON 一致', ROADMAP.statusCounts, {
    implemented: 4, mapped: 71, planned: 536, unsupported: 137,
  });
  H.check('roadmap：22 个类别', summary.categories.length, 22);
  H.check('roadmap：20 个族', summary.families.length, 20);

  const aliases = A.listAliases({ type: 'auto-motion' });
  H.check('roadmap：auto-motion 有 11 个别名', aliases.length, 11);
  H.check('roadmap：11 个别名都是 mapped',
    aliases.every(function (x) { return x.status === 'mapped'; }), true);
  const nextIds = A.nextBatchAll().map(function (x) { return x.id; });
  H.check('roadmap：11 项已不在下一批',
    Object.keys(EXPECT).filter(function (id) { return nextIds.indexOf(Number(id)) >= 0; }).length, 0);
}

// ── 14. 确定性 ──
{
  let diff = 0;
  for (const e of EFFECTS) {
    const props = { effect: e, items: e === 'switch' ? ITEMS2 : ITEMS1 };
    if (render(props) !== render(props)) diff++;
  }
  H.check('确定性：9 种 effect 重复渲染逐字节一致', diff, 0);

  const plain = render({ effect: 'scale-in', items: ITEMS1 });
  const undef = T.withTheme(undefined, function () {
    return render({ effect: 'scale-in', items: ITEMS1 });
  });
  const empty = T.withTheme({}, function () {
    return render({ effect: 'scale-in', items: ITEMS1 });
  });
  H.check('确定性：theme undefined 等价', undef, plain);
  H.check('确定性：theme {} 等价', empty, plain);

  const props = { effect: 'stamp-in', items: ITEMS2, stagger: 0.2 };
  H.check('确定性：renderBlock 与组件函数逐字节一致',
    R.renderBlock(Object.assign({ type: 'auto-motion' }, props)),
    R.REGISTRY['auto-motion'](JSON.parse(JSON.stringify(props))));
}

H.summary();
