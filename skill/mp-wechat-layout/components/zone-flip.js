// 图上热区切态（zone-flip）—— a1 效果 1「图上热区切态」的效果等价复刻。
//
// 平台对照：a1 案例分析 §效果 1（双态热区翻页，麦克风「四发一收」指示灯区）与
// §效果 2（三态热区翻页，「两级 AI 降噪 / 三种音色预设」参数对比区）。
// 效果语义：底图上画几个区域，点哪个区域切到对应状态图，N 态互斥。
//
// ── 效果等价声明（三句，controller 裁定：等价复刻，不逐字节抄机制）──
//
//   ① **原文机制是什么**：a1 用「translate 停车编时 + height:0 壳 +
//      touchstart/click+0.31s 级联」实现 N 态互斥——每个状态层是一个
//      `height:0px;overflow:visible` 的 section，里面一张 svg 同时装热区与
//      CSS height/opacity 动画；热区 1/2 在层内一套「在位 / translate(1080 0)
//      画布外待命」、跨层再对调一次，保证任意时刻只有当前态的热区可点；
//      `values="1080 0;1080 0;0 0;0 0" dur="1000s" keytimes="0;0.0003;0.00031;1"`
//      把 0.01s 滑入藏进 1000s 的 dur 里，再配 `begin="click+0.31s"` 的级联。
//      **那是编辑器排版工具的机械**（a1 案例分析效果 1 有全记录；该文也记了
//      「本地复现 touchstart 不触发、真机/发布态未测」）。
//   ② **本项目为什么取等价物**：上述机制绕开微信 SMIL 限制的手法（dur=1000s
//      停车、CSS height 抖动、事件+时间偏置级联）是排版工具为一次性发布稿
//      服务的，本项目复刻要的是**效果**——「任意时刻只有目标态可见、热区互不
//      重叠、点哪切哪」。所以机制取项目惯用的：opacity discrete 跳转 +
//      透明热区 rect begin=click（与 tap-switch / layer-reveal / popup-card
//      同一套 SMIL 归属规则）。
//   ③ **差异在哪**：结构上是「嵌套状态层 + 按 target 定深的热区」而不是
//      「translate 停车 + height:0 壳 + 级联」；运行时上**前进切换全程正确**
//      （点热区 k → 它的目标态，实测 0→1→2 与 0→2 直跳都对），
//      **回退到更浅态做不到**——这是 SMIL 平台限制，不是没做，也**不是
//      「初始态没有热区指向它」**（实测：加一个 target=0 的热区，从态 2 点它
//      依然回不到态 0）。机制上热区按 target 定深后只能**打开**它祖先链上的
//      状态层前缀（E0..Ek），关掉更深层需要那个点击落在更深层的子树里，而纯
//      SMIL（无 id，`begin="x.click"` 被插件剥）表达不出「点浅热区 → 关深层」；
//      展示过更深态后它的层就冻在 opacity=1。于是准确规则是：
//      **从态 j 起，只有 target > j 的热区还有效果；target ≤ j 的都是 no-op**
//      （点当前态的热区本来就不该有效果）。原文的双态「来回点反复切」因此只在
//      前进序列上等价。与 popup-card「收回后无法再次弹出」是同一条平台限制。
//      原文机制见 `立项调研资料：案例分析-a1-大疆MicMini2S.md` 效果 1 / 效果 2。
//
// ── 结构：一个 svg，嵌套状态层 + 按 target 定深的热区 ──
//
//   <svg viewBox="0 0 677 H" width="677" preserveAspectRatio="xMidYMin slice">
//     <g>                                  ← 容器：可选轻摇（float）挂这里
//       <animatetransform …/>              ← floatLoop（begin 默认 0s，点击不重启）
//       <g>                                ← 状态层 0（最外 = 绘制在最底，初始可见）
//         <animate opacity values="1" begin="0s" …/>            ← 基值
//         <animate opacity values="1" begin="{trigger}" …/>     ← 触发（no-op）
//         <foreignObject>…section 背景图…</foreignObject>        ← 状态图
//         <g>                            ← 状态层 1
//           <animate opacity values="0" begin="0s" …/>
//           <animate opacity values="0;1" begin="{trigger}" dur="{fade}" …/>
//           <foreignObject>…</foreignObject>
//           <rect 热区(target=1)/>        ← 热区放在 target 对应那一层里
//           <g>                          ← 状态层 2（最内 = 绘制在最上）
//             …
//             <rect 热区(target=2)/>
//           </g>
//         </g>
//       </g>
//     </g>
//   </svg>
//   <mp-style-type data-value="10000"></mp-style-type>
//
// ── 为什么是这个结构（2026-11-01 真实 Chrome 实测定的）──
//
//   ① SMIL 的动画只被「**它父元素的子树内**的点击」触发（事件沿祖先链冒泡，
//      popup-card 注释同款结论）。要让「点热区 k → 状态层们切 opacity」，状态层
//      必须在热区的祖先链上 → 状态层**嵌套**、热区按 target 放在对应层里。
//   ② 热区按 target 定深后，点热区 k 会点亮它祖先链上的所有状态层（E0..Ek），
//      视觉态 = **最深的点亮层**（内层绘制在外层之上）。于是：
//      初始只有 E0 亮 → 看到态 0；点 target=1 的热区 → E0/E1 亮 → 看到态 1；
//      点 target=2 的热区 → E0/E1/E2 亮 → 看到态 2。**前进切换全程正确**
//      （Chrome 实测 0→1→2 三次点击逐一核对过，0→2 直跳也对）。
//   ③ 反向（回退到更浅态）需要关掉更深层，而浅热区不在深层的子树里、点不到
//      它的动画——纯 SMIL 表达不出。**实测澄清一个容易猜错的归因**：这不是
//      「初始态没有热区指向它」——加一个 target=0 的热区，从态 2 点它依然
//      回不到态 0（热区只能打开前缀，关不掉已冻在 1 的更深层）。准确规则：
//      **从态 j 起只有 target > j 的热区有效**，target ≤ j 的都是 no-op。
//      详见效果等价声明 ③。
//   ④ 同一层上**只放一条**触发动画：同一元素多条同 begin 的动画会互相打断
//      （SMIL 优先级 = begin 时间，同时间按文档序后者赢），tap-switch 那种
//      「每热区一条 sibling animateTransform」的写法在 Chrome 里实测点任何
//      热区都跳最后一帧。每层一条触发动画没有这个问题，也与 X5 的优先级
//      实现差异无关（不依赖多条动画的胜负）。
//   ⑤ 状态图走 `bgImageLayer`（foreignObject + 无子元素 section 扛
//      background-image），**不用嵌套的 svgBgCard**：根 `<svg>` 才有盒扛背景图，
//      嵌套 svg（作为图形元素）实测**不绘制** background-image（432px Chrome
//      实测，与渲染边界表同一条结论）；顺带让整块只出 1 个 svg 元素
//      （demo/verify17 的 SVG 计数 +1 即此）。
//   ⑥ 基值必须写（`begin="0s"` 的一次性 animate）：触发动画在点击前不产生值，
//      不写基值的话非首态一进正文就是可见的（popup-card 同款教训）。
//   ⑦ 轻摇（float）挂**容器 <g>**：a1 原文的 float 在共享背景层上（N 态共用
//      一份，不随切换重放），本组件没有独立背景层（每态一张整图），容器是最
//      接近的等价物——整块一起摇，热区与图对齐。它的 begin 默认 0s +
//      indefinite，点击不会重启它（事件只重启事件启动的动画）。
//
// 抛错：states < 2 / zones 空 / height 空或非有限数值 / state 缺 src / 热区几何非有限数值 /
// target 越界 / 热区几何重叠（水平 + 垂直两轴，判据同 tests 的 zonesDisjoint）。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// once=true 时热区灭区的目标 x。必须 > viewW（677）才有余量绝对出画；
// 取 10000 与 a6 原参同款（banishX 的默认值，这里显式写出来表明「调用方
// 负责 > viewW」这条纪律）。
const KILL_TO = 10000;

