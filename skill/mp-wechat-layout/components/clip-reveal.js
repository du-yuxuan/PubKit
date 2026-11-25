// 超慢 width 扩张展开（clip-reveal）—— a6 效果 ④「点击展开长图」的复刻。
//
// 平台对照：立项调研资料：案例分析-a6-OPPOFindX10.md §2.5（效果 ④，
// svg#43 点击展开块：折叠封面 1080×125 + 展开全图 1080×2251 + 扩张器 1080×125，
// width 100%→1899% / dur=12000s / keyTimes="0;0.0001;1"）与 §5.2（props 契约
// 草案 + 两条内部计算公式 + 四条实现红线）。本组件照 §5.2 草案落地，
// 画布换成本项目的 677。
//
// ── 与 reveal 的分工（两个都要留，按内容类型选）──
//
//   reveal        动 **height**，内容在 foreignObject 里（HTML 富排版），
//                 **已真机验证**（五轮真机反馈收敛，见该组件头注释）
//   clip-reveal   动 **width**，内容是**图不是 HTML**（两张底图塞进零高壳），
//                 **只有本机 Chromium 证据**（a6 §2.5 逐帧采样：扩张器宽
//                 373.94→7102.25px、过渡 1.185s 完成、ease-in-out 中点进度
//                 0.524；外层容器高 41.3→820px、全图露出 0→778/779.5px）
//
// 为什么 clip-reveal 不沿用 reveal 的 foreignObject 方案：本组件展开的载体是
// **图**，图走根 `<svg>` 元素自己的 CSS background-image（svgBgCard，a6 路线
// A——根 svg 是 replaced element、有盒，background-image 正常绘制；SVG 图形
// 子元素无盒、不绘制，见 primitives.js imageRect 上方的渲染边界表）。reveal
// 的内容是 HTML，必须放 foreignObject（微信把 foreignObject 里的 HTML 提到
// SVG 图层之外按正文流渲染）。两条路线的渲染边界不同，别互相搬。
//
// ── 机制：不加载第二张图、不做透明度过渡，纯粹「把裁剪窗口撑大」──
//
// 三层壳（一个不能少，照 §5.2 草案）：
//
//   <section 裁剪窗 style="…overflow:hidden…">        ← 高度由唯一在流内的兄弟决定
//     <section 零高壳 style="height:0">               ← 不占布局，两张图都溢出
//       <svg 封面 viewBox="0 0 677 {coverH}" background-image:url(封面)/>
//       <svg 全图 viewBox="0 0 677 {fullH}"  background-image:url(全图);
//            margin-top:-{seam}px/>                    ← 负 margin 消拼缝
//     </section>
//     <section 扩张器宿主 style="…margin-bottom:-{gapBottom}px;pointer-events:none">
//       <svg 扩张器 viewBox="0 0 677 {coverH}" style="outline:none;max-width:none !important">
//         <g><rect 灭区热区 opacity:0 pointer-events:painted>
//           <animate attributename="x" values="10000" …/>   ← 点击后把热区移出画布
//         </rect></g>
//         <animate attributename="width" values="100%;{expandPct}%;{expandPct}%"
//                  keyTimes="0;0.0001;1" dur="{smilDur}s" …/>
//       </svg>
//     </section>
//   </section>
//
// 折叠态：扩张器宽 = 100%（= 正文框宽），高按 viewBox 比例 = coverH → 裁剪窗
// 高 = coverH → 只裁出封面那一截，全图被裁掉。点击后：扩张器宽涨到
// expandPct%，**高度按 viewBox 比例跟着涨同样倍数** → 裁剪窗的裁剪线跟着下移
// → 全图自上而下露出。扩张器自身不可见（无图形子元素、无背景图），它只是一根
// 「按比例长大的尺」；灭区热区 rect 叠在封面位置上当点击目标。
//
// 两条内部计算组件自算（本组件的主要价值，别推给调用方——§5.2 明言）：
//
//   expandPct = ((coverH + fullH - gapTop - gapBottom) / coverH * 100)
//               → 输出 toFixed(1)，且**ceil 到 0.1 精度**（宁多勿少：多撑只多露
//                 几像素白，少撑会露出没展开完的图）
//   smilDur   = dur / keyTimes[1] = dur / 0.0001
//               → 默认 dur 1.2s → 12000s（P2 起与 keyTimes 三段、spline 双
//                 keySplines、fill=freeze、无 repeatCount 一起收进 P.slowWidth，
//                 与 dismiss-overlay 共用，见该函数注释）
//
// keyTimes 固定 '0;0.0001;1' 的两段分工：段 1 = [0, 0.0001] **承载真正的过渡**
// （100%→expandPct%），段 2 = [0.0001, 1] 是 expandPct%→expandPct% 的常量保持。
// 有效时长 = dur × keyTimes[1] = 1.2s；把 dur 撑到 12000s 的功能收益是动画
// 「永不结束」（≈3.3 小时），配 fill="freeze" + restart="never" → 一次性、
// 永久、不可重触发，用户误触第二次没有任何反应（a6 §2.5 实测语义）。
// 与 reveal 是同一招的镜像用法（reveal 的小段当折叠态保持、大段当过渡；
// 这里小段当过渡、大段当终态保持）——见上面「与 reveal 的分工」。
//
// ── 四条实现红线（每条都有本机实测或本项目历史背书）──
//
// ① values/keyTimes/keySplines **段数必须齐**（3/3/2）：3 个 values 需要 2 条
//    keySplines（段数 - 1），少一条浏览器**整条丢弃**动画——不报错、不降级，
//    就是不动（primitives.js smilAnimate 的 spline 守卫同一条）。
// ② expandPct **不小于** (coverH+fullH-gapTop-gapBottom)/coverH×100：本组件用
//    ceil01（向上取到 0.1）实现「宁多勿少」。
// ③ **绝不给这条 width 动画加 repeatCount="indefinite"**：width/height 动画 +
//    repeatCount=indefinite 在 2022.3 后循环失效（content.js:724-730 的
//    warnSVGPitfalls 会告警），a6 的两条 width 动画也都没写（有限次 + freeze）。
// ④ 扩张器根 svg 的 style 里**手写 outline:none**：sanitizeSVG 的 outline 补齐
//    只作用于后代（querySelectorAll('*') 不含根自身，content.js:873-894），
//    根 svg 收不到——Android 点击后的焦点框要在 style 里自己写。
//    （两张底图走 svgBgCard，它已自带 outline:none 与不带引号的 url()。）
//
// ── 真机验证缺口（未经编辑器注入链路 / 微信真机验证）──
//
// 1. **width 百分比 + fill=freeze + restart=never 在微信里的冻结语义**：现有
//    证据只有本机 Chromium（a6 §2.5 逐帧实测）。微信若忽略 width 的 CSS 动画
//    路径，展开块直接不动。验证法：注入最小实例，真机点一下，量外层 section
//    高度变化。
// 2. **keyTimes 小数 + 超大 dur 在微信解析器下的行为**：a6 原文写的是小写
//    `keytimes`，靠 HTML 解析器的 SVG 属性大小写纠正表才变成 keyTimes；微信
//    解析器是否同样纠正未经实测。本组件直接产 camelCase（smilAnimate 的
//    buildAttrs），不依赖纠正表——但解析行为本身仍未真机确认。
// 3. **touchstart 触发**：beginOf 放行、本机 Chromium 认，微信是否认未测
//    （a6 案例分析 §六#5 同款缺口；机制见 §2.8）。
// 4. **负 margin 拼缝（margin-top）**：微信已知抹平负 margin-left，负
//    margin-top 只在**小值**上验证过（-1px 量级，a6 原文同值）。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 画布宽：与 svgBgCard / 顶层 svg 同一基准（微信正文容器宽）。
const W = P.WECHAT_BODY_WIDTH;

