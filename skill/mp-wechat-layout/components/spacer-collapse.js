// 占位塌陷（spacer-collapse）——先把版面撑开、再把占位高度收掉的**编辑器排版工具**手法。
//
// ★★★ 语义边界（本组件的头等大事，先读这里再读代码）★★★
//
//   ① 这是**编辑器排版工具**的手法，**不是给读者看的效果**。出处
//      `立项调研资料：案例分析-a1-大疆MicMini2S.md` 效果 6 原文：
//      「这是编辑器排版工具的手法，不是给读者看的效果……在图片未加载完成时
//      锁住滚动位置、防内容跳动」。
//   ② **读者看不到任何动画**：塌陷 dur 默认 0.01s（10ms，比一帧 16ms 还短），
//      加上 begin 延迟 0.3s 都在加载窗口内，观感上只是「版面先撑开后归位」，
//      没有任何可感知的形变动画。
//   ③ **作用是撑开版面再收起、防内容跳动**：图片未加载完成时正文高度是塌的，
//      后面的内容会往上窜；一个百万像素级的 svg 先把版面撑到最终高度，把滚动
//      位置锁住，等图片落定后再用 10ms 把占位高度打到 0 并冻结。
//   ④ **不许为了「看起来在动」加花哨动画**。这个组件的全部价值就是「不跳」——
//      任何额外的缓动、循环、渐隐都是把工具手法伪装成读者效果，违背复刻初衷。
//      所以产物里只有一条 height 动画、一次性的、无 repeatCount。
//   ⑤ 巨型 spacer（a6 的 33340 高、F15）**不在本组件范围**（a6 分析建议先不
//      复刻，controller 裁定）。本组件只收 a1 效果 6 的「占位塌陷」形态。
//
// ── 机制与结构（a1 效果 6 原样，750 派 → 本项目 677 派）──
//
// a1 原文（效果 6，×2 实例）：
//   <section><svg viewbox="0 0 750 750" width="100%" height="1000000">
//     <animate attributename="height" begin="0.3s" dur="0.01s" values="100000;0"
//              calcmode="spline" keysplines="1 0 1 0" fill="freeze"/>
//   </svg></section>
//
// 本项目形态（画布换 677，其余原参照抄）：
//   <svg viewBox="0 0 677 {height}" width="677">
//     <animate attributeName="height" begin="{delay}s" dur="{dur}"
//              values="{height};0" calcMode="spline" keySplines="1 0 1 0" fill="freeze"/>
//   </svg>
//
// 三个字段为什么这么写：
//   · viewBox 高 = height（100000）且**不写 height 属性**——与其余组件同一约定
//     （P.svg 的注释：微信把 svg 盒钳到正文框宽时**不缩 height 属性**，写了
//     盒子就是「框宽 × 写死高」，与按 viewBox 比例缩放的邻居比例不一致；不写则
//     盒高按 viewBox 比例随宽度等比缩放 = width × height/677，画布 1:1 时正好
//     是 height）。初始占位高度与动画首值因此天然相等。
//   · values="{height};0"：撑开态就是 height 本身，终态 0 = 占位收干净。
//     SMIL 动画作用于**自己的父元素**，所以 <animate> 必须是 <svg> 的直接子元素
//     （嵌进 <g>/<rect> 动的就是那层，不是版面——同 reveal 的实测纪律）。
//   · fill="freeze" + 无 repeatCount：塌一次就永久停在 0。height 动画配
//     repeatCount="indefinite" 在 2022.3 后循环失效（warnSVGPitfalls 会告警，
//     a1/a6 的 width/height 动画也都没写），且本手法语义上就该塌一次。
//
// calcMode="spline" + keySplines 是 a1 原参（一条 keySpline = values 两段 − 1，
// 段数齐；缺它 smilAnimate 的 spline 守卫会抛错，浏览器也会整条丢弃缓动声明）。
// 曲线值来源：T.motion.curve.collapse（'1 0 1 0'，控制点 (1,0)→(1,0) 全程贴末值）。
// 0.01s 的塌陷里缓动观感上不可感知，保留只为与原参一致——所以它走 token 而不是
// 就地写字面量：a1 原值不因「审美归口」而漂，归口的是**写法**。
//
// ── 与 validate 的既有关系 ──
//
// validate.js ②c「有 height 动画的 SVG，viewBox 高必须 ≥ 动画最大值」只认
// <svg> **直接子元素**上的 height 动画（嵌套在 rect/g 里的是热区缩成 0 那类，
// 跟 svg 自身高度无关，排除在外——语义一致）。本组件的动画正是直接子元素、
// 且 viewBox 高 = 动画首值 = 100000，天然相等通过，不需要为它改校验器。
//
// 参数：
//   height  占位高度（用户单位，默认 100000——a1 原参的「百万像素级」）。
//           必须是正有限数（数字，字符串 '100000' 一类静默接受正是 viewBox
//           与设计稿漂移的根因，同 ghost-links 的 Minor ③ 纪律）
//   delay   加载后多久开始塌陷（秒，默认 0.3——a1 原参，给图片加载留窗口）；
//           必须是非负有限数（负延迟等于文档加载即塌，占位形同虚设）
//   dur     塌陷时长（默认 '0.01s'——a1 原参）；兼容数值与 'Ns' 字符串
//           （与 P.fmtSec 同源），必须是有限正秒数（0 或负数 SMIL 直接不收）
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

