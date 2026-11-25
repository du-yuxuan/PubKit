// Phase 2a 的**控件接入闸门**：全表 impl:true 的控件数必须是 0。
//
// 为什么单独一个文件，而不是并进 t_platform_adapters.js 或 t_pubkit_skill.js：
//   设计 docs/CONTROLS_ENVELOPE.md §3.5 与 §七 明确要求「把『全表 impl === false』
//   钉成闸门：第一个控件接入时必须有人**主动改这个断言**，而不是顺手带上一个没验过的」。
//   「主动改一个断言」的前提是这个断言**容易被看见**——它混在 t_platform_adapters.js
//   那一千多条断言里，红的时候没人会注意到它正是那道门；单独一个文件，
//   `node tests/run-unit.js` 的逐文件行上直接写着
//      t_controls_impl_gate.js   N ok, M FAILED
//   想忽略都难。形状与 evidence 指针的逐条校验留在 t_platform_adapters.js，
//   跨文件逐字锁留在 t_pubkit_skill.js，这里只留「一道必须被人主动拆的闸」。
//
// 同时锁三件相关的事：
//   ① 编目规模 49（小红书 29 / X 10 / 公众号 10）——加一个控件也要主动改这里；
//   ② 恒真式：controls 映射里**永远没有** safety:'PUBLISH' 的条目（设计 §3.3：
//      发布类只归 denylist，于是「无法通过控件通道请求插件点发布」是一条恒真式，
//      而不是一条要靠 if 守住的规则）；
//   ③ skill 镜像同样一个 impl:true 都不能有（只改镜像不改事实源也要红）。
const H = require('./harness.js');

const PA = require('../plugin/background/platform-adapters.js');
const PL = require('../skill/pubkit/lib/platforms.js');

// 设计 §一 第 14 行 / §3.5：小红书 29 项 / X 10 项 / 公众号 10 项全部进表。
const EXPECTED_PER_PLATFORM = { wechat: 10, xhs: 29, x: 10 };
const EXPECTED_TOTAL = 49;

// 一个控件要变成 impl:true 必须同时满足的五条（设计 §8.3，抄在这里是因为
// 拆闸的人此刻正要读它）。任何一条不满足，那个控件就该留在 false。
const IMPL_GATE_CONDITIONS = [
  '三层选择器在**真机**（不是 bundle、不是合成 DOM）上都命中过',
  '回读判据在真机上被**反向**验过（填入成功时判据成立、填入失败时判据不成立）',
  '不需要 focus 一个会触发副作用（定位授权）的元素，除非那个授权已被用户显式给过',
  '不在闭阴影根里',
  '平台侧没有已知的「被锁住」状态会把它变成假失败'
];

function scan(table) {
  const implTrue = [];
  const publish = [];
  let total = 0;
  for (const spec of table) {
    const controls = spec.controls || {};
    total += Object.keys(controls).length;
    for (const id of Object.keys(controls)) {
      const d = controls[id];
      if (d.impl === true) implTrue.push(spec.id + '/' + id);
      if (d.safety === 'PUBLISH') publish.push(spec.id + '/' + id);
    }
  }
  return { implTrue: implTrue, publish: publish, total: total };
}

function trip(implTrue) {
  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────┐');
  console.log('  │ Phase 2a 控件接入闸门被触发：有 ' + implTrue.length + ' 个控件 impl:true            │');
  console.log('  └──────────────────────────────────────────────────────────────┘');
  console.log('  已接入：' + implTrue.join('、'));
  console.log('  Phase 2a 的批准范围是「信封 + 表 + 镜像 + CLI + 状态机 + 守卫 + 回执，');
  console.log('  可自动填充的控件集合为空」（设计 §一 第 13 行 / §八.2）。接入第一个控件');
  console.log('  属于 Phase 2b，动手前先确认这五条都过了（设计 §8.3）：');
  IMPL_GATE_CONDITIONS.forEach((c, i) => console.log('    ' + (i + 1) + '. ' + c));
  console.log('  五条都过了，就把本文件里「闸门」那条断言的期望值改成实际数量——');
  console.log('  那是**主动**拆闸，不是顺手带上一个没验过的控件。');
  console.log('');
}

try {
  const src = scan(PA.PLATFORM_TABLE);
  const mirror = scan(PL.PLATFORM_TABLE);

  // ── 编目规模 ──
  H.check('编目规模 = 49（设计 §3.5：小红书 29 / X 10 / 公众号 10）',
    src.total, EXPECTED_TOTAL);
  for (const spec of PA.PLATFORM_TABLE) {
    H.check('平台 ' + spec.id + ' 编目 ' + EXPECTED_PER_PLATFORM[spec.id] + ' 项',
      Object.keys(spec.controls).length, EXPECTED_PER_PLATFORM[spec.id]);
  }

  // ── 闸门：全表 impl === false ──
  if (src.implTrue.length) trip(src.implTrue);
  H.check('闸门：impl:true 的控件数 = 0（Phase 2a 一个控件都不自动填）',
    src.implTrue.length, 0);
  if (mirror.implTrue.length) trip(mirror.implTrue);
  H.check('闸门：skill 镜像里 impl:true 的控件数同样是 0',
    mirror.implTrue.length, 0);

  // ── 恒真式：controls 里永远没有 PUBLISH ──
  H.check('恒真式：没有任何控件 safety === PUBLISH（设计 §3.3）',
    src.publish.length, 0);
  H.check('恒真式：skill 镜像里同样没有', mirror.publish.length, 0);

  // ── 每个平台都真的声明了 controls（漏一个平台 = 那个平台一个控件都不认）──
  for (const spec of PA.PLATFORM_TABLE) {
    H.checkTrue('平台 ' + spec.id + ' 声明了 controls 映射',
      !!spec.controls && typeof spec.controls === 'object');
    H.checkTrue('平台 ' + spec.id + ' 的 controls 是冻结副本（改不到表）',
      Object.isFrozen(spec.controls));
  }

  H.summary();
} catch (e) {
  console.error('THREW', e);
  process.exit(1);
}
