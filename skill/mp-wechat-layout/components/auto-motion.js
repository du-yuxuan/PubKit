// 自动编排动效（auto-motion）—— 一套参数覆盖 9 种「单层 / 多层自动动效」。
//
// 平台对照：清单里散落的 11 条动效需求（#339 / #340 / #142 / #105 / #2628 /
// #2467 / #2125 / #1244 / #1728 / #6 / #77）共同点是「同一块画布上，内容按
// 时间轴缩放 / 旋转 / 位移 / 抖动 / 盖章 / 限时显隐 / 切层」。逐条实现会让
// 9 份 SMIL 编时各自漂移，所以收成一个组件，用 effect 选预设。
//
// ── 9 种 effect 的语义（tests/t_skill_auto_motion.js 逐条钉住）──
//
//   scale-in       0.6 → 1，opacity 0 → 1，围绕画布中心
//   scale-out      1 → 0.6，opacity 1 → 0
//   center-shrink  1 → 0.8，opacity 恒 1（只缩不淡，填 freeze）
//   rotate-out     0° → angle（默认 -180°），围绕画布中心，opacity 1 → 0
//   slide-out      0,0 → 方向 × distance（默认向左 677），opacity 1 → 0
//   shake-out      7 段位移 0,0 / -8,0 / 8,0 / -6,0 / 6,0 / 0,0 / 0,0，
//                  keyTimes 0 / .1 / .2 / .3 / .4 / .6 / 1，opacity 1;1;0
//   stamp-in       外层 scale 2 → 1 + 内层 rotate -15° → 0° + opacity 0 → 1，
//                  三条动画同 begin / dur，scale 围绕画布中心；loop 时前两段
//                  都停在起点，tIn 可见后才完成盖章，末段不可见地回到起点
//   limited        opacity 1;1;0，keyTimes 0 / hold/(hold+dur) / 1，
//                  总时长 hold+dur，fill freeze；loop 时 repeatCount indefinite
//   switch         单层覆盖 + 自动回位（见下）
//
// ── switch 的真实语义：一次性 / 循环 + 自动回位，不是持久双向开关 ──
//
// 纯 SMIL 没有 id、没有脚本、没有点击计数，做不到「点一下切 B、再点一下切回 A」
// 的持久 toggle。实测过的两条硬规则（tap-switch / layer-reveal 头注释）：
//
//   ① `<animate begin="click">` 只被「它父元素子树内」的点击触发；兄弟 <g> 的
//      动画收不到这次点击。所以「顶层透明热区 + A/B 两条兄弟动画」是错的——
//      点热区谁都不动；点某一层自己的热区也只动那一层。
//   ② `opacity:0` 仍然参与命中测试（pointer-events:painted 不看 opacity），
//      淡出的层会继续吞点击。
//
// 于是 switch 取「底层 B 静态常显 + 顶层 A 点击淡出、停 hold 秒、再自动淡回」：
// A 的时间轴 = dur 秒淡出（1→0）+ hold 秒停在 0 + (cycle − dur − hold) 秒淡回（0→1）。
//
//   <g>                                   ← B：静态内容，pointer-events:none
//     …B 内容…
//   </g>
//   <g opacity="1">                       ← A：顶层覆盖
//     <animate opacity values="1;0;0;1"
//              keyTimes="0;fadeEnd;holdEnd;1" begin="click"
//              fill="freeze" restart="never"/>
//     <g pointer-events="none">…A 内容…</g>
//     <rect 透明热区 width=W height=H/>    ← 热区必须在 A 的 g 内
//   </g>
//
// keyTimes 的两个分界点：fadeEnd = dur/cycle、holdEnd = (dur+hold)/cycle
// （换算成秒就是「dur 秒淡出」+「hold 秒停在 0」）。
//
// 点热区 → 冒泡到 A 的 g → A 在 dur 秒内由 1 淡到 0（露出 B）→ 保持 0 共 hold
// 秒 → 自 dur + hold 起淡回 1，到 cycle 时刻完全回到 A（B 重新被盖住）。
// **淡回不是瞬时的**：淡回时长 = cycle - dur - hold；cycle <= dur + hold 时
// validate 直接抛错（见下方 cycle 校验），不给「淡回时间为 0 或负」的排法。
// `restart="never"` 保证动画跑完后重复点不再触发（loop:true 时第一次点击启动
// 无限循环，之后点击也不重启动画）。A 层热区在 opacity 0 时仍可点是预期行为，
// 但 restart="never" 让它成为 no-op。
//
// `mode` 仍按原契约选 A 的退场变换：scale（A 1→1.2→1）/ rotate（A 0→-90→0）/
// fade（只动 opacity）。底层 B 始终不动。`loop` 控制一次性还是循环，不宣称可
// 反复手动往返。
//
// ── 为什么其余 click 效果也要「热区在动画 g 内」──
//
// 同一条祖先链规则。每个 item 的动画 <g> 内自带一个全舞台透明热区，内容组
// pointer-events:none，热区在最上层；这样点哪都能冒泡到该 item 的动画。多 item
// 叠放时最上面的热区会吞掉点击（SMIL 没有 z-order 之外的分配机制），这是平台
// 限制，不是漏写。auto 不加热区。
//
// ── 其余平台约束 ──
//
//   · 所有动画 values 段数 = keyTimes 段数；spline 的 keySplines 段数 = values−1
//     （P.splines 统一生成，少一条浏览器整条丢弃）。
//   · scale 围绕画布中心必须用「静态 translate(cx cy) → 动画 scale g →
//     静态 translate(-cx -cy)」三明治：animateTransform 会替换元素自身的
//     transform 属性，直接写在带 translate 的 g 上会把位移一起抹掉。
//   · 颜色 / 时长 / 曲线全部走 T.*；文本走 P.centeredTextLines（tspan leaf）；
//     图片走 P.bgImageLayer（foreignObject + 无子元素 section 背景图）。
//   · 根 svg 固定 viewBox="0 0 W H"、width=W、height=H、preserveAspectRatio=
//     "xMidYMin slice"；末尾只出一份 P.mpStyleType()。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

