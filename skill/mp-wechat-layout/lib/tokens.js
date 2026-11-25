// mpdesign 全局 Design Token —— **唯一事实源**。
//
// 规则（组件与 primitives 都必须遵守）：
//   1. 组件只引**角色**（T.color.night.bg / T.type.lead.size / T.space.xl），
//      不引色值字面量——同一个语义在 24 个组件里必须落成同一个值。
//   2. props 覆盖用项目既定 guard 风格：
//        props.x === undefined ? T.* : props.x
//      （0 / false 是合法值的 prop 必须用 `!== undefined` 判，别用 `||`）。
//   3. 新增 token 必须**有消费方**：没有组件用到的 token 不进表（避免
//      变成「看着有、其实没人用」的假体系）。
//
// ── 三层自由度里的「文档级 theme」落在这里 ──
//
// T 已经不是一张静态常量表，而是一个**普通对象 + 每个根键一个 getter**：
//   T.color → 当前 active 主题的 color 根对象
// 组件的写法一个字不用改（仍是 `const T = require('../lib/tokens.js')` +
// `T.color.paper.bg`），但取值变成**渲染期**决定的——
//
//   T.withTheme({color:{night:{bg:'#010203'}}}, () => 渲染)
//
// 只在 fn 执行期间生效，退出即恢复（try/finally），可嵌套。
//
// 为什么用 getter 而不是 Proxy：
//   · Proxy 拦不到「被 freeze 的 target 上的写入」，invariant 规则会直接抛错，
//     主题层一旦想动 BASE 就会炸；
//   · getter 表更直白——Object.keys(T) 永远只有 token 根键，
//     JSON.stringify(T) 永远可序列化，调试时一眼能看出主题改了什么。
//
// 为什么 BASE 与 shell/article 分家：
//   article 是**画布与平台几何**（677 宽、拼缝、帧率档），shell 是**预览外壳**
//   （浏览器 UI，不进文章）。这两层是硬约束，主题改了就等于把产物放不进
//   微信，所以它们不参与主题化。
//
// 取值来源：内部设计记录（未随公开导出提供）
// §五 Token Schema（逐字实现）。依据是六篇参考文章里**有证据的精度参数**
// 与两个同类 skill 的方法论（色板角色化 / 字号 5 阶 / 曲线与时长分组）。
//
// 微信约束：禁 <style> / class / @media / CSS var → token 是 CommonJS 常量
// （与 lib/ 现有模块同风格，零依赖），组件把值拼进 style 属性或 SVG 呈现属性。
// 时长 token 一律**数字秒**，使用点过 P.fmtSec() 收敛，不在 token 里混两种单位。
'use strict';

// 深冻结：顶层与嵌套对象都不可改。
//
// 只 Object.freeze 顶层的话，T.color.night.bg 仍然可被运行时改写——
// 「防 mutation」就只防了一半。递归冻结的成本是一次性遍历（几十个键），
// 换来的是整张表真正不可变。
function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
  Object.keys(obj).forEach(function (k) { deepFreeze(obj[k]); });
  return Object.freeze(obj);
}

