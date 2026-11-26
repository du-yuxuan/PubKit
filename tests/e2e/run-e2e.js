// Runs the real-Chrome E2E suites against the real extension.
// Requires: a local Chrome/Chromium install reachable by puppeteer.
//
// SKIP 语义：少数 suite 依赖本机环境能力（如 verify20 依赖 native messaging
// 宿主注册）。环境不具备时它们输出 `RESULT: SKIPPED` 并以退出码 0 结束——
// 这里计为 skipped（不计失败，也不冒充通过），末行单独报数。
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// suite 清单从同目录 suites.json 读：源码仓库 20 个；公开导出构建时由导出脚本
// 用 14 个的公开清单替换同文件（去掉依赖 mpdesign 渲染层的 suite）。
const SUITES = JSON.parse(fs.readFileSync(path.join(__dirname, 'suites.json'), 'utf8'));
if (!Array.isArray(SUITES) || !SUITES.length ||
    !SUITES.every((s) => typeof s === 'string' && /^verify\d+\.js$/.test(s))) {
  console.error('tests/e2e/suites.json 必须是非空的 verifyN.js 文件名数组');
  process.exit(2);
}

// 家目录隔离守护：跑前快照 ~/.pubkit/{receipts,spool}，全部 suite 跑完后比对。
//
// 为什么 E2E 这一层也要有（不只是一个 suite 内部的断言）：
//   · 真正拉起宿主的往往不是 node 子进程，而是 Chrome 按 manifest 找过来的
//     （verify20 的 registry / profile 路由）。manifest 若指回**真宿主**而不是
//     带隔离 env 的 wrapper，或者连上了上一次运行遗留的 manifest，污染就发生了，
//     而那种情况在单个 suite 的源码里看不出来；
//   · 静态约定由 tests/t_pubkit_isolation.js 守，快照这里守**效果**。
// 判据、以及为什么按 at/mtime 窗口而不是文件名集：见 tests/pubkit-home.js。
const guard = require('../pubkit-home.js');
const homeBefore = guard.snapshot();

let pass = 0, fail = 0, skip = 0;
// 断言合计：与 run-unit.js 的 ASSERTIONS 行同一个理由，别顺手删。
// 合计以前也是**手工加**的（历史计划 内部设计记录（未随公开导出提供）
// 写的是「grep -E "^  verify" 求和」），每次加断言都要有人记得回去改 README.md /
// tests/README.md / docs/USER_GUIDE.md 三处「当前基线」里的 E2E 断言数，漏一次就漂一次。
// 口径 = 每个 suite 的**通过**断言数（下面的 m[1]），与三份文档声明的「N 断言」同口径；
// 同样故意不用 m[1] + m[2]——挂掉时的缺口在 suite 行上已经写明。
//
// SKIP 不累加：环境不具备的 suite（如 native messaging 宿主注册不了）输出
// `RESULT: SKIPPED (N passed before skip)`，那 N 是「跳过之前跑掉的」零头，
// 不是可核对的总数；把它加进去，合计就会随机器环境漂——那正是这行要消灭的东西。
// （那种输出的形状也匹配不上 /RESULT: (\d+) passed, (\d+) failed/，m 是 null，
//  累加只放在下面两个有 m 的分支里，不会碰得到它。）
let asserts = 0;

// 子进程 stdout / stderr 的读取上限。execFileSync 不设这个选项时用的是 Node
// 默认值 1 MiB（1048576 字节；实测边界：正好 1048576 收得下，1048577 就抛）。
//
// 为什么这不是可有可无的调优：一旦某个 suite 的 stdout 越过 1 MiB，
// execFileSync 当场抛错（Node v24 实测 code = ENOBUFS，消息形如
// `spawnSync node ENOBUFS`），被下面 try 的 catch 接住 → 那一行直接印 CRASH；
// 而抛错的瞬间 stdout 已被截断在溢出处，后面的 `RESULT: N passed, M failed`
// 一并丢失 → 连 m 都匹配不到 → **它的断言数静默计 0**，合计少一块，而表面上
// 看不出任何异常（那一行确实 CRASH 了，但没人会去核对「CRASH 的 suite 本该
// 贡献多少断言」）。这与上面 asserts 旁 `ASSERTIONS:` 行的存在理由是**同一类
// 问题**——合计悄悄少算——所以别把它当性能调优顺手删掉。
//
// 为什么是 32 MiB 而不是 Infinity：按当前最大的单文件 stdout
// （t_skill_capabilities.js 实测 97579 字节 ≈ 96 KB，E2E 侧最大的是 verify22
// 的报告）算，32 MiB 是约 340 倍余量，远超任何合理的测试输出；同时它是个
// **有界**的数——设 Infinity 会让一个失控到狂打的测试把内存吃光才被发现，
// 那是把「测出问题」换成「把机器拖死」。
const CHILD_MAX_BUFFER = 32 * 1024 * 1024;

for (const s of SUITES) {
  const p = path.join(__dirname, s);
  if (!fs.existsSync(p)) { console.log('  ' + s + '  MISSING'); fail++; continue; }
  try {
    const out = execFileSync('node', [p], { encoding: 'utf8', maxBuffer: CHILD_MAX_BUFFER, stdio: ['ignore','pipe','pipe'] });
    const m = /RESULT: (\d+) passed, (\d+) failed/.exec(out);
    if (/RESULT: SKIPPED/.test(out)) { skip++; console.log('  ' + s.padEnd(12) + '  SKIP (环境不具备，见输出)'); }
    else if (m && m[2] === '0') { pass++; asserts += Number(m[1]); console.log('  ' + s.padEnd(12) + '  ' + m[1] + ' ok'); }
    else if (m) { fail++; asserts += Number(m[1]); console.log('  ' + s.padEnd(12) + '  ' + m[1] + ' ok, ' + m[2] + ' FAILED'); console.log(out); }
    else { fail++; console.log('  ' + s.padEnd(12) + '  NO RESULT LINE'); console.log(out.slice(0, 500)); }
  } catch (e) {
    fail++; console.log('  ' + s.padEnd(12) + '  CRASH');
    console.log(((e.stdout || '') + (e.stderr || '')).slice(0, 800));
  }
}
// 家目录守护排在最前：它是闸门，红了上面的套件结果都不用看。
const leak = guard.diff(homeBefore, guard.snapshot());
console.log('');
console.log(guard.report(leak));
if (!leak.clean) fail++;

console.log('');
console.log('E2E RESULT: ' + pass + ' suites passed, ' + fail + ' failed, ' + skip + ' skipped');
// 断言合计单独起一行：上面那句的原格式不能动（发布检查清单 的期望输出块
// 引用了它）。括号里的套件数是**非 SKIP** 的实跑数——SKIP 的 suite 不进合计，所以这个
// 数会随环境变小；要在文档里对账就用全绿环境的 940。为什么打这一行见 asserts 上方注释。
console.log('ASSERTIONS: ' + asserts + '  (' + (SUITES.length - skip) + ' 个非 SKIP suite 的通过断言合计)');
process.exit(fail ? 1 : 0);