const EFFECTS = ['scale-in', 'scale-out', 'center-shrink', 'rotate-out',
  'slide-out', 'shake-out', 'stamp-in', 'limited', 'switch'];
const TRIGGERS = ['auto', 'click'];
const MODES = ['scale', 'rotate', 'fade'];
const DIRECTIONS = ['left', 'right', 'up', 'down'];

// 报错统一带组件名，调用方（Agent）能直接定位到 spec 的哪一块。
function fail(msg) {
  throw new Error('auto-motion: ' + msg);
}

function isNum(v) {
  return typeof v === 'number' && isFinite(v);
}

function num(v, label, opts) {
  opts = opts || {};
  if (!isNum(v)) {
    fail(label + ' 必须是有限数值（得到 ' + JSON.stringify(v) + '）');
  }
  if (opts.positive && !(v > 0)) {
    fail(label + ' 必须是正数（得到 ' + v + '）');
  }
  if (opts.nonNegative && v < 0) {
    fail(label + ' 必须是非负数（得到 ' + v + '）');
  }
  return v;
}

function pick(v, def) {
  return v === undefined ? def : v;
}

// begin 偏移：auto 写 "0.25s"；click 写 "click" / "click+0.25s"。
// 0 不写 "+0s"——SMIL 的 click 事件名后面跟 +0s 虽然合法，但产物更难读。
function beginFor(trigger, offset) {
  const n = Math.round(offset * 1e6) / 1e6;
  if (trigger === 'click') return n > 0 ? 'click+' + n + 's' : 'click';
  return n + 's';
}

function fmtKeyTime(n) {
  return String(Math.round(n * 1e6) / 1e6);
}

