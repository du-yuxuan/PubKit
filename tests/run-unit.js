// One-shot unit regression for PubKit.
// Runs extract.js first (keeps tests from drifting away from content.js),
// then every t_*.js in this directory.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const CONTENT = path.join(DIR, '..', 'plugin', 'content', 'content.js');
const FUNCS = ['convertStylesToInline','parseCSSRules','_parseRuleList','_skipBlock',
  '_splitNestedBody','_findBlockOpen','_atSelectorStart','_skipCssNoise',
  '_parseDeclarations','_splitDeclarations','_serializeStyles',
  '_parseDeclarationsWithFlags','_splitTopLevel','_expandShorthand',
  '_selectorSpecificity',
  'sanitizeSVG',
  'scrubBannedAttrs','classifyImages'];

let pass = 0, fail = 0, files = 0;
// 断言合计：只由下面 ③ 那一支（t_*.js）累加出来，代码里不写死任何数字。
//
// 为什么要有这一行（不是装饰，别顺手删）：合计以前是**手工加**的——仓库自己的
// 历史计划 内部设计记录（未随公开导出提供） 白纸黑字写着
// 「Run: node tests/run-unit.js 2>&1 | grep -E "^  t_" 求和得单测断言总数」。
// 而 run-unit.js / run-e2e.js 向来只打每文件 / 每 suite 数，不打合计，于是每次
// 加断言都得有人记得回去改 README.md / tests/README.md / docs/USER_GUIDE.md
// 三处「当前基线」里的「合计 N 断言」，漏一次就漂一次（2026-11-15 实测：三份都
// 停在 7190，实跑 7290）。守护 ③（tests/t_skill_components.js 的 allSame(unitAssert)）
// 只查三份文档**互相**一致、从不与实跑比对，所以三份一起过期时它是绿的。
// 打出来，人才有地方对账——这一行就是那个地方。
//
// 累加口径 = 每个 t_*.js 的**通过**断言数（下面的 m[1]），与三份文档声明的
// 「合计 N 断言」以及 grep -E "^  t_" 手工求和同口径。故意不用 m[1] + m[2]：
//   · t_skill_spacing.js 的 RESULT 行有第三个数（`N passed, M failed, K skipped`，
//     当前树实跑 0 / 0 / 171），正则取不到 K，「passed + failed」依然不是那个
//     文件的断言数；
//   · 文件挂掉时的缺口在 FILES 行与逐文件行上已经写明（`X ok, Y FAILED`），
//     合计少多少是它的直接后果，不需要在这里再藏第二套口径。
// 语法门 / extract / GUARD 三类不产出断言数，不进合计。
let asserts = 0;
const rows = [];

// 家目录隔离守护：跑前快照 ~/.pubkit/{receipts,spool}，跑完后比对。
// 宿主默认写 ~/.pubkit 是产品行为，不为测试改——所以隔离责任在测试侧，
// 而「有没有真的隔离住」只能在这里看效果（静态约定由 t_pubkit_isolation.js 守）。
// 判据与误报处理见 tests/pubkit-home.js 顶部注释。
const guard = require('./pubkit-home.js');
const homeBefore = guard.snapshot();

// 子进程 stdout / stderr 的读取上限。execFileSync 不设这个选项时用的是 Node
// 默认值 1 MiB（1048576 字节；实测边界：正好 1048576 收得下，1048577 就抛）。
//
// 为什么这不是可有可无的调优：一旦某个 t_*.js 的 stdout 越过 1 MiB，
// execFileSync 当场抛错（Node v24 实测 code = ENOBUFS，消息形如
// `spawnSync node ENOBUFS`），被下面 run() 的 catch 接住 → r.ok = false；
// 而抛错的瞬间 stdout 已被截断在溢出处，后面的 `RESULT: N passed, M failed`
// 一并丢失 → 主循环的正则匹配不到 → 该行落入 CRASH 分支 →
// **它的断言数静默计 0**，合计少一块，而表面上看不出任何异常（那一行确实
// CRASH 了，但没人会去核对「CRASH 的行本该贡献多少断言」）。
// 这与上面 asserts 旁 `ASSERTIONS:` 行的存在理由是**同一类问题**——合计悄悄
// 少算——所以别把它当性能调优顺手删掉。
//
// 为什么是 32 MiB 而不是 Infinity：按当前最大的单文件 stdout
// （t_skill_capabilities.js 实测 97579 字节 ≈ 96 KB）算，32 MiB 是约 340 倍
// 余量，远超任何合理的测试输出；同时它是个**有界**的数——设 Infinity 会让一个
// 失控到狂打的测试把内存吃光才被发现，那是把「测出问题」换成「把机器拖死」。
const CHILD_MAX_BUFFER = 32 * 1024 * 1024;