const DEFAULT_HEIGHT = 100000;
const DEFAULT_DELAY = 0.3;
const DEFAULT_DUR = '0.01s';

// dur 兼容数值（0.01）与已带 s 后缀的字符串（'0.01s'）——与 clip-reveal 的
// toDurNum 同源（P.fmtSec 也吃这两种）。
function toDurNum(v) {
  if (typeof v === 'number') return v;
  return Number(String(v).replace(/s$/i, ''));
}

function spacerCollapse(props) {
  props = props || {};

  const height = props.height === undefined ? DEFAULT_HEIGHT : props.height;
  if (!(typeof height === 'number' && isFinite(height) && height > 0)) {
    // 数值类用 String() 不用 JSON.stringify：后者把 Infinity/NaN 序列化成
    // 「null」，报错信息会指向一个不存在的值（String 给 'Infinity' / 'NaN'）。
    throw new Error('spacer-collapse: height 必须是正有限数（占位高度，把版面撑开用，得到 ' +
      String(height) + '）');
  }

  const delay = props.delay === undefined ? DEFAULT_DELAY : props.delay;
  if (!(typeof delay === 'number' && isFinite(delay) && delay >= 0)) {
    throw new Error('spacer-collapse: delay 必须是非负有限秒数（加载后多久开始塌陷，得到 ' +
      String(delay) + '）');
  }

  const dur = props.dur === undefined ? DEFAULT_DUR : props.dur;
  const durNum = toDurNum(dur);
  if (!(isFinite(durNum) && durNum > 0)) {
    throw new Error('spacer-collapse: dur 必须是有限正秒数（塌陷时长，得到 ' +
      String(dur) + '）');
  }

  // begin 走 fmtSec：smilAnimate 只对 dur 过 fmtSec，begin 是原样透传的——
  // 0.3 直接拼进去会是 begin="0.3"（无单位），SMIL 解析失败整条动画静默失效。
  //
  // ★ style: 'display:block' 是必须的（2026-11-14 审计 F3）★
  // 根 <svg> 默认是 inline 元素：即使 height 动画把 SVG 自身 computed height
  // 打到 0，它在块容器里仍会留下一个 line-height:normal 的行盒（16px 字体约
  // 21px），版面收不干净。display:block 让 svg 变成块级盒，行盒消失，塌陷后
  // 所在 section 的高度才真正归 0。不要改动画参数（delay/dur/values 仍是 a1 原参）。
  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    width: P.WECHAT_BODY_WIDTH,
    style: 'display:block',
    children: P.smilAnimate({
      attributeName: 'height',
      values: height + ';0',
      begin: P.fmtSec(delay),
      dur: dur,
      calcMode: 'spline',
      keySplines: T.motion.curve.collapse,
      fill: 'freeze',
    }),
  });

  return svg + P.mpStyleType();
}

module.exports = spacerCollapse;