// 循环的 4 段时钟：入场占 dur/cycle（夹在 2%–50%），末 4% 归零。
// 与 motion-in 的循环编时同源：tOut 固定 0.96，循环边界前把 opacity 打到 0。
function loopKeyTimes(dur, cycle) {
  const tIn = Math.round(Math.min(0.5, Math.max(0.02, dur / cycle)) * 1e4) / 1e4;
  return '0;' + tIn + ';0.96;1';
}

// 一段 opacity 动画。values/keyTimes 由调用方给，段数必须一致；
// easing:false 时退化为 linear 且不带 keySplines（calcMode 必须显式写，
// P.smilAnimate 的默认是 discrete）。
function opacityAnim(values, keyTimes, dur, begin, loop, easing, curve, restart) {
  return P.smilAnimate({
    attributeName: 'opacity',
    values: values.join(';'),
    keyTimes: keyTimes,
    keySplines: easing ? P.splines(curve, values.length - 1) : undefined,
    calcMode: easing ? 'spline' : 'linear',
    dur: P.fmtSec(dur),
    begin: begin,
    fill: 'freeze',
    restart: restart,
    repeatCount: loop ? 'indefinite' : undefined,
  });
}

function transformAnim(type, values, keyTimes, dur, begin, loop, easing, curve, restart) {
  return P.smilAnimateTransform({
    type: type,
    values: values.join(';'),
    keyTimes: keyTimes,
    keySplines: easing ? P.splines(curve, values.length - 1) : undefined,
    calcMode: easing ? 'spline' : 'linear',
    dur: P.fmtSec(dur),
    begin: begin,
    fill: 'freeze',
    restart: restart,
    repeatCount: loop ? 'indefinite' : undefined,
  });
}

// 每项的三种内容载体：html / src / lines，恰好一种。
// lines 的默认底色用 night.bg（动效舞台），主题测试能直接看到 night.bg 的变化；
// src 走 motion-in 同款 P.bgImageLayer（foreignObject + 无子元素 section）。
function itemContent(item, i, W, H) {
  const hasSrc = item.src !== undefined && item.src !== null && item.src !== '';
  const hasHtml = item.html !== undefined && item.html !== null && item.html !== '';
  const hasLines = item.lines !== undefined;

  if (hasLines) {
    if (!Array.isArray(item.lines) || item.lines.length === 0) {
      fail('items[' + i + '].lines 不能为空（至少一行文字）');
    }
    for (let k = 0; k < item.lines.length; k++) {
      if (typeof item.lines[k] !== 'string') {
        fail('items[' + i + '].lines[' + k + '] 必须是字符串');
      }
    }
  }

  const count = (hasSrc ? 1 : 0) + (hasHtml ? 1 : 0) + (hasLines ? 1 : 0);
  if (count !== 1) {
    fail('items[' + i + '] 必须且只能给 lines / src / html 之一（当前 ' + count + ' 种）');
  }

  if (hasSrc) {
    if (typeof item.src !== 'string') {
      fail('items[' + i + '].src 必须是字符串');
    }
    return P.bgImageLayer({
      src: item.src,
      width: W,
      height: H,
      bg: item.bg || T.color.placeholder,
    });
  }

  if (hasHtml) {
    if (typeof item.html !== 'string') {
      fail('items[' + i + '].html 必须是字符串');
    }
    return P.foreignObject({ x: 0, y: 0, width: W, height: H, html: item.html });
  }

  const size = item.size === undefined
    ? T.type.lead.size
    : num(item.size, 'items[' + i + '].size', { positive: true });
  const bg = item.bg || T.color.night.bg;
  const color = item.color || T.color.night.ink;
  return '<rect x="0" y="0" width="' + W + '" height="' + H +
    '" style="fill:' + bg + '"></rect>' +
    P.centeredTextLines({
      lines: item.lines,
      size: size,
      fill: color,
      boxW: W,
      boxH: H,
      gap: T.space.sm,
    });
}