// 默认展开时长（秒）与缓动。缓动走 design token（T.motion.curve.inOut =
// '0.42 0 0.58 1'，即 a6 原参 0.42 0 0.58 1.0 的 ease-in-out——先慢后快
// 再慢的展开手感；token 里不带 '1.0' 的尾零，写进产物更干净）。
// keyTimes 三段 / smilDur=dur/0.0001 / spline 双 keySplines /
// fill=freeze / 无 repeatCount 这套共享咒语已上移 P.slowWidth（两个组件共用）。
//
// ★ 这两个默认值在**渲染期**从 token 读（不在模块加载期）★
// 文档级 theme 能改 motion 根；模块加载期就把 token 抄成常量的话，
// 主题对这两个组件无效（且这种「抄快照」的错误很难一眼看出来）。
const DEFAULT_DUR = function () { return T.motion.dur.open; };
const DEFAULT_EASING = function () { return T.motion.curve.inOut; };

// 灭区热区参数（a6 效果 ⑥ 原参）：x→10000 远超任何 viewBox 宽（677），
// 绝对出画；dur 0.01s + fill=freeze = 瞬时且永久；restart=whenNotActive
// 防连点（0.01s 窗口内重复点击可重启，跑完之后不再重启）。
const KILL_TO = 10000;