// ── 基准 token 表 ──
//
// 取值一个都没改，只是从「导出的 T」改名成「基准 BASE」：现在 T 是带 getter 的
// 视图（见文件头），BASE 才是那张**深冻结**的表本身。
const BASE = {
  color: {
    // 深色上下文（封面 / 弹幕 / 翻牌正面 / hero 块）
    night: {
      bg: '#12212b',        // 现有 reveal / popup / card-flip / danmaku 封面底（真机验证族）
      surface: '#1b2f3d',  // 深色内次级面（比 bg 亮 2–6 明度点）
      ink: '#f2f7f9',      // 现有封面字色
      muted: '#9fb3bf',    // 深色上的次要文字（对 bg ≥ 4.5:1）
    },
    // 浅色上下文（正文 / 弹窗 / 翻牌答案 / 图解卡）
    paper: {
      bg: '#f7f9fa',       // 现有正文底
      surface: '#ffffff',  // 浅色内次级面（卡中卡）
      ink: '#1f2d33',      // 现有正文字色
      muted: '#5c6b76',    // 浅色上的次要文字
    },
    line: '#e8e8e8',                 // 浅色分隔线
    lineNight: 'rgba(255,255,255,0.12)', // 深色分隔线（半透明白叠深底）
    media: '#fff',                   // 图上元素（指示器圆点）用色——照片上高对比
    placeholder: '#f0f0f0',         // 图未加载占位底（收敛 19 处散值）
    bubble: 'rgba(0,0,0,0.45)',      // 弹幕气泡底（半透明白黑叠图，文字可读）
  },
  type: {                            // 5 阶（上限），阶比 1.2–1.25；固定 px
    hint: { size: 13, leading: 1.5 },   // 标签 / 提示字
    para: { size: 16, leading: 1.7 },   // 段落正文（foreignObject 内 HTML 文字）
    item: { size: 20, leading: 1.6 },   // 条目 / 图上短文字（svg-card 条目、danmaku）
    lead: { size: 24, leading: 1.5 },   // 交互项与触发行（各组件 items、封面行、popup 行）
    title: { size: 30, leading: 1.35 }, // 封面主标与卡片标题
  },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, '2xl': 24, '3xl': 32, '4xl': 48 },
  radius: {
    none: 0,
    card: 10,     // svg-card 现有 rx
    frame: 20,    // 帧容器
    pill: '999px' // danmaku 气泡（药丸）
  },
  motion: {
    // 交互时长（秒）—— UI 反馈层
    dur: {
      switch: 0.4,  // 各组件切换时长统一 0.4
      expand: 3,    // reveal 慢展签名值
      open: 1.2,    // clip-reveal
      grow: 3,      // dismiss-overlay
      float: 1,     // 轻摇
    },
    // 内容节奏时长（秒）—— 叙事层，随内容不走 UI
    pace: {
      carousel: 1.2,   // auto / swipe perFrame 默认
      danmaku: 6,      // 弹幕基准时长
      parallax: 8,     // 视差基准时长
      cardReveal: 0.9, // svg-card 逐条点亮
      zoneFade: 0.3,   // zone-flip 淡入
      banish: 0.01,    // 灭区瞬时
    },
    curve: {
      inOut: '0.42 0 0.58 1', // 实测 ease-in-out
      out: '0.22 1 0.36 1',   // ease-out
      expo: '0.16 1 0.3 1',   // ease-expo
      // 塌陷曲线（a1 效果 6 原参）——控制点 (1,0)→(1,0)，即「全程贴末值」：
      // 0.01s 的塌陷里观感上不可感知，保留只为与 a1 原参逐字一致。唯一消费方
      // 是 spacer-collapse 的 height 动画（编辑器排版工具，不是读者效果）。
      collapse: '1 0 1 0',
    },
    stagger: { item: 0.25 },   // motion-in 错峰
  },
  article: {
    canvas: 677,              // 迁自 primitives.WECHAT_BODY_WIDTH（原样 re-export）
    seam: '-0.33vw',          // 拼缝推荐值（通栏；默认仍关）
    seamPx: '-1px',           // ×32 / ×5 的像素档
    walk: { fps10: 0.1, fps12: 0.083 }, // 走带帧率档位——perFrame 取值指导
    float: { amp: 12.5 },     // 轻摇振幅（677 画布的 1.85%）
    dot: { r: 6, gap: 30 },   // 指示器圆点
  },
  shell: {                     // 预览外壳系统层（浏览器 UI，不进文章）
    bg: '#f5f6f7', surface: '#fff', ink: '#1a1a1a', line: '#e8e8e8', muted: '#888',
    type: { micro: 12, small: 13, body: 14, title: 20 },
    radius: { card: 8, banner: 6 },
    sys: {
      error: '#c62828', errorBg: '#ffebee',
      warn: '#8d6e00', warnBg: '#fff8e1',
      ok: '#2e7d32', okBg: '#e8f5ee',
    },
  },
};

// 基准表深冻结：主题层只能读它，不能改它。
deepFreeze(BASE);

// ── 主题层 ──

// 允许被主题覆盖的根。article / shell **不可主题化**：
//   article = 画布与平台几何（677 宽、拼缝档位、帧率档）——改了就放不进微信；
//   shell  = 预览外壳（浏览器 UI），它本来就不进文章正文。
const THEMEABLE_ROOTS = ['color', 'type', 'space', 'radius', 'motion'];

// 当前生效的主题。默认 = BASE；withTheme 期间 = 合并后的主题对象。
let active = BASE;

// T 是**普通对象**：每个根键一个 getter，getter 返回 active 主题的对应根。
// 组件照旧 `const T = require('../lib/tokens.js')` 就能拿到当前主题下的值。
const T = {};
for (const root of Object.keys(BASE)) {
  Object.defineProperty(T, root, {
    enumerable: true,
    get: function () { return active[root]; },
  });
}

// plain object 判定：主题值必须是「字面量对象」，不是数组、不是 Date/Map、
// 也不是某个 class 实例——否则深合并的行为没法预测（class 实例的自定义原型
// 会被丢进产物里）。
function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

// 报错时把值说清楚：类型 + 值（截断），比只报 typeof 有用得多。
function describe(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '数组';
  if (typeof v === 'string') return '字符串 "' + (v.length > 40 ? v.slice(0, 40) + '…' : v) + '"';
  if (typeof v === 'number') return '数字 ' + String(v);
  if (typeof v === 'boolean') return '布尔 ' + String(v);
  if (typeof v === 'object') return '对象';
  return typeof v;
}