// click 时内容组让出命中，热区在最上层接点击；auto 不包这层，保留内容自身行为。
function contentGroup(content, clickable) {
  return clickable ? '<g pointer-events="none">' + content + '</g>' : content;
}

function clickHotspot(W, H) {
  return P.hotspot({
    x: 0,
    y: 0,
    width: W,
    height: H,
    fill: 'transparent',
    opacity: 0,
  });
}

// 围绕画布中心的 scale 三明治。返回的字符串里，animated 是 scale 动画标签，
// inner 是内容 + 热区。
function scaleStage(inner, animated, W, H) {
  const cx = W / 2;
  const cy = H / 2;
  return '<g transform="translate(' + cx + ' ' + cy + ')">' +
    '<g>' + animated +
      '<g transform="translate(' + (-cx) + ' ' + (-cy) + ')">' + inner + '</g>' +
    '</g>' +
  '</g>';
}

// stamp-in 的「缩放 + 旋转」双层。旋转发生在反向 translate 之后，坐标系已回到
// 画布坐标，所以 rotate 的中心写 cx cy；外层 scale 仍围绕画布中心。
function stampStage(inner, scaleAnimated, rotateAnimated, W, H) {
  const cx = W / 2;
  const cy = H / 2;
  return '<g transform="translate(' + cx + ' ' + cy + ')">' +
    '<g>' + scaleAnimated +
      '<g transform="translate(' + (-cx) + ' ' + (-cy) + ')">' +
        '<g>' + rotateAnimated + inner + '</g>' +
      '</g>' +
    '</g>' +
  '</g>';
}

// scale 类 effect 的 from/to 默认值。switch 的 from/to 现在落在 A 的退场缩放上
// （底层 B 不再动），所以 #340「切换缩小」的 {from:1.2,to:0.8} 仍有意义。
function scalePair(effect, from, to) {
  if (effect === 'scale-in') return [from === undefined ? 0.6 : from, to === undefined ? 1 : to];
  if (effect === 'scale-out') return [from === undefined ? 1 : from, to === undefined ? 0.6 : to];
  if (effect === 'center-shrink') return [from === undefined ? 1 : from, to === undefined ? 0.8 : to];
  if (effect === 'stamp-in') return [from === undefined ? 2 : from, to === undefined ? 1 : to];
  if (effect === 'switch') return [from === undefined ? 1 : from, to === undefined ? 1.2 : to];
  return [from, to];
}

