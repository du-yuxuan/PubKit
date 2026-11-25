// X 真机探针（tools/probe-x-publish.js）的回归测试。
//
// 为什么一个"探针工具"也要有单测：这个工具产出的正是 docs/X_DOM_ANALYSIS.md
// 与 docs/REAL_DOM_PROBE.md 引用的**证据**。而它在仓库里曾经零覆盖——
// tests/run-unit.js 的语法闸门只盖 plugin/ 六个文件，tools/ 不在其中。
// 一个产出证据的工具悄悄坏掉（语法错、判据取错、降级字段被当结论用），
// 下游文档全都跟着错，而且没人会发现。
//
// 本轮（2026-11-15 X 返工）之后，探针里最要紧的东西是**字数环判据**：
//   · "Post 按钮从禁用变可用" **不是** "DraftJS 内部状态跟上" 的有效信号
//     （框里非空它就解禁，只证明"非空"）——这个错误判据正是当年得出
//     "insertText 能落上且内部状态更新"这个错结论的原因；
//   · 唯一有效的判据是 X 自己的字数环：`[role="progressbar"]` 的
//     `aria-valuenow`，映射 `floor(len/280*100)`（7 个真键盘标定点确认，
//     见 docs/X_DOM_ANALYSIS.md §四.3）；
//   · 取环分两层：L1 `[data-testid="countdown-circle"] [role="progressbar"]`
//     （真机编目的稳定标记，20×20，**正文非空才出现**），L1 没命中才走 L2
//     「离 composer 最近」的距离兜底；返回值里 `strategy` 记是哪一层赢的；
//   · **L2 带尺寸否决**：页面顶部还有一条 600×3 的加载条，也是
//     `[role="progressbar"]`（`[data-testid="progressBar-bar"]` 所在的那个），
//     **空框时只有它**。不否决的话，距离法会「顺利」选中它，于是「编辑器未注册」
//     被报成一个看起来完全合法的环读数——这正是这个工具本该防的东西；
//   · `firstWorkingLevel` 用的是已作废的判据，**保留但降级为历史参考**，
//     不许有人再把它当结论用。
//
// 怎么测：jsdom 里造假发布页（一个 contenteditable composer + 若干个
// [role="progressbar"]），把探针**原样 eval** 进同一个 window，再调
// `window.__xProbe.writeTest()` 读它每一级记下的 `after.ring`。
// jsdom 没有布局（getBoundingClientRect 恒 0×0），而"取最近的环"全靠盒子
// 坐标——所以按 data-box="x,y,w,h" 属性伪造矩形。
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const H = require('./harness.js');

const SRC = fs.readFileSync(__dirname + '/../tools/probe-x-publish.js', 'utf8');

// composer 盒子固定 (100,300,400,100) → 中心 (300,350)。
// 只有这一个可编辑区，BODY_LAYERS 第 1 层（语义·composer 可编辑框）命中。
const COMPOSER =
  '<div contenteditable="true" role="textbox" aria-label="Post text"'
  + ' data-box="100,300,400,100"></div>';

// 探针自己会打一大片 JSON（S1–S9 + writeTest 明细）。测试只认 H.check 的
// PASS/FAIL 行，所以用一个只转发 jsdomError 的 VirtualConsole 把噪音挡掉。
function buildPage(bodyHtml) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => console.error('  [jsdom] ' + (e && e.message)));
  const w = new JSDOM('<!DOCTYPE html><html><body>' + bodyHtml + '</body></html>', {
    url: 'https://x.com/compose/post',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc
  }).window;
  // 伪造布局：data-box="x,y,w,h" → getBoundingClientRect()。
  // 必须在 eval 探针**之前**装——探针一加载就跑 snapshotDom()/verdict()。
  w.Element.prototype.getBoundingClientRect = function () {
    var b = this.getAttribute('data-box');
    if (!b) return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
    var p = b.split(',').map(Number);
    return { x: p[0], y: p[1], width: p[2], height: p[3], top: p[1], left: p[0], right: p[0] + p[2], bottom: p[1] + p[3] };
  };
  w.eval(SRC);
  return w;
}

// 跑一次 writeTest，返回 { window, result }。
// 注意：jsdom 里没有真编辑行为，② 会走 textContent 兜底落字
// （readback = 'pubkit-probe-B'，14 字）——这正好让环读数有非零 domLen 可比。
async function runWriteTest(bodyHtml) {
  const w = buildPage(bodyHtml);
  const result = await w.__xProbe.writeTest();
  return { w: w, result: result };
}