function run(args, label) {
  try {
    const out = execFileSync('node', args, { cwd: DIR, encoding: 'utf8', maxBuffer: CHILD_MAX_BUFFER, stdio: ['ignore','pipe','pipe'] });
    return { ok: true, out: out };
  } catch (e) {
    return { ok: false, out: (e.stdout || '') + (e.stderr || '') };
  }
}

// 1. syntax gate on the shipped scripts
// 多平台那三个（platform-shell.js / content-xhs.js / content-x.js）是 G4 新增的
// 内容脚本，同样进闸门——它们也是要发布出去的代码。
for (const f of ['content/content.js','background/service-worker.js','popup/popup.js',
  'content/platform-shell.js','content/content-xhs.js','content/content-x.js']) {
  const r = run(['--check', path.join(DIR, '..', 'plugin', f)]);
  files++;
  if (r.ok) { pass++; rows.push(['SYNTAX ' + f, 'PASS']); }
  else { fail++; rows.push(['SYNTAX ' + f, 'FAIL ' + r.out.slice(0, 200)]); }
}

// 1-b. X 真机探针也进语法闸门（它不在 plugin/ 里，所以不在上面那个数组）。
// 理由：这个工具产出的正是 docs/X_DOM_ANALYSIS.md §四 与 docs/REAL_DOM_PROBE.md
// 引用的**证据**。一个产出证据的工具语法坏了没人知道——它没有发布流程会经过，
// 也没有 CI 会跑它。行为层面的覆盖在同目录的 t_probe_x_publish.js。
{
  const p = path.join(DIR, '..', 'tools', 'probe-x-publish.js');
  const r = run(['--check', p]);
  files++;
  if (r.ok) { pass++; rows.push(['SYNTAX tools/probe-x-publish.js', 'PASS']); }
  else { fail++; rows.push(['SYNTAX tools/probe-x-publish.js', 'FAIL ' + r.out.slice(0, 200)]); }
}

// 2. extract the functions under test out of the real content.js
{
  const r = run([path.join(DIR, 'extract.js'), CONTENT].concat(FUNCS));
  files++;
  if (r.ok) { pass++; rows.push(['extract content.js', 'PASS']); }
  else { fail++; rows.push(['extract content.js', 'FAIL ' + r.out.slice(0, 200)]); }
}

// 3. every unit test file
const tests = fs.readdirSync(DIR).filter(f => /^t_.*\.js$/.test(f)).sort();
for (const t of tests) {
  files++;
  const r = run([path.join(DIR, t)]);
  const m = /RESULT: (\d+) passed, (\d+) failed/.exec(r.out);
  if (r.ok && m && m[2] === '0') {
    pass++; asserts += Number(m[1]); rows.push([t, m[1] + ' ok']);
  } else if (m) {
    fail++; asserts += Number(m[1]); rows.push([t, m[1] + ' ok, ' + m[2] + ' FAILED']);
  } else {
    fail++; rows.push([t, 'CRASH ' + r.out.trim().slice(0, 200)]);
  }
}

const w = Math.max.apply(null, rows.map(r => r[0].length));

// 家目录守护的结果排在最前面：它是闸门，红了后面全都不用看。
{
  const leak = guard.diff(homeBefore, guard.snapshot());
  files++;
  if (leak.clean) { pass++; rows.unshift(['GUARD ~/.pubkit 隔离', 'PASS']); }
  else { fail++; rows.unshift(['GUARD ~/.pubkit 隔离', 'FAIL ' + leak.summary]); }
  console.log(guard.report(leak));
  console.log('');
}

for (const r of rows) console.log('  ' + r[0].padEnd(w) + '  ' + r[1]);
console.log('');
console.log('FILES: ' + files + '  RESULT: ' + pass + ' passed, ' + fail + ' failed');
// 断言合计单独起一行：上面那句的原格式一个字都不能动——发布检查清单
// 的期望输出块原样引用了它，改格式会连锁。核对方式与为什么打这一行见 asserts 上方注释。
console.log('ASSERTIONS: ' + asserts + '  (' + tests.length + ' 个 t_*.js 的通过断言合计；'
  + '语法门 / extract / GUARD 不产出断言数，不进合计)');
process.exit(fail ? 1 : 0);