function autoMotion(props) {
  props = props || {};

  const items = props.items;
  if (!Array.isArray(items) || items.length === 0) {
    fail('items 至少需要 1 项（switch 恰好 2 项）');
  }

  const effect = pick(props.effect, 'scale-in');
  if (EFFECTS.indexOf(effect) < 0) {
    fail('effect 必须是 ' + EFFECTS.join(' / ') + ' 之一（得到 ' + JSON.stringify(effect) + '）');
  }

  const trigger = pick(props.trigger, 'auto');
  if (TRIGGERS.indexOf(trigger) < 0) {
    fail('trigger 必须是 ' + TRIGGERS.join(' / ') + ' 之一（得到 ' + JSON.stringify(trigger) + '）');
  }

  const mode = pick(props.mode, 'scale');
  if (MODES.indexOf(mode) < 0) {
    fail('mode 必须是 ' + MODES.join(' / ') + ' 之一（得到 ' + JSON.stringify(mode) + '）');
  }

  const direction = pick(props.direction, 'left');
  if (DIRECTIONS.indexOf(direction) < 0) {
    fail('direction 必须是 ' + DIRECTIONS.join(' / ') + ' 之一（得到 ' + JSON.stringify(direction) + '）');
  }

  const loop = pick(props.loop, false);
  if (typeof loop !== 'boolean') {
    fail('loop 必须是布尔值（得到 ' + JSON.stringify(loop) + '）');
  }
  const easing = pick(props.easing, true);
  if (typeof easing !== 'boolean') {
    fail('easing 必须是布尔值（得到 ' + JSON.stringify(easing) + '）');
  }

  if (effect === 'switch' && items.length !== 2) {
    fail('effect="switch" 必须恰好 2 个 item（当前 ' + items.length + ' 个）');
  }
  // switch 的 loop 是「点击启动后无限循环」，平台结构已按单层覆盖修正；
  // 其余 click 效果仍然是一次性触发，loop 会变成「永远不触发第二次」，直接拒绝。
  if (effect !== 'switch' && trigger === 'click' && loop) {
    fail('trigger="click" 与 loop=true 不能同时用（点击只触发一次；要循环请用 trigger="auto"；switch 例外）');
  }

  const W = num(pick(props.width, P.WECHAT_BODY_WIDTH), 'width', { positive: true });
  const H = num(pick(props.height, 500), 'height', { positive: true });
  const delay = num(pick(props.delay, 0), 'delay', { nonNegative: true });
  const stagger = num(pick(props.stagger, T.motion.stagger.item), 'stagger', { nonNegative: true });
  const cycle = num(pick(props.cycle, 6), 'cycle', { positive: true });
  const hold = num(pick(props.hold, 2), 'hold', { nonNegative: true });
  const durDefault = effect === 'switch' ? T.motion.dur.switch : 0.8;
  const topDur = num(pick(props.dur, durDefault), 'dur', { positive: true });
  const distance = num(pick(props.distance, P.WECHAT_BODY_WIDTH), 'distance', { positive: true });
  const angleDefault = effect === 'switch' ? -90 : -180;
  const angle = num(pick(props.angle, angleDefault), 'angle');
  const topFrom = props.from === undefined ? undefined : num(props.from, 'from');
  const topTo = props.to === undefined ? undefined : num(props.to, 'to');

  if (effect === 'limited' && !(hold > 0)) {
    fail('effect="limited" 的 hold 必须是正数（当前 ' + hold + '）');
  }

  // 先解析每项（内容 + 覆盖值），再做 switch 的 cycle 校验：
  // item 0 的 dur 可能覆盖顶层 dur，cycle 必须给「淡出 + hold + 淡入」留出时间。
  const itemData = items.map(function (item, i) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      fail('items[' + i + '] 必须是对象');
    }
    const content = itemContent(item, i, W, H);
    const itemDur = item.dur === undefined
      ? topDur
      : num(item.dur, 'items[' + i + '].dur', { positive: true });
    const itemDelay = item.delay === undefined
      ? delay
      : num(item.delay, 'items[' + i + '].delay', { nonNegative: true });
    const itemDistance = item.distance === undefined
      ? distance
      : num(item.distance, 'items[' + i + '].distance', { positive: true });
    const itemAngle = item.angle === undefined
      ? angle
      : num(item.angle, 'items[' + i + '].angle');
    const itemFrom = item.from === undefined
      ? topFrom
      : num(item.from, 'items[' + i + '].from');
    const itemTo = item.to === undefined
      ? topTo
      : num(item.to, 'items[' + i + '].to');
    return {
      content: content,
      dur: itemDur,
      delay: itemDelay,
      distance: itemDistance,
      angle: itemAngle,
      from: itemFrom,
      to: itemTo,
    };
  });

  if (effect === 'switch' && !(cycle > itemData[0].dur + hold)) {
    fail('effect="switch" 的 cycle 必须大于 dur + hold（当前 cycle=' + cycle +
      '，dur=' + itemData[0].dur + '，hold=' + hold + '；要留出 A 淡入的时间）');
  }

  const clickable = trigger === 'click';
  const hotspot = clickable ? clickHotspot(W, H) : '';
  const layers = [];

  if (effect === 'switch') {
    // 底层 B：静态、常显、不接点击。A 淡出时露出它。
    const b = '<g pointer-events="none" opacity="1">' + itemData[1].content + '</g>';

    const a = itemData[0];
    const begin = beginFor(trigger, a.delay);
    const total = cycle;
    const fadeEnd = a.dur / total;
    let holdEnd = (a.dur + hold) / total;
    // hold:0 时 fadeEnd === holdEnd；keyTimes 必须严格递增，给一个极小平台。
    if (!(holdEnd > fadeEnd)) holdEnd = fadeEnd + 1e-6;
    if (!(holdEnd < 1)) holdEnd = 1 - 1e-6;
    if (!(fadeEnd > 0 && holdEnd > fadeEnd && holdEnd < 1)) {
      fail('effect="switch" 的 cycle 太小，无法排出 0 < fadeEnd < holdEnd < 1 的 keyTimes');
    }
    const kt = '0;' + fmtKeyTime(fadeEnd) + ';' + fmtKeyTime(holdEnd) + ';1';
    const inner = contentGroup(a.content, clickable) + hotspot;

    // A 的 opacity 是唯一「点击必须触发」的动画；restart="never" 让动画跑完后
    // 重复点击变成 no-op（A 在 opacity 0 时仍可点，这是 SMIL 的命中规则）。
    const opHtml = opacityAnim(['1', '0', '0', '1'], kt, total, begin, loop,
      easing, T.motion.curve.inOut, 'never');

    let aHtml;
    if (mode === 'fade') {
      aHtml = '<g opacity="1">' + opHtml + inner + '</g>';
    } else if (mode === 'rotate') {
      const cx = W / 2;
      const cy = H / 2;
      const r0 = '0 ' + cx + ' ' + cy;
      const r1 = a.angle + ' ' + cx + ' ' + cy;
      const rot = transformAnim('rotate', [r0, r1, r1, r0], kt, total, begin,
        loop, easing, T.motion.curve.inOut, 'never');
      aHtml = '<g opacity="1">' + opHtml + rot + inner + '</g>';
    } else {
      const pair = scalePair('switch', a.from, a.to);
      const sc = transformAnim('scale', [pair[0], pair[1], pair[1], pair[0]],
        kt, total, begin, loop, easing, T.motion.curve.inOut, 'never');
      aHtml = '<g opacity="1">' + opHtml + scaleStage(inner, sc, W, H) + '</g>';
    }

    layers.push(b);
    layers.push(aHtml);
  } else {
    for (let i = 0; i < itemData.length; i++) {
      const d = itemData[i];
      const begin = beginFor(trigger, d.delay + i * stagger);
      const inner = contentGroup(d.content, clickable) + hotspot;
      const entranceCurve = T.motion.curve.out;
      const exitCurve = T.motion.curve.inOut;

      if (effect === 'scale-in' || effect === 'scale-out' || effect === 'center-shrink' ||
          effect === 'stamp-in') {
        const pair = scalePair(effect, d.from, d.to);
        // 入场循环：起点→终点→终点→起点；出场循环：起点→起点→终点→起点。
        // 后者配合 opacity 0;1;1;0，让 t=0（不可见）与 t=1（不可见）都停在起点，
        // 循环边界不会从终态跳回起点（否则每轮开头闪一下全尺寸内容）。
        //
        // stamp-in 也走「起点;起点;终点;起点」：可见段从 tIn 开始，此时必须仍在
        // 2 倍 / -15°，随后才完成 2→1、-15°→0° 的盖章动作。若用入场类的
        // 「起点→终点→终点→起点」，2→1 会发生在不可见的淡入段里——用户看到的
        // 是「已盖好的章停住，然后反向弹回 2 倍再淡出」，不是盖章。
        //
        // center-shrink 循环：缩→长回弹→停（[1,0.8,1,1]）。末段停在 1，避免
        // 旧版 [1,0.8,0.8,1] 在最后 4% 从 0.8 可见地快弹回 1。
        let scaleValues;
        if (!loop) scaleValues = [pair[0], pair[1]];
        else if (effect === 'scale-in') scaleValues = [pair[0], pair[1], pair[1], pair[0]];
        else if (effect === 'center-shrink') scaleValues = [pair[0], pair[1], pair[0], pair[0]];
        else scaleValues = [pair[0], pair[0], pair[1], pair[0]];
        const kt = loop ? loopKeyTimes(d.dur, cycle) : '0;1';
        const ad = loop ? cycle : d.dur;

        if (effect === 'center-shrink') {
          // 只缩不淡：没有 opacity 动画，基值恒 1，fill freeze 把终态钉住。
          // 循环值见上面的 [pair0,pair1,pair0,pair0]：缩→长回弹→停，首尾都是 1。
          const sc = transformAnim('scale', scaleValues, kt, ad, begin, loop,
            easing, exitCurve);
          layers.push('<g opacity="1">' + scaleStage(inner, sc, W, H) + '</g>');
        } else if (effect === 'stamp-in') {
          const cx = W / 2;
          const cy = H / 2;
          const r0 = '-15 ' + cx + ' ' + cy;
          const r1 = '0 ' + cx + ' ' + cy;
          // 循环时旋转也必须「起点;起点;终点;起点」：tIn 可见时还在 -15°，
          // 随后才转正，和 scale 的 2→1 同步完成盖章。
          const rotateValues = loop ? [r0, r0, r1, r0] : [r0, r1];
          const opValues = loop ? ['0', '1', '1', '0'] : ['0', '1'];
          const opHtml = opacityAnim(opValues, kt, ad, begin, loop, easing, entranceCurve);
          const sc = transformAnim('scale', scaleValues, kt, ad, begin, loop,
            easing, entranceCurve);
          const rot = transformAnim('rotate', rotateValues, kt, ad, begin, loop,
            easing, entranceCurve);
          layers.push('<g opacity="0">' + opHtml +
            stampStage(inner, sc, rot, W, H) + '</g>');
        } else {
          const entrance = effect === 'scale-in';
          // 出场类循环也走 0;1;1;0：先淡入（t=0 不可见时处于起点），再出场，
          // 末段归 0 后回到起点。首值 = 末值 = 0，repeatCount 循环边界无闪帧。
          const opValues = loop
            ? ['0', '1', '1', '0']
            : (entrance ? ['0', '1'] : ['1', '0']);
          const curve = entrance ? entranceCurve : exitCurve;
          const opHtml = opacityAnim(opValues, kt, ad, begin, loop, easing, curve);
          const sc = transformAnim('scale', scaleValues, kt, ad, begin, loop,
            easing, curve);
          layers.push('<g opacity="' + (entrance ? '0' : '1') + '">' + opHtml +
            scaleStage(inner, sc, W, H) + '</g>');
        }
        continue;
      }

      if (effect === 'limited') {
        const total = hold + d.dur;
        if (loop) {
          // 循环版：0→1（5% 淡入）→保持→0（末段淡出）。首值 = 末值 = 0，
          // 避免每轮从 0 硬跳回 1 的闪帧；holdEnd 仍按 hold/(hold+dur) 算。
          let holdEnd = hold / total;
          if (!(holdEnd > 0.05)) holdEnd = 0.05 + 1e-6;
          if (!(holdEnd < 1)) holdEnd = 1 - 1e-6;
          const kt = '0;0.05;' + fmtKeyTime(holdEnd) + ';1';
          const opHtml = opacityAnim(['0', '1', '1', '0'], kt, total, begin, loop,
            easing, exitCurve);
          layers.push('<g opacity="0">' + opHtml + inner + '</g>');
        } else {
          const mid = fmtKeyTime(hold / total);
          const kt = '0;' + mid + ';1';
          const opHtml = opacityAnim(['1', '1', '0'], kt, total, begin, loop,
            easing, exitCurve);
          layers.push('<g opacity="1">' + opHtml + inner + '</g>');
        }
        continue;
      }

      if (effect === 'rotate-out') {
        const cx = W / 2;
        const cy = H / 2;
        const r0 = '0 ' + cx + ' ' + cy;
        const r1 = d.angle + ' ' + cx + ' ' + cy;
        // 出场循环：起点;起点;终点;起点。t=0 不可见时在起点，tIn 可见后才开始转，
        // 末段在不可见状态下回到起点，循环边界无跳变。
        const rotValues = loop ? [r0, r0, r1, r0] : [r0, r1];
        const kt = loop ? loopKeyTimes(d.dur, cycle) : '0;1';
        const ad = loop ? cycle : d.dur;
        const opValues = loop ? ['0', '1', '1', '0'] : ['1', '0'];
        const opHtml = opacityAnim(opValues, kt, ad, begin, loop, easing, exitCurve);
        const rot = transformAnim('rotate', rotValues, kt, ad, begin, loop,
          easing, exitCurve);
        layers.push('<g opacity="1">' + opHtml + rot + inner + '</g>');
        continue;
      }

      if (effect === 'slide-out') {
        let dx = 0;
        let dy = 0;
        if (direction === 'left') dx = -d.distance;
        else if (direction === 'right') dx = d.distance;
        else if (direction === 'up') dy = -d.distance;
        else dy = d.distance;
        const start = '0 0';
        const end = dx + ' ' + dy;
        // 同 rotate-out：t=0 不可见时停在起点，出场段从 tIn 开始，末段回到起点。
        const trValues = loop ? [start, start, end, start] : [start, end];
        const kt = loop ? loopKeyTimes(d.dur, cycle) : '0;1';
        const ad = loop ? cycle : d.dur;
        const opValues = loop ? ['0', '1', '1', '0'] : ['1', '0'];
        const opHtml = opacityAnim(opValues, kt, ad, begin, loop, easing, exitCurve);
        const tr = transformAnim('translate', trValues, kt, ad, begin, loop,
          easing, exitCurve);
        layers.push('<g opacity="1">' + opHtml + tr + inner + '</g>');
        continue;
      }

      if (effect === 'shake-out') {
        // 7 段固定抖动。loop 时保留这套 7 段时钟（不是 4 段循环时钟）：
        // 抖动本身首尾都是 0,0，循环接缝不会跳；opacity 改成 0;1;1;0，
        // 首值 = 末值 = 0，避免每轮从 0 硬跳回 1 的闪帧。
        const trValues = ['0 0', '-8 0', '8 0', '-6 0', '6 0', '0 0', '0 0'];
        const trKt = '0;0.1;0.2;0.3;0.4;0.6;1';
        const opValues = loop ? ['0', '1', '1', '0'] : ['1', '1', '0'];
        const opKt = loop ? '0;0.1;0.6;1' : '0;0.6;1';
        const ad = loop ? cycle : d.dur;
        const opHtml = opacityAnim(opValues, opKt, ad, begin, loop, easing, exitCurve);
        const tr = transformAnim('translate', trValues, trKt, ad, begin, loop,
          easing, exitCurve);
        layers.push('<g opacity="1">' + opHtml + tr + inner + '</g>');
        continue;
      }

      // EFFECTS 已在入口校验，这里不可达；留着是为了以后新增 effect 时立刻暴露。
      fail('effect="' + effect + '" 还没有实现（可用：' + EFFECTS.join(' / ') + '）');
    }
  }

  const svg = P.svg({
    viewBox: '0 0 ' + W + ' ' + H,
    width: W,
    height: H,
    preserveAspectRatio: 'xMidYMin slice',
    children: layers.join(''),
  });

  return svg + P.mpStyleType();
}

module.exports = autoMotion;