function themeError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// 合并一层：base 层的每个键要么被 theme 覆盖，要么原样保留。
// base 是对象 → theme 必须给对象；base 是标量 → theme 必须给同类的标量。
function mergeLevel(baseObj, themeObj, path) {
  if (!isPlainObject(themeObj)) {
    throw themeError('THEME_TYPE_MISMATCH',
      '主题路径 ' + path + ' 在基准里是对象，theme 必须给对象（得到 ' + describe(themeObj) + '）');
  }
  const out = {};
  for (const k of Object.keys(baseObj)) out[k] = baseObj[k];
  for (const k of Object.keys(themeObj)) {
    if (!Object.prototype.hasOwnProperty.call(baseObj, k)) {
      throw themeError('THEME_UNKNOWN_PATH',
        '主题路径 ' + path + '.' + k + ' 不存在（该层可用键：' + Object.keys(baseObj).join(', ') + '）');
    }
    const bv = baseObj[k];
    const tv = themeObj[k];
    if (isPlainObject(bv)) {
      out[k] = mergeLevel(bv, tv, path + '.' + k);
    } else {
      out[k] = mergeScalar(path + '.' + k, bv, tv);
    }
  }
  return out;
}

// 标量覆盖：数字必须是有限数，字符串必须非空。
// 颜色**不校验格式**——rgba / hex / var() / 微信能吃的各种写法都放过，
// 这层只管「值是不是它该有的类型」。
function mergeScalar(path, baseVal, themeVal) {
  if (typeof baseVal === 'number') {
    if (typeof themeVal !== 'number' || !isFinite(themeVal)) {
      throw themeError('THEME_TYPE_MISMATCH',
        '主题路径 ' + path + ' 必须是有限数字（得到 ' + describe(themeVal) + '）');
    }
    return themeVal;
  }
  if (typeof baseVal === 'string') {
    if (typeof themeVal !== 'string' || themeVal.trim() === '') {
      throw themeError('THEME_TYPE_MISMATCH',
        '主题路径 ' + path + ' 必须是非空字符串（得到 ' + describe(themeVal) + '）');
    }
    return themeVal;
  }
  throw themeError('THEME_TYPE_MISMATCH',
    '主题路径 ' + path + ' 的基准值类型不支持覆盖（' + describe(baseVal) + '）');
}

// 把 theme 深合并到 BASE，返回**冻结**的新主题。
// 空对象直接返回 BASE 本体（不复制、不新建对象）。
function resolveTheme(theme) {
  if (!isPlainObject(theme)) {
    throw themeError('THEME_INVALID', 'theme 必须是普通对象（得到 ' + describe(theme) + '）');
  }
  const keys = Object.keys(theme);
  if (keys.length === 0) return BASE;
  const out = {};
  for (const root of Object.keys(BASE)) out[root] = BASE[root];
  for (const k of keys) {
    if (THEMEABLE_ROOTS.indexOf(k) < 0) {
      throw themeError('THEME_NOT_ALLOWED',
        '主题路径 theme.' + k + ' 不可主题化——只有 ' + THEMEABLE_ROOTS.join(' / ') +
        ' 可覆盖（' + k + ' 是画布 / 预览外壳的硬约束）');
    }
    out[k] = mergeLevel(BASE[k], theme[k], 'theme.' + k);
  }
  return deepFreeze(out);
}

// 在主题下执行 fn：同步、try/finally 恢复、可嵌套。
//
// theme 为 undefined / null / {} 时**不改变**当前主题（直接调 fn）——
// 嵌套时内层若传了空主题，绝不能把外层主题清掉。
function withTheme(theme, fn) {
  if (typeof fn !== 'function') {
    throw themeError('THEME_INVALID', 'withTheme(theme, fn) 的第二个参数必须是函数');
  }
  if (theme === undefined || theme === null) return fn();
  if (isPlainObject(theme) && Object.keys(theme).length === 0) return fn();
  const resolved = resolveTheme(theme);
  const previous = active;
  active = resolved;
  try {
    return fn();
  } finally {
    active = previous;
  }
}

// 控制面 API 挂在 T 上，但**不可枚举**——
// Object.keys(T) 只能看到 token 根键，JSON.stringify(T) 也不会把函数与
// BASE 混进产物里。
Object.defineProperties(T, {
  withTheme: { value: withTheme, enumerable: false },
  resolveTheme: { value: resolveTheme, enumerable: false },
  currentTheme: { get: function () { return active; }, enumerable: false },
  BASE: { value: BASE, enumerable: false },
});

// 可主题化 / 不可主题化的根清单也导出（**不可枚举**，理由同上一组）：
// capabilities.js 的 theme schema 直接引用它们，不复制一份。
// FIXED_ROOTS 由 BASE 的键减去 THEMEABLE_ROOTS 得出——「不可主题化的根」
// 是**算出来的**，不是手写死的清单：BASE 以后加了新根，它自动进 FIXED_ROOTS。
const FIXED_ROOTS = Object.keys(BASE).filter(function (k) {
  return THEMEABLE_ROOTS.indexOf(k) < 0;
});

Object.defineProperties(T, {
  THEMEABLE_ROOTS: { value: THEMEABLE_ROOTS.slice(), enumerable: false },
  FIXED_ROOTS: { value: FIXED_ROOTS, enumerable: false },
});

module.exports = T;