// ── 静态守卫：源码层面不许回退的几条 ──────────────────────────
// 这条是当年错结论的源头注释，删掉它正是返工做的事；谁改回来谁红。
H.checkNotContains(
  '旧判据注释已删掉（"Post 解禁是内部状态最直观的信号"）',
  SRC,
  '这是「DraftJS 内部状态跟上没有」最直观的外部信号');
H.checkContains(
  '源码里写明 Post 解禁不是有效信号',
  SRC,
  '这不是「DraftJS 内部状态跟上没有」的有效信号');
H.checkContains(
  '源码里有字数环判据函数 readCharRing',
  SRC,
  'function readCharRing(el)');
H.checkContains(
  'L1 限定在字数环的稳定标记 countdown-circle 里取（防退回裸 querySelectorAll）',
  SRC,
  '[data-testid="countdown-circle"] [role="progressbar"]');
H.checkContains(
  '返回值里记 strategy（哪一层选中了这个环）',
  SRC,
  'strategy: null');
H.checkContains(
  '尺寸否决的 reason 文案在源码里（防改措辞后没人对得上真机）',
  SRC,
  '只找到顶部加载条，字数环未渲染（正文为空？）');
H.checkContains(
  'L2 的距离比较仍在（兜底层不许被删）',
  SRC,
  'cand.dy === best.dy && cand.dx < best.dx');
H.checkContains(
  'writeTest 仍在（历史留档，不许被删）',
  SRC,
  'async function writeTest()');
H.checkContains(
  '降级字段 firstWorkingLevelIsStaleCriterion 在源码里有标记',
  SRC,
  'firstWorkingLevelIsStaleCriterion');
// 红线：文档（REAL_DOM_PROBE.md §五）宣称"两个探针里没有任何 click() 调用"。
// 这句话得有东西守着，否则探针哪天代点了 Post 没人知道。
H.checkNotContains('红线：探针里没有任何 click() 调用', SRC, '.click(');

