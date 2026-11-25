// 全屏浮层点击退场（dismiss-overlay）—— a6 效果 ⑤「点击关闭的全屏浮层」的复刻。
//
// 平台对照：立项调研资料：案例分析-a6-OPPOFindX10.md §2.6（效果 ⑤，
// svg#49：margin-top:-1425.5% 的 1080×2214 卡，点击后 zoom + 左移 + 淡出）
// 与 §5.3（props 契约草案 + growPct↔marginTop 耦合公式）。本组件照 §5.3 草案
// 落地，画布换成本项目的 677。
//
// ── a6 的 1080 派 → 本项目 677 派换算 ──
//
// a6 设计稿宽 1080，本项目画布宽 677（微信正文容器宽），换算比 = 677/1080
// ≈ 0.6270：
//
//   a6 原值（1080 派）          本项目值（677 派）      换算
//   viewH 2214                  1385                    2214×677/1080 = 1385.05 → round
//   slideX -2000（用户单位）    -1254                   -2000×677/1080 = -1253.7 → round
//   growPct 6.969               6.969（**不换算**）      无量纲倍数，与画布宽无关
//   growDur 3.0 / fadeDur 0.4 / slideDelay 0.4（秒）   同上，时间量不随画布缩放
//
// 只有**用户单位/像素量**（viewH、slideX）要换算；百分比与秒数原样搬。
//
// ── 机制：大负 margin-top 把卡片拉到文章顶上，点击后三段编排退场 ──
//
// 结构（照 §2.6 原文的精神，底图载体按本项目约束换过，见下方「底图载体」）：
//
//   <section style="display:block;margin-top:-{marginTopPct}%;pointer-events:none;…">
//     <svg viewBox="0 0 677 {viewH}"
//          style="display:block;outline:none;max-width:none !important;
//                background-color:{占位底色};pointer-events:none">
//       <g>                                             ← 外层 g：被 slide 动画 + 装着可见底图
//         <foreignObject 0,0,677,{viewH}>               ← 可见图层（P.bgImageLayer，fo 载体）
//           <section background-image:url(浮层底图)/>
//         </foreignObject>
//         <rect 0,0,100%,100% opacity:0 pointer-events:painted>   ← 灭区热区（点击目标）
//           <animate attributename="x" values="10000" …/>          ← 点击后热区出画
//         </rect>
//         <animateTransform transform type="translate" values="{slideX} 0"
//                           begin="click+slideDelay}s" …/>         ← ② 左移
//       </g>
//       <animate opacity values="1;0" begin="click" …/>            ← ① 渐隐（打在**根 svg** 上）
//       <animate attributename="width" values="100%;{growPctPct}%;{growPctPct}%"
//                keyTimes="0;0.0001;1" dur="{smilDur}s" …/>        ← ③ 放大
//     </svg>
//   </section>
//
// 为什么盖得住第一屏：外层 section 的 margin-top 是**大负百分比**（按包含块
// **宽度**解析）。卡片自然位置在文章很靠下的地方（它是最后一个块，见 demo），
// 负 margin 把它整体上拉 |marginTop%|×框宽 px——a6 实测容器宽 374px 时
// -1425.5% = -5329px，卡片从 y≈5484 拉到 y=155 = 文章最顶上，高 767px ≈ 一屏。
// 且它在文档序里**靠后**，绘制在上层，才能真正盖住前面的内容（放第一个块会
// 被后续块画在上面盖住——百分比 margin 只改布局不改绘制次序）。
//
// 点击后的四连击（a6 §2.6 全部 🔬 实测）：
//
//   ① 内容淡出   根 <svg> 的 opacity 1→0        begin="click" dur=fadeDur（**线性**）
//   ② 内容左移   外层 <g> 的 transform           begin="click+slideDelay"（fade 结束后）
//   ③ 整体放大   根 <svg> 的 width 100%→growPct% begin="click+slideDelay"（同上）
//   ④ 热区灭杀   热区 rect 的 x→10000           begin="click" 0.01s 永久出画
//
// 为什么要「放大到盖住全文」再淡出：放大让卡片从一屏变成一整篇，配合淡出就是
// 「开门」式退场；左移再加一个横向甩出去的力。三个变换叠加 = zoom + slide + fade。
//
// ── growPct↔marginTop 耦合（本组件的主要价值，组件从一个推另一个）──
//
// 展开后的高必须 ≈ |marginTop|，两个数必须一起算（§5.3 明言「别推给调用方」：
// 这是 a6 这套写法最容易抄错的地方）：
//
//   finalH(用户单位) = viewH × growPct
//   marginTop%       = -(finalH / viewW) × 100 = -(growPct × viewH / viewW) × 100
//
// a6 实例：-(6.969 × 2214/1080) × 100 = -1428.6%（a6 手写 -1425.5%，与它自己的
// growPct 差 0.26% 舍入，a6 §2.6 自述）。本项目 DO_SPEC（viewH=1385）：
// -(6.969 × 1385/677) × 100 = **-1425.7%**（toFixed(1)）。
// 直觉校验：扩张后卡片高 = 框宽 × growPct × (viewH/viewW)，负 margin 绝对值 =
// 框宽 × |marginTop%|/100，两者相等 → 卡片正好从「一屏」长到「盖住全文」。
//
// 另一条内部换算：smilDur = growDur / keyTimes[1] = growDur / 0.0001。
// 默认 3.0/0.0001 = 30000s——keyTimes 固定 '0;0.0001;1'，段 1 = [0, 0.0001]
// 承载真正的过渡（100%→growPct%），段 2 是常量保持，**有效时长 =
// growDur × 0.0001 = 3.0s**；把 dur 撑到 30000s 的功能收益是动画「永不结束」
// （≈8.3 小时），配 fill="freeze" + restart="never" → 一次性、永久、不可重触发
// （与 clip-reveal 同一招，见该组件头注释）。P2 起这套 width 编时手与
// clip-reveal 共用 P.slowWidth（单一真相源，见该函数注释）。
//
// ── 底图载体：foreignObject + 无子元素 section（P.bgImageLayer），fade 打在根 svg 上 ──
//
// 这是本项目相对 a6 原文唯一的结构改动，两处各有一条硬理由：
//
// ① **图不能放在根 <svg> 的 CSS background-image 上**（本项目 2026-11-14 之前的写法）。
//    CSS background 画在根 svg 自己的背景层，**不受子 <g> 的 opacity 影响**：被 fade 的
//    <g> 里当时只剩灭区热区 rect + 两条 animate = 「空 fading」，底图恒为 opacity 1，
//    最后还被 width 动画撑到整篇大（实测 675×1378 → 6917×14121，整页竖向取色全是底图
//    基色，文章被完全盖住）。审计记录见 内部设计记录（未随公开导出提供）
//    2026-11-14-injected-interaction-audit.md F1。
// ② **图也不能照抄 a6 的 <g> 内 <image href>**：插件 sanitizeSVG 把 SVG 元素上的
//    href / xlink:href 无条件剥掉（content.js:696 的 SVG_BANNED_ATTRS，:839-848 执行，
//    foreignObject 内除外 :873-881），<image> 一进编辑器就只剩空壳。
//
// 于是走仓库里**已验证可过 sanitize 的 fo 载体**：P.bgImageLayer（foreignObject + 一个
// **无子元素**的 section 扛 background-image），与 image-card 的 carrier:'fo'、
// wipe-reveal 的真机验证同款。它当 <g> 的**第一个**子节点（先绘制 = 在下层），
// 灭区热区 rect 排在它后面，点击面仍在最上层。
//
// **fade 为什么从 <g> 挪到根 <svg>**（与 a6 原文的这一处偏离，2026-11-14 定）：
//   根 <svg> 的 opacity 1→0 作用于**整棵子树**（fo 图层 + 热区 rect 全算），
//   是「退场后整块真正不可见」最强的一条保证；而 <g> 的 opacity 在微信里**管不到
//   foreignObject 里的 HTML**（references/styling-rules.md「需要一层盖住另一层时」
//   的实测结论：微信把 fo 里的 HTML 摘出 SVG 图层，动画只作用于 SVG 图形）。
//   根 svg 上的 SMIL 也已被 a6 §2.6 ③ 实测证明可行（width 动画一直打在根 svg 上），
//   本组件只是把 opacity 也放去同一层。
//   **slide 留在 <g> 上**：SMIL 的 animateTransform 打在**根 <svg>** 上是无效的
//   （SVG 1.1 里最外层 <svg> 没有 transform 呈现属性，Chrome 实测 transform 恒为
//   none）——所以「内容左移」必须挂在装着可见图层的 <g> 上，这正是 <g> 里要先放
//   fo 图层的第二个理由。两条动画的分工因此是：fade 管「整块消失」、slide 管「内容甩出去」。
//
// ── 根 svg 为什么仍然不走 svgBgCard ──
//
// svgBgCard 硬写 `width="677"` 属性，而本组件的根 svg 是 width 动画的靶子：
// 它必须 **fluid**（无 width 属性 → CSS width 默认 100% = 正文框宽，动画从
// 100% 起跳才有意义）。写死 677 会有两个后果：① 初始盒与正文框宽不一致
// （微信 ~432px 框下 677 属性的盒不被钳，浮层盖不正第一屏）；② 与 CSS 动画
// 路径打架（点击瞬间先跳回 100% 再涨）。现在底图改走 fo 载体，根 svg 只剩
// 「画布 + 裁切容器 + 退场编排」三件事，style 清单以 svgBgCard 为基准
// （display:block / outline:none / background-color）+ 两项本组件特有
// （max-width:none !important 抵消微信注入的宽度约束——a6 原参；pointer-events:none
// 让扩张后的 svg 盒不吞点击）。clip-reveal 的扩张器是同一条理由的同类偏离。
//
// ── 四条实现红线（同 clip-reveal，每条都有本机实测或本项目历史背书）──
//
// ① values/keyTimes/keySplines **段数必须齐**（3/3/2）：3 个 values 需要 2 条
//    keySplines（段数 - 1），少一条浏览器**整条丢弃**动画——不报错、不降级，
//    就是不动（primitives.js smilAnimate 的 spline 守卫同一条）。
// ② **绝不给 width 动画加 repeatCount="indefinite"**：width/height 动画 +
//    repeatCount=indefinite 在 2022.3 后循环失效（content.js:724-730 的
//    warnSVGPitfalls 会告警），a6 的这条 width 动画也没写（有限次 + freeze）。
// ③ 根 svg 的 style 里**手写 outline:none**：sanitizeSVG 的 outline 补齐
//    只作用于后代（querySelectorAll('*') 不含根自身，content.js:873-894），
//    根 svg 收不到——Android 点击后的焦点框要在 style 里自己写。
// ④ **url() 不带引号**（sanitizeSVG 会把带引号的 url 改写掉）与 fade 必须
//    **显式 calcMode="linear"**：P.smilAnimate 的 calcMode 默认 discrete，
//    会把 opacity 1→0 变成末段瞬移；a6 §2.6 实测 +200ms 时 opacity=0.500
//    （线性），不写 linear 就丢了这条实测语义。
//
// ── 灭区热区与 inert 语义 ──
//
// SVG 的 pointer-events:painted **不看 opacity**，淡出后的热区照样接点击
// （a6 §2.7：唯一点已经消失的东西会把冻结的动画重新触发）。所以：
//   · 热区 rect opacity:0 + pointer-events:painted 当点击目标，点击后
//     x→10000 永久移出画布（0.01s + freeze + whenNotActive 防连点）；
//   · 外层 section 与根 svg 都写 pointer-events:none——扩张完成后 svg 盒有
//     整篇文章那么高，不能让它吞掉文章的点击（a6 原参）；热区灭区后整块
//     inert，文章才真正可读。
//
// ── 可选序列帧未实现（a6 §5.3 草案的 frames/frameStep/fps）──
//
// a6 原文的浮层卡里还有一组 61 帧序列帧（<g transform="translate(0 369)"> 里
// 61 个 image、12fps 步进）。brief props 未纳入这三项——走带复刻走 Task 6 的
// auto-carousel 扩权（switchAnim 已在其位），本组件只做**单图浮层**。若后续
// 要序列帧浮层，接口位置在根 svg 的 <g> 内、与底图 fo 图层并列（与 a6 原文
// 同构：外层 <g> 管 slide，帧组是它的子 <g>），不需要改 props 形状。
//
// ── 真机验证缺口（未经编辑器注入链路 / 微信真机验证，进缺口清单）──
//
// 1. **大负 margin-top（-1425.7% 量级）**：本项目已知微信抹平负 margin-left，
//    负 margin-top 只在**小值**上验证过（-1px 量级，clip-reveal 的拼缝）。
//    大负值是否被微信特例拦截**未测**——这是本组件成立的前提，风险最高。
//    验证法：注入最小实例，真机看浮层是否落在文章顶上。
// 2. **width 百分比 + fill=freeze + restart=never 在微信里的冻结语义**：现有
//    证据只有本机 Chromium（a6 §2.6 逐帧：373.938→2606px、+3.4s 冻结）。
//    微信若忽略 width 的 CSS 动画路径，放大不动（浮层会原地淡出，不退场）。
// 3. **keyTimes 小数 + 超大 dur 在微信解析器下的行为**：a6 原文写小写
//    `keytimes`，靠 HTML 解析器的 SVG 属性大小写纠正表才变成 keyTimes；本组件
//    直接产 camelCase（smilAnimate 的 buildAttrs），不依赖纠正表——但解析
//    行为本身仍未真机确认。
// 4. **touchstart 触发**：beginOf 放行、本机 Chromium 认，微信是否认未测
//    （a6 案例分析 §六#5 同款缺口；机制见 §2.8）。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 画布宽：与 svgBgCard / 顶层 svg 同一基准（微信正文容器宽）。
const W = P.WECHAT_BODY_WIDTH;