// once=true 的点后灭区时长：瞬时（banishX 默认 dur）。
const KILL_AFTER = '0.01s';

// 态切换的 opacity 过渡时长默认值（brief props 契约）。
// ★ 渲染期从 token 读 ★：文档级 theme 能改 motion 根，模块加载期抄成常量的话
// 主题对这个组件无效（这类「快照式默认值」的错误最难一眼看出来）。
function defaultFade() { return T.motion.pace.zoneFade; }

function zoneFlip(props) {
  props = props || {};

  const states = props.states;
  if (!Array.isArray(states) || states.length < 2) {
    throw new Error('zone-flip: states 至少需要 2 个状态图（当前 ' +
      (Array.isArray(states) ? states.length : typeof states) +
      ' 个）——N 态互斥至少要两个态');
  }
  const zones = props.zones;
  if (!Array.isArray(zones) || zones.length === 0) {
    throw new Error('zone-flip: zones 不能为空（至少一个图上热区，N 态互斥靠它驱动）');
  }
  const height = props.height;
  if (height === undefined || height === null || height === '') {
    throw new Error('zone-flip: height 不能为空（画布高 = viewBox 高，调用方按设计稿比例算好）');
  }
  // 数值校验（与 clip-reveal 的 coverH/fullH、dismiss-overlay 的 viewH 一致）：
  // 字符串/NaN 会静默产出 viewBox="0 0 677 NaN" 这类坏产物，宁肯友好抛错。
  if (!(typeof height === 'number' && isFinite(height))) {
    throw new Error('zone-flip: height 必须是有限数值（画布高 = viewBox 高，得到 ' +
      JSON.stringify(height) + '）');
  }
  const fade = P.fmtSec(props.fade === undefined ? defaultFade() : props.fade);
  const begin = P.beginOf(props);
  const once = props.once === true;
  const n = states.length;

  for (let i = 0; i < n; i++) {
    const src = states[i] && states[i].src;
    if (src === undefined || src === null || src === '') {
      throw new Error('zone-flip: states[' + i + '] 缺 src（状态图的图片地址）');
    }
  }

  // 热区按 target 归组：同一目标态的热区与那一层放在一起（定深，见头注释 ①②）。
  const zonesByTarget = [];
  for (let i = 0; i < n; i++) zonesByTarget.push([]);
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i] || {};
    for (let k = 0; k < 4; k++) {
      const key = ['x', 'y', 'width', 'height'][k];
      if (!(typeof z[key] === 'number' && isFinite(z[key]))) {
        throw new Error('zone-flip: 第 ' + (i + 1) + ' 个热区的 ' + key +
          ' 必须是有限数值（得到 ' + JSON.stringify(z[key]) + '）');
      }
    }
    const t = z.target;
    if (!(typeof t === 'number' && t >= 0 && t < n)) {
      throw new Error('zone-flip: 第 ' + (i + 1) + ' 个热区的 target 必须在 [0, ' +
        n + ') 内（得到 ' + JSON.stringify(t) + '）');
    }
    zonesByTarget[t].push(z);
  }

  // 热区几何不重叠：水平 + 垂直两轴同时压上才算重叠（判据与
  // tests/t_skill_components.js 的 zonesDisjoint 同构）。重叠的热区会互相
  // 吞掉点击——调研 §八#5 明令禁止。
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      const a = zones[i];
      const b = zones[j];
      const xOverlap = a.x < b.x + b.width && b.x < a.x + a.width;
      const yOverlap = a.y < b.y + b.height && b.y < a.y + a.height;
      if (xOverlap && yOverlap) {
        throw new Error('zone-flip: 第 ' + (i + 1) + ' 与第 ' + (j + 1) +
          ' 个热区几何重叠——重叠的热区会互相吞掉点击');
      }
    }
  }

  // 从最内层往外拼：第 n-1 态在最里（绘制在最上），第 0 态在最外（绘制在最底）。
  // 视觉态 = 最深的点亮层，所以初始（只有 E0 亮）看到态 0。
  let inner = '';
  for (let i = n - 1; i >= 0; i--) {
    // 热区：透明 rect（P.hotspot）。once=true 时点过的热区灭区
    // （banishX 的 x→10000，dur 0.01s + freeze，与切态同一事件触发）。
    const zoneHtml = zonesByTarget[i].map(function (z) {
      return P.hotspot({
        x: z.x,
        y: z.y,
        width: z.width,
        height: z.height,
        fill: 'transparent',
        killAfter: once ? KILL_AFTER : null,
        killTo: KILL_TO,
        killBegin: begin,
      });
    }).join('');

    inner = '<g>' +
      // 基值：第 0 态初始 1、其余 0。begin="0s" + fill="freeze" 一次性钉住
      // （触发动画在点击前不产生值，不钉的话非首态一进正文就可见）。
      P.smilAnimate({
        attributeName: 'opacity',
        values: i === 0 ? '1' : '0',
        begin: '0s',
        dur: '0.001s',
        fill: 'freeze',
      }) +
      // 触发：本层亮。第 0 态基值已是 1，给单值 no-op；其余态 0→1 过渡 fade 秒。
      // restart="never"：亮过就冻住，重复点不重放（popup-card 同一条纪律）。
      P.smilAnimate({
        attributeName: 'opacity',
        values: i === 0 ? '1' : '0;1',
        keyTimes: i === 0 ? undefined : '0;1',
        calcMode: i === 0 ? undefined : 'linear',
        dur: fade,
        begin: begin,
        fill: 'freeze',
        restart: 'never',
      }) +
      // 状态图：foreignObject + 无子元素 section 扛 background-image
      // （嵌套 svg 不绘制背景图，见头注释 ⑤；这段 markup 的唯一真相源是
      // bgImageLayer）。
      P.bgImageLayer({
        src: states[i].src,
        width: P.WECHAT_BODY_WIDTH,
        height: height,
      }) +
      // 热区放在嵌套层**之后**：绘制在最上，任何状态下都可命中
      // （透明度 0 不阻止点击，pointer-events 仍是 painted）。
      inner +
      zoneHtml +
      '</g>';
  }

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    // width 用 677（微信正文容器宽，画布 1:1）；不写 height 属性
    // （微信钳宽时不缩 height，写了背景图会被 cover 裁放大）。
    width: P.WECHAT_BODY_WIDTH,
    preserveAspectRatio: 'xMidYMin slice',
    // 容器 <g>：可选轻摇挂这里（a1 原文背景层的 float，N 态共用一份）。
    children: '<g>' +
      (props.float ? P.smilAnimateTransform(P.floatLoop(props.float)) : '') +
      inner +
      '</g>',
  });

  return svg + P.mpStyleType();
}

module.exports = zoneFlip;