(async function () {
  const all = [];

  // ── 场景 A：环取的是**最近**那个 ────────────────────────────
  // 页面上放两个环，**远的排在 DOM 前面**（这样"全局取第一个"的写法会取错）：
  //   远环：盒 (600,10,20,20) → 中心 (610,20)，dy = |20-350| = 330，valuenow=99
  //   近环：盒 (120,410,20,20) → 中心 (130,420)，dy = |420-350| = 70，valuenow=0
  // 必须取到近环（0）。取到 99 就是取错了判据。
  {
    const { w, result } = await runWriteTest(
      '<div data-box="0,0,1282,800">'
      + '<div role="progressbar" data-box="600,10,20,20" aria-valuenow="99" aria-valuemax="100" aria-label="far"></div>'
      + '</div>'
      + '<div role="dialog" data-box="100,300,400,140">' + COMPOSER
      + '<div role="progressbar" data-box="120,410,20,20" aria-valuenow="0" aria-valuemax="100" aria-label="near"></div>'
      + '</div>');
    const ring = result.levels[1].after.ring;

    H.check('A：探针装上了 window.__xProbe', typeof w.__xProbe, 'object');
    H.check('A：report.writeTests 是数组', Array.isArray(w.__xProbe.report.writeTests), true);
    H.check('A：② 取到了环', ring.found, true);
    // 关键断言：取近的还是取全局第一个。
    H.check('A：取到的是**最近**那个环（valuenow=0，不是 DOM 里第一个的 99）', ring.ariaValueNow, 0);
    H.check('A：两个环都列了出来（远的也在，供人工核对）', ring.visibleRings.length, 2);
    H.check('A：nearest 记下了 dy/dx 供核对', typeof ring.nearest.dy + '/' + typeof ring.nearest.dx, 'number/number');
    H.check('A：近环 dy=70、dx=170', ring.nearest.dy + '/' + ring.nearest.dx, '70/170');
    // 页面上没有 countdown-circle，L1 必然 miss → 走 L2 距离兜底。
    H.check('A：L1 没命中 → strategy=nearest（距离兜底）', ring.strategy, 'nearest');
    all.push(result);
  }

  // ── 场景 B：环与 DOM 一致 ───────────────────────────────────
  // 14 字 → floor(14/280*100) = 5；环正好读 5 → agree。
  {
    const { result } = await runWriteTest(
      '<div role="dialog" data-box="100,300,400,140">' + COMPOSER
      + '<div role="progressbar" data-box="120,410,20,20" aria-valuenow="5" aria-valuemax="100"></div>'
      + '</div>');
    const ring = result.levels[1].after.ring;
    H.check('B：14 字 → 期望环值 5', ring.expected, 5);
    H.check('B：环 5 → agree=true', ring.agree, true);
    H.checkContains('B：ringVerdict 判「一致」', result.ringVerdict[1].verdict, '一致');
    H.checkContains('B：summary 里带环读数', result.summary[1], '环 5（期望 5）');
    all.push(result);
  }

  // ── 场景 C：环与 DOM 不一致 ─────────────────────────────────
  // 同一个 14 字，环读 9 → 这正是真机上 insertText 的形态（DOM 有字、X 不认）。
  {
    const { result } = await runWriteTest(
      '<div role="dialog" data-box="100,300,400,140">' + COMPOSER
      + '<div role="progressbar" data-box="120,410,20,20" aria-valuenow="9" aria-valuemax="100"></div>'
      + '</div>');
    const ring = result.levels[1].after.ring;
    H.check('C：14 字 → 期望仍是 5', ring.expected, 5);
    H.check('C：环 9 → agree=false', ring.agree, false);
    H.check('C：环读数确实是 9', ring.ariaValueNow, 9);
    H.checkContains('C：reason 说「X 内部不认这段文字」', ring.reason, 'X 内部不认这段文字');
    H.checkContains('C：ringVerdict 判「X 不认」', result.ringVerdict[1].verdict, 'X 不认这段文字');
    H.checkContains('C：summary 标出「✗不一致」', result.summary[1], '✗不一致');
    all.push(result);
  }

  // ── 场景 D：压根没有环 ──────────────────────────────────────
  // 真机上 textContent 兜底会把编辑器打死，环不渲染。这不是失败，
  // 是一种结论；而且 expected 仍要由 DOM 字数算得出来。
  {
    const { result } = await runWriteTest(COMPOSER);
    const ring = result.levels[1].after.ring;
    H.check('D：没有环 → found=false', ring.found, false);
    H.check('D：没有环 → expected 仍算得出（14 字 → 5）', ring.expected, 5);
    H.check('D：没有环 → ariaValueNow=null', ring.ariaValueNow, null);
    H.checkContains('D：ringVerdict 说「编辑器未注册」', result.ringVerdict[1].verdict, '编辑器未注册');
    H.checkContains('D：summary 说「环：不存在」', result.summary[1], '环：不存在');
    all.push(result);
  }

  // ── 场景 E：比对逻辑扫描 ────────────────────────────────────
  // domLen 固定 14（expected=5）。扫一串环读数，只有 5 该 agree。
  // 这条守的是 `agree === (ariaValueNow === expected)` 本身，不是某个巧合值。
  for (const v of [0, 1, 4, 6, 10, 99]) {
    const { result } = await runWriteTest(
      '<div role="dialog" data-box="100,300,400,140">' + COMPOSER
      + '<div role="progressbar" data-box="120,410,20,20" aria-valuenow="' + v + '" aria-valuemax="100"></div>'
      + '</div>');
    H.check('E：14 字 / 环 ' + v + ' → agree=false', result.levels[1].after.ring.agree, false);
  }

  // ── 场景 F：字数环的稳定标记优先于距离 ──────────────────────
  // 复刻真机形状（docs/X_DOM_ANALYSIS.md §3.5.2 第 14 行）：
  //   · 字数环 = `[data-testid="countdown-circle"] [role="progressbar"]`，20×20，
  //     toolBar 右端、Post 之前，**正文非空才出现**；
  //   · 页面顶部还有一条 600×3 的**加载条**，也是 `[role="progressbar"]`
  //     （`[data-testid="progressBar-bar"]` 所在的那个），**空框时只有它**。
  // 这里故意把字数环放到 composer 下方远处（dy=460），让加载条在距离上更近
  // （dy=348）——裸距离法会选中加载条，然后被尺寸否决判成 found=false。
  // 只有 L1 的 testid 限定能把它救回来。
  {
    const { result } = await runWriteTest(
      '<div data-box="0,0,1282,900">'
      + '<div data-testid="progressBar-bar" data-box="0,0,600,3">'
      + '<div role="progressbar" data-box="0,0,600,3" aria-valuenow="99" aria-valuemax="100" aria-label="loading"></div>'
      + '</div>'
      + '<div role="dialog" data-box="100,300,400,140">' + COMPOSER + '</div>'
      + '<div data-testid="countdown-circle" data-box="120,800,20,20">'
      + '<div role="progressbar" data-box="120,800,20,20" aria-valuenow="5" aria-valuemax="100"></div>'
      + '</div>'
      + '</div>');
    const ring = result.levels[1].after.ring;
    H.check('F：命中 L1 → strategy=scoped', ring.strategy, 'scoped');
    H.check('F：取到的是字数环（5），不是加载条（99）', ring.ariaValueNow, 5);
    H.check('F：环与 DOM 一致（14 字 → 5）', ring.agree, true);
    // nearest 仍然照实记距离法会选中的是谁（这里是加载条）——供人工核对，
    // 也证明「L1 赢」不是因为它碰巧更近。
    H.check('F：nearest 记的是加载条（99），证明 L1 不是靠距离赢的', ring.nearest.ring.ariaValueNow, '99');
    H.check('F：nearest.dy=348（加载条）', ring.nearest.dy, 348);
    H.checkContains('F：ringVerdict 带上 strategy=scoped', result.ringVerdict[1].strategy, 'scoped');
    all.push(result);
  }

  // ── 场景 G：只有顶部加载条（复刻空框）──────────────────────
  // 字数环正文非空才出现；空框时页面上**只有**那条 600×3 的加载条。
  // 这种情况必须判 found=false——绝不能拿加载条的 aria-valuenow 当字数环读数，
  // 那是把「编辑器未注册」伪装成一次看起来完全合法的测量。
  {
    const { result } = await runWriteTest(
      '<div data-box="0,0,1282,900">'
      + '<div data-testid="progressBar-bar" data-box="0,0,600,3">'
      + '<div role="progressbar" data-box="0,0,600,3" aria-valuenow="99" aria-valuemax="100"></div>'
      + '</div>'
      + '<div role="dialog" data-box="100,300,400,140">' + COMPOSER + '</div>'
      + '</div>');
    const ring = result.levels[1].after.ring;
    H.check('G：只有加载条 → found=false', ring.found, false);
    H.checkContains('G：reason 说「只找到顶部加载条」',
      ring.reason, '只找到顶部加载条，字数环未渲染（正文为空？）');
    H.check('G：expected 仍然算得出（14 字 → 5）', ring.expected, 5);
    H.check('G：没有冒充实数环读数的 ariaValueNow', ring.ariaValueNow, null);
    H.check('G：strategy 为空（哪一层都没选中）', ring.strategy, null);
    H.checkContains('G：ringVerdict 单独区分「只找到顶部加载条」', result.ringVerdict[1].verdict, '只找到顶部加载条');
    H.checkContains('G：summary 也说「只找到顶部加载条」', result.summary[1], '只找到顶部加载条');
    all.push(result);
  }

  // ── 场景 H：L1 里混进一条 ≤4px 的，同样不认 ─────────────────
  // countdown-circle 底下出现一条 3px 高的东西（加载条混进来了/结构变了）。
  // L1 命中但尺寸不像字数环 → 不能因为它带对了 testid 就认。
  {
    const { result } = await runWriteTest(
      '<div role="dialog" data-box="100,300,400,140">' + COMPOSER
      + '<div data-testid="countdown-circle" data-box="120,410,600,3">'
      + '<div role="progressbar" data-box="120,410,600,3" aria-valuenow="99" aria-valuemax="100"></div>'
      + '</div>'
      + '</div>');
    const ring = result.levels[1].after.ring;
    H.check('H：L1 里是 3px 的条 → 不认', ring.found, false);
    H.checkContains('H：reason 说「只找到顶部加载条」', ring.reason, '只找到顶部加载条');
    H.check('H：expected 仍然算得出', ring.expected, 5);
    all.push(result);
  }

  // ── 跨场景不变量 ────────────────────────────────────────────
  for (let i = 0; i < all.length; i++) {
    const r = all[i];
    const tag = '场景' + String.fromCharCode(65 + i);
    // expected 必须由 domLen 按 floor(len/280*100) 推出（含 0 字的级）。
    for (let k = 0; k < r.levels.length; k++) {
      const ring = r.levels[k].after.ring;
      H.check(tag + '：第' + (k + 1) + '级 expected === floor(domLen/280*100)',
        ring.expected, Math.floor(ring.domLen / 280 * 100));
    }
    // 降级字段：防的正是"有人把 firstWorkingLevel 又当成结论用"。
    H.check(tag + '：firstWorkingLevelIsStaleCriterion === true', r.firstWorkingLevelIsStaleCriterion, true);
    H.checkContains(tag + '：firstWorkingLevelNote 写明判据已证伪', r.firstWorkingLevelNote, '已证伪');
    H.checkContains(tag + '：criterion 写明判据是字数环', r.criterion, '字数环');
    H.check(tag + '：ringVerdict 三级都有', r.ringVerdict.length, 3);
    for (let k = 0; k < r.ringVerdict.length; k++) {
      H.check(tag + '：ringVerdict[' + k + '] 带 verdict 字符串', typeof r.ringVerdict[k].verdict, 'string');
    }
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