// keyTimes 固定三段、smilDur=growDur/0.0001、spline 双 keySplines（缓动默认
// a6 原参 0.42 0 0.58 1.0 = ease-in-out）、fill=freeze、无 repeatCount——
// 这套 width 扩张咒语与 clip-reveal 共用，已上移 P.slowWidth（单一真相源）。

// 左移动画的 dur：a6 原参 1000s。单值 values + fill=freeze 下它只是「点击后
// 跳到终位并永久保持」，dur 长短不影响语义（与 12000s/30000s 同一手法家族）。
const SLIDE_DUR = 1000;

// 灭区热区参数（a6 效果 ⑥ 原参）：x→10000 远超任何 viewBox 宽（677），
// 绝对出画；dur 0.01s + fill=freeze = 瞬时且永久；restart=whenNotActive
// 防连点（0.01s 窗口内重复点击可重启，跑完之后不再重启）。
const KILL_TO = 10000;

// 占位底色（图片没加载时不能是透明的），与 svgBgCard 同默认值。
// ★ 渲染期从 token 读 ★：文档级 theme 能改 color 根，模块加载期抄成常量的话
// 主题对这个组件无效（这类「快照式默认值」的错误最难一眼看出来）。
function defaultBg() { return T.color.placeholder; }

function dismissOverlay(props) {
  props = props || {};

  const src = props.src;
  if (src === undefined || src === null || src === '') {
    throw new Error('dismiss-overlay: src 不能为空（浮层底图的图片地址）');
  }
  const viewH = props.viewH;
  if (!(typeof viewH === 'number' && isFinite(viewH) && viewH > 0)) {
    throw new Error('dismiss-overlay: viewH 必须是有限正数（浮层卡高，677 画布下的设计高度，得到 ' +
      JSON.stringify(viewH) + '）');
  }
  // viewW：契约规定必须 = 677（给了就校验，不给不影响产物——根 svg 的 viewBox
  // 宽与动画基准都按 WECHAT_BODY_WIDTH 出）。
  const viewW = props.viewW === undefined || props.viewW === null ? W : Number(props.viewW);
  if (viewW !== W) {
    throw new Error('dismiss-overlay: viewW 必须等于 ' + W +
      '（画布宽 = 微信正文容器宽，得到 ' + JSON.stringify(props.viewW) + '）');
  }
  const growPct = props.growPct;
  if (!(typeof growPct === 'number' && isFinite(growPct) && growPct > 0)) {
    throw new Error('dismiss-overlay: growPct 必须是有限正数（放大量，倍数口径：6.969 = 696.9%，得到 ' +
      JSON.stringify(growPct) + '）');
  }
  // growDur / fadeDur 的**默认值**走 design token（motion.dur.grow=3 /
  // motion.dur.switch=0.4）；显式传了就按传的算（显式值原样透传）。
  // 给了但不是正有限数 → 照旧抛错。
  const growDur = props.growDur === undefined ? T.motion.dur.grow : props.growDur;
  if (!(typeof growDur === 'number' && isFinite(growDur) && growDur > 0)) {
    throw new Error('dismiss-overlay: growDur 必须是有限正秒数（放大的有效时长，得到 ' +
      JSON.stringify(props.growDur) + '）');
  }
  const fadeDur = props.fadeDur === undefined ? T.motion.dur.switch : props.fadeDur;
  if (!(typeof fadeDur === 'number' && isFinite(fadeDur) && fadeDur > 0)) {
    throw new Error('dismiss-overlay: fadeDur 必须是有限正秒数（渐隐时长，得到 ' +
      JSON.stringify(props.fadeDur) + '）');
  }
  const slideX = props.slideX;
  if (!(typeof slideX === 'number' && isFinite(slideX))) {
    throw new Error('dismiss-overlay: slideX 必须是有限数值（外层 <g> 的左移量，用户单位，得到 ' +
      JSON.stringify(slideX) + '）');
  }
  // slideDelay 默认与 fadeDur 同值（0.4 = motion.dur.switch）：a6 原参就是
  // 「fade 结束后再滑」，两者同值即「淡出完就滑走」。
  const slideDelay = props.slideDelay === undefined ? T.motion.dur.switch : props.slideDelay;
  if (!(typeof slideDelay === 'number' && isFinite(slideDelay) && slideDelay >= 0)) {
    throw new Error('dismiss-overlay: slideDelay 必须是非负有限秒数（fade 结束后再滑的偏置，得到 ' +
      JSON.stringify(props.slideDelay) + '）');
  }
  // trigger 三态（click/dblclick/touchstart）走 beginOf，非法值抛错。
  const begin = P.beginOf(props);

  // ── 两条内部计算（组件自算，不推给调用方——a6 §5.3 明言）──
  // growPctPct：倍数口径 → 百分比口径（6.969 → 696.9），width 动画的终点。
  const growPctPct = (growPct * 100).toFixed(1);
  // marginTopPct：-(growPct × viewH / viewW) × 100。扩张后的卡高
  // （viewH × growPct 用户单位）换算成包含块宽的百分比——两个数必须相等，
  // 卡片才能从「一屏」长到「盖住全文」。toFixed(1) 收敛浮点尾差。
  const marginTopPct = (-(growPct * viewH / viewW) * 100).toFixed(1);
  // smilDur（growDur / keyTimes[1] = growDur / 0.0001，默认 3.0 → 30000s）与
  // keyTimes 三段等编时手由 P.slowWidth 承担（与 clip-reveal 共用的共享咒语），
  // 这里只把有效时长 growDur 交给它。
  // slide 与 width 的 begin 都偏置到 fade 之后（a6 原参 click+0.4s）。
  const slideBegin = begin + '+' + slideDelay + 's';

  // ── 根 svg：画布 + 裁切容器 + 退场编排（底图在 <g> 的 fo 图层里）──
  // style 清单以 svgBgCard 为基准（display:block / outline:none / background-color），
  // 再加两项本组件特有：max-width:none !important（抵消微信注入的宽度约束，
  // 否则放大被钳在框宽——a6 原参）与 pointer-events:none（扩张后 svg 盒有
  // 整篇文章高，不能吞点击；点击面只留热区 rect 的 painted）。
  // **不再在这里放 background-image**（F1 根因：根 svg 的 CSS 背景层不受子 <g>
  // 的 opacity 影响，淡出渐的是一个空组），只留 background-color 兜底——
  // 图走 <g> 里的 P.bgImageLayer（fo 载体，见头注释「底图载体」）。
  // **不写 width/height 属性**（fluid by design：width 是 ③ 的动画靶子）。
  // 本 style 串里已无 src，不存在 escAttr 二次转义把 url 转断的问题
  // （src 的转义由 bgImageLayer 一侧负责）。
  const rootStyle = [
    'display:block',
    'outline:none',
    'max-width:none !important',
    'background-color:' + defaultBg(),
    'pointer-events:none',
  ].join(';');

  // 外层 <g>：装着**可见底图** + 灭区热区，并被 ② 左移动画。
  // 灭区热区走 P.hotspot 的 killAfter/killTo/killBegin（Task 3 扩权件）：
  // 灭区动画的靶子是热区 rect 自己，必须在 rect 内部（SMIL 动画作用于父元素）。
  // onTap 不传——本组件的点击面不切态，只自杀 + 触发同 <svg> 上的两条动画。
  // ★ fo 图层必须排在热区**之前**（先绘制 = 在下层）：点击面仍由最上层那个
  //   opacity:0 + pointer-events:painted 的 rect 提供。
  let gInner = P.bgImageLayer({
    src: src,
    width: W,
    height: viewH,
    bg: defaultBg(),
  });
  gInner += P.hotspot({
    x: 0,
    y: 0,
    width: '100%',
    height: '100%',
    style: 'pointer-events:painted',
    killAfter: P.fmtSec(T.motion.pace.banish),
    killTo: KILL_TO,
    killBegin: begin,
  });
  // ② 左移：单值 values + fill=freeze（a6 原参 dur=1000s）。用 values 不用
  // to——SKILL.md 硬约束 7：微信 SVG 引擎对 to= 支持不完整。
  // 挂在 <g> 上而不是根 <svg>：最外层 <svg> 没有 transform 呈现属性，
  // SMIL animateTransform 打上去恒不生效（Chrome 实测），而它必须搬得动
  // <g> 里那个装着底图的 fo 图层。
  gInner += P.smilAnimateTransform({
    type: 'translate',
    values: slideX + ' 0',
    dur: SLIDE_DUR,
    begin: slideBegin,
    fill: 'freeze',
    restart: 'whenNotActive',
  });
  const g = '<g>' + gInner + '</g>';

  // ① 渐隐：1;0 + **显式 linear**（a6 实测线性；smilAnimate 默认 discrete
  // 会把渐隐变成末段瞬移——红线④）。
  // **靶子是根 <svg>**（与 ③ width 动画并列的直接子级）：根 svg 的 opacity
  // 作用于整棵子树，退场后连 fo 图层带热区一起真正不可见；挂在 <g> 上的话
  // 微信里管不到 foreignObject 里的 HTML（styling-rules 实测）， Chrome 里
  // 也会出现「fade 一个没有可见内容的组」这类空转。编时手与 a6 原参一致：
  // begin="click"、dur=fadeDur、linear、fill=freeze。
  const fadeAnim = P.smilAnimate({
    attributeName: 'opacity',
    values: '1;0',
    dur: fadeDur,
    begin: begin,
    fill: 'freeze',
    restart: 'whenNotActive',
    calcMode: 'linear',
  });

  // ③ 放大：width 100% → growPct% → growPct%（第三段是必需的占位）。
  // 绝不加 repeatCount（红线②）；fill=freeze + restart=never（一次性永久）——
  // 整套编时手（keyTimes 三段、smilDur=growDur/0.0001、spline 双 keySplines、
  // fill=freeze、无 repeatCount）走 P.slowWidth 共享咒语。
  const widthAnim = P.smilAnimate(P.slowWidth({
    growPct: growPctPct,
    dur: growDur,
    begin: slideBegin,
  }));

  const svg = P.svg({
    viewBox: '0 0 ' + W + ' ' + viewH,
    preserveAspectRatio: 'xMidYMin slice',
    style: rootStyle,
    children: g + fadeAnim + widthAnim,
  });

  // 外层 section：大负 margin-top 把卡片拉到文章顶上（按包含块宽解析），
  // pointer-events:none 让扩张后的整块不吞点击；line-height/font-size 归零
  // 防行内空白（svg 是 display:block，双保险）。
  return '<section style="display:block;margin-top:' + marginTopPct + '%;pointer-events:none;' +
    'text-align:center;line-height:0;font-size:0">' +
    svg +
    '</section>' + P.mpStyleType();
}

module.exports = dismissOverlay;