// 全图相对封面的拼缝（a6 原值 -1px，消 1px 级拼缝）——走 token
// T.article.seamPx（'-1px'）。gapTop 为 0 时用它；
// gapTop > 0 时拼缝改取 gapTop（调用方显式覆盖）。
const SEAM = T.article.seamPx;

// 宁多勿少的向上取整：取到 0.1 精度，且绝不低于精确值。
// 直接 Math.ceil(v*10)/10 会被浮点尾差坑（1900.8*10 = 19008.000000000004
// 时 ceil 到 19009 → 1900.9），所以与四舍五入值相差 <1e-9 时直接采用整数档，
// 只有真正高出下一档时才向上取。
function ceil01(v) {
  const scaled = v * 10;
  const rounded = Math.round(scaled);
  return (Math.abs(scaled - rounded) < 1e-9 ? rounded : Math.ceil(scaled)) / 10;
}

// props.dur 兼容数值（1.2）与已带 s 后缀的字符串（'1.2s'）——与 P.fmtSec 同源。
function toDurNum(v) {
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/s$/i, ''));
  return n;
}

function clipReveal(props) {
  props = props || {};

  const coverSrc = props.coverSrc;
  if (coverSrc === undefined || coverSrc === null || coverSrc === '') {
    throw new Error('clip-reveal: coverSrc 不能为空（折叠态露出的封面图地址）');
  }
  const fullSrc = props.fullSrc;
  if (fullSrc === undefined || fullSrc === null || fullSrc === '') {
    throw new Error('clip-reveal: fullSrc 不能为空（展开后露出的全图地址）');
  }
  const coverH = props.coverH;
  if (!(typeof coverH === 'number' && isFinite(coverH) && coverH > 0)) {
    throw new Error('clip-reveal: coverH 必须是有限正数（封面高，677 画布下的设计高度，得到 ' +
      JSON.stringify(coverH) + '）');
  }
  const fullH = props.fullH;
  if (!(typeof fullH === 'number' && isFinite(fullH) && fullH > 0)) {
    throw new Error('clip-reveal: fullH 必须是有限正数（全图高，含封面那一段，得到 ' +
      JSON.stringify(fullH) + '）');
  }
  // coverW / fullW：契约规定必须 = 677（给了就校验，不给不影响产物——
  // svgBgCard 与扩张器都按 WECHAT_BODY_WIDTH 出）。
  for (const key of ['coverW', 'fullW']) {
    const w = props[key];
    if (w !== undefined && w !== null && Number(w) !== W) {
      throw new Error('clip-reveal: ' + key + ' 必须等于 ' + W +
        '（画布宽 = 微信正文容器宽，得到 ' + JSON.stringify(w) + '）');
    }
  }

  const durNum = toDurNum(props.dur === undefined ? DEFAULT_DUR() : props.dur);
  if (!(isFinite(durNum) && durNum > 0)) {
    throw new Error('clip-reveal: dur 必须是有限正秒数（得到 ' + JSON.stringify(props.dur) + '）');
  }
  const easing = props.easing === undefined ? DEFAULT_EASING() : props.easing;
  if (easing !== false && (typeof easing !== 'string' || !easing.trim())) {
    throw new Error('clip-reveal: easing 必须是非空字符串或 false（关闭缓动），得到 ' +
      JSON.stringify(easing));
  }
  const gapTop = props.gapTop === undefined ? 0 : Number(props.gapTop);
  const gapBottom = props.gapBottom === undefined ? 0 : Number(props.gapBottom);
  for (const [key, v] of [['gapTop', gapTop], ['gapBottom', gapBottom]]) {
    if (!(isFinite(v) && v >= 0)) {
      throw new Error('clip-reveal: ' + key + ' 必须是非负有限数值（拼缝微调，得到 ' +
        JSON.stringify(props[key]) + '）');
    }
  }
  const hotzone = props.hotzone === undefined ? 'auto' : props.hotzone;
  if (hotzone !== 'auto' && hotzone !== null) {
    throw new Error('clip-reveal: hotzone 只支持 "auto"（生成灭区热区）或 null（调用方自己给），得到 ' +
      JSON.stringify(hotzone));
  }
  // trigger 三态（click/dblclick/touchstart）走 beginOf，非法值抛错。
  const begin = P.beginOf(props);
  // once 默认 true：restart="never"（a6 的做法，误触第二次无反应）。
  const once = props.once !== false;

  // ── 两条内部计算（组件自算，不推给调用方）──
  // expandPct：把裁剪窗口从 coverH 撑到 coverH + fullH，扣掉拼缝微调。
  // a6 实例：(125+2251-1-2)/125*100 = 1898.4（a6 手写 1899，留了点余量）。
  // 宁多勿少：ceil 到 0.1 精度，输出绝不小于精确值（红线②）。
  const expandPct = ceil01((coverH + fullH - gapTop - gapBottom) / coverH * 100).toFixed(1);
  // smilDur（dur / keyTimes[1] = dur / 0.0001，默认 1.2 → 12000s）与 keyTimes
  // 三段等编时手由 P.slowWidth 承担（与 dismiss-overlay 共用的共享咒语），
  // 这里只把有效时长 durNum 交给它。

  // ── 零高壳：封面 + 全图两张底图 ──
  // 两张都走 svgBgCard（根 <svg> 自身扛 background-image，a6 路线 A）：
  // url() 不带引号、自带 outline:none（红线④在两张底图上由 svgBgCard 保证）。
  // 全图带 margin-top 负拼缝（a6 固定 -1px；gapTop>0 时取 gapTop）。
  const seam = gapTop > 0 ? '-' + gapTop + 'px' : SEAM;
  const shell = '<section style="height:0">' +
    P.svgBgCard({ src: coverSrc, height: coverH, alt: '折叠封面' }) +
    P.svgBgCard({ src: fullSrc, height: fullH, seam: seam, alt: '展开全图' }) +
    '</section>';

  // ── 扩张器宿主：唯一在流内的兄弟，裁剪窗的高度由它决定 ──
  // pointer-events:none：扩张完成后 svg 盒有整个文章那么高，不能让它吞掉
  // 下方内容的点击（a6 原参）；点击目标只留灭区热区 rect（painted 重新接上）。
  // margin-bottom 负值（gapBottom，a6 用 2）把裁剪窗底边再收一格。
  let hostStyle = 'display:block;text-align:center;margin-left:auto;margin-right:auto;pointer-events:none';
  if (gapBottom > 0) hostStyle += ';margin-bottom:-' + gapBottom + 'px';

  // ── 扩张器：width 动画 + 灭区热区 ──
  // 不写 width/height 属性：根 svg 默认 CSS width = 100%（= 正文框宽），
  // 高度按 viewBox 比例（125/677）随之——动画从 100% 起跳才有意义，
  // 写了 width 属性反而与 CSS 动画路径打架。max-width:none !important
  // 抵消微信注入的宽度约束，否则扩张会被钳在框宽（a6 原参）。
  // transform:scale(1) 是 a6 效果 ⑪ 的建层 hack（视觉恒等，纯为副作用）。
  const expanderStyle = 'display:block;outline:none;max-width:none !important;' +
    'pointer-events:none;transform:scale(1)';
  let expanderInner = '';
  if (hotzone === 'auto') {
    // 灭区热区：透明 rect 覆盖整卡（viewBox 用户单位下 100% = 677×coverH），
    // opacity:0 不阻止点击（pointer-events:painted 不看 opacity——a6 §2.7），
    // 点击后 x→10000 永久移出画布。killAfter/killTo/killBegin 走 P.hotspot
    // （Task 3 扩权）：灭区动画的靶子是 rect 自己，必须是 rect 的子元素。
    expanderInner += '<g>' + P.hotspot({
      x: 0,
      y: 0,
      width: '100%',
      height: '100%',
      style: 'pointer-events:painted',
      killAfter: P.fmtSec(T.motion.pace.banish),
      killTo: KILL_TO,
      killBegin: begin,
    }) + '</g>';
  }
  // width 动画：100% → expandPct% → expandPct%（第三段是必需的占位）。
  // 绝不加 repeatCount（红线③）；fill=freeze + restart（once ? never :
  // whenNotActive）——整套编时手（keyTimes 三段、smilDur=dur/0.0001、spline
  // 双 keySplines、fill=freeze、无 repeatCount）走 P.slowWidth 共享咒语。
  expanderInner += P.smilAnimate(P.slowWidth({
    expandPct: expandPct,
    dur: durNum,
    easing: easing,
    begin: begin,
    restart: once ? 'never' : 'whenNotActive',
  }));
  const expander = P.svg({
    viewBox: '0 0 ' + W + ' ' + coverH,
    style: expanderStyle,
    children: expanderInner,
  });

  // ── 裁剪窗：overflow:hidden，高度跟随唯一在流内的兄弟（扩张器宿主）──
  return '<section style="display:block;margin-top:0px;text-align:center;overflow:hidden;' +
    'line-height:0;font-size:0">' +
    shell +
    '<section style="' + hostStyle + '">' + expander + '</section>' +
    '</section>' + P.mpStyleType();
}

module.exports = clipReveal;
