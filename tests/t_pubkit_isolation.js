// ~/.pubkit 家目录隔离的**静态**守护。
//
// 要抓的回归（2026-11-14 实测踩过）：tests/t_native_host.js 的 spawn env
// 只烤了 PUBKIT_SPOOL_DIR，没烤 PUBKIT_RECEIPT_DIR → 宿主按产品默认把回执
// 写进 ~/.pubkit/receipts，一次 run-unit 污染 6 个文件（id-a/id-b/id-c/id-d/
// id-404/last-receipt.json，全是 acked）。tests/e2e/verify20.js 的 Windows
// 分支早就烤了两者，macOS/Linux 分支只烤了 spool（同款潜在 bug，本次补上）。
//
// 约定（一句话）：**谁让 native messaging 宿主跑起来，谁就必须把回执目录也指走。**
// 宿主默认写 ~/.pubkit 是产品行为，不为测试改；隔离责任全在测试侧。
//
// 三条判据（每条都对应一种「拉起宿主」的写法，缺一不可）：
//   A 文件级——「碰宿主的文件必须出现 PUBKIT_RECEIPT_DIR」：抓整份忘记的；
//   B 调用级——「argv 指向宿主的那个 spawn，实参里必须 spool+receipts 成对」：
//      抓一份文件里有多个 spawn、只漏了一个的（A 抓不到，实测过）；
//   C 脚本级——「宿主由 Chrome 按 manifest 拉起时，生成 wrapper 文本的那个
//      调用里必须 spool+receipts 成对」：抓 verify20 那种不 spawn、只写脚本
//      的路径（A/B 都抓不到，实测过）。
// 三条都按**调用/文件**划定边界，不按「往后 N 字符内有没有」——那种跨调用点
// 的配对会把两个不同的 wrapper 互相壮胆（第一版就这么错的，selfcheck 抓住了）。
//
// 为什么除了 runner 的快照守护（tests/pubkit-home.js）还要这一层：
//   · 快照守护只能抓到「已经写进去了」，而且只覆盖经过 runner 的路径；
//   · 静态约定在**代码形状**上就红：新增的 verify25.js / t_xxx.js 一样管得住，
//     在跑不起真 Chrome 的机器上也红得动；
//   · 判据确定性，没有并行测试互相误伤的问题（快照守护有，见
//     tests/pubkit-home.js 顶部注释）。
//
// 抓不住的：① 不 spawn 子进程、也不在本文件里生成 wrapper，而是让 Chrome 连上
// **残留注册表 manifest** 从而拉起宿主的那条路（manifest 是上一次运行留下的，
// 源码里看不出来）——那条由 run-e2e.js / run-unit.js 的跑后快照守护兜；
// ② 宿主路径经多层变量中转后才进 argv 的 spawn（判据 B 认不出，靠 A 兜底）。
'use strict';

const H = require('./harness.js');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SELF = path.basename(__filename);
const HOST_FILE = 'native-host.mjs';
const SPAWN_NAMES = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'];
const CALL_RE = /\b([A-Za-z_$][\w$.]*)\s*\(/g;

// 剥注释：只在注释里提到宿主不算「拉起了宿主」
// （tests/t_skill_push.js 就只在注释里与宿主对齐约定，它跑的是 push CLI，
// 而 CLI 不写回执——回执只有宿主写，见 skill/pubkit/lib/spool.js）。
// 只剥整行 // 与块注释：行尾注释留着无害，剥行内的 // 会误伤 URL 字符串。
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^[ \t]*\/\/[^\n]*$/gm, ' ');
}

function listSources(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === 'certs') continue;
    const p = path.join(dir, name);
    let st;
    try { st = fs.statSync(p); } catch (e) { continue; }
    if (st.isDirectory()) listSources(p, out);
    else if (/\.(js|mjs|cjs)$/.test(name)) out.push(p);
  }
  return out;
}

// const X = <...> 'agent/native-host.mjs'  → 收集 X
function hostConsts(src) {
  const out = [];
  const re = /(?:const|let|var)\s+(\w+)\s*=\s*[^;\n]*native-host\.mjs/g;
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

// 所有函数调用的实参区间。跳过字符串字面量（里面的括号不参与深度计数），
// 命中一个调用就把 lastIndex 推到它的右括号——不重复扫嵌套调用。
function callSites(src) {
  const out = [];
  CALL_RE.lastIndex = 0;
  let m;
  while ((m = CALL_RE.exec(src))) {
    const open = src.indexOf('(', m.index);
    let depth = 0, end = -1, q = null;
    for (let i = open; i < src.length; i++) {
      const c = src[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
      if (c === "'" || c === '"' || c === '`') { q = c; continue; }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) continue;
    out.push({ name: m[1], text: src.slice(m.index, end) });
    CALL_RE.lastIndex = end;
  }
  return out;
}

// argv 部分（第一个深度 1 的 { 之前）= 这个调用到底在跑什么。
function argvOf(callText) {
  let depth = 0;
  for (let i = 0; i < callText.length; i++) {
    const c = callText[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '{' && depth === 1) return callText.slice(0, i);
  }
  return callText;
}

function mentionsHost(text, consts) {
  if (text.indexOf(HOST_FILE) >= 0) return true;
  return consts.some(c => new RegExp('\\b' + c + '\\b').test(text));
}

// 审一个文件，返回问题描述数组；空数组 = 合规。
function audit(file) {
  if (path.basename(file) === SELF) return [];   // 自己的 selfcheck fixture 里全是合成调用，跳过
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  const calls = callSites(src);
  const consts = hostConsts(src);
  // 「碰宿主」= 某个调用的 argv 指向宿主，或文件里非注释地写了宿主路径
  // （后者覆盖宿主经变量中转进 argv 的情况，判据 B 认不出那种）。
  const hostTouching = calls.some(c => mentionsHost(argvOf(c.text), consts))
    || src.indexOf(HOST_FILE) >= 0;
  if (!hostTouching) return [];

  const problems = [];
  // A 文件级
  if (src.indexOf('PUBKIT_RECEIPT_DIR') < 0) {
    problems.push('文件级：全文没有 PUBKIT_RECEIPT_DIR（宿主的 ack 回执会落进 ~/.pubkit/receipts）');
  }
  // B 调用级：spawn 系调用，argv 指向宿主 → 实参里必须成对
  for (const c of calls) {
    if (SPAWN_NAMES.indexOf(c.name) < 0) continue;
    if (!mentionsHost(argvOf(c.text), consts)) continue;      // 跑的不是宿主（如 push CLI）
    if (c.text.indexOf('PUBKIT_SPOOL_DIR') < 0) continue;     // 这个调用没碰 spool
    if (c.text.indexOf('PUBKIT_RECEIPT_DIR') >= 0) continue;  // 成对，合规
    problems.push('调用级：argv 指向宿主的 ' + c.name + '() 只烤了 PUBKIT_SPOOL_DIR，没烤 PUBKIT_RECEIPT_DIR');
  }
  // C 脚本级：生成 wrapper 文本的调用里，赋值形式必须成对
  for (const c of calls) {
    if (c.text.indexOf('PUBKIT_SPOOL_DIR=') < 0) continue;
    if (c.text.indexOf('PUBKIT_RECEIPT_DIR=') >= 0) continue;
    problems.push('脚本级：' + c.name + '() 生成的 wrapper 里 PUBKIT_SPOOL_DIR= 赋值没有配对的 PUBKIT_RECEIPT_DIR=');
  }
  return problems;
}

// ── 自检：判据不是空转的 ──
//
// 拿临时 fixture 喂同一个 audit()。没有这段的话，判据里的正则/路径一改
// （HOST_FILE 改名、调用区间取错），守护就会静默变成永远 PASS。
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-isolation-selfcheck-'));
  const mk = (name, body) => { const p = path.join(dir, name); fs.writeFileSync(p, body); return p; };
  const HEAD = "const { spawn, execFileSync } = require('child_process');\n"
    + "const HOST = require('path').join(__dirname, '..', 'agent', 'native-host.mjs');\n";
  const SPAWN_BAD = "spawn(process.execPath, [HOST], { env: Object.assign({}, process.env, { PUBKIT_SPOOL_DIR: '/tmp/x' }) });\n";
  const SPAWN_GOOD = "spawn(process.execPath, [HOST], { env: Object.assign({}, process.env, { PUBKIT_SPOOL_DIR: '/tmp/x', PUBKIT_RECEIPT_DIR: '/tmp/y' }) });\n";
  const CLI = "execFileSync('node', ['cli.js', 'push'], { env: { PUBKIT_SPOOL_DIR: '/tmp/x' } });\n";
  const W_HOST = "const NATIVE_HOST = require('path').join(__dirname, '..', 'agent', 'native-host.mjs');\n";
  const W_BAD = "fs.writeFileSync(w, '@echo off\\r\\nset \"PUBKIT_SPOOL_DIR=' + spool + '\"\\r\\n'\n"
    + "  + '\"' + process.execPath + '\" \"' + NATIVE_HOST + '\" %*\\r\\n');\n";
  const W_GOOD = "fs.writeFileSync(w, '@echo off\\r\\nset \"PUBKIT_SPOOL_DIR=' + spool + '\"\\r\\n'\n"
    + "  + 'set \"PUBKIT_RECEIPT_DIR=' + rcp + '\"\\r\\n'\n"
    + "  + '\"' + process.execPath + '\" \"' + NATIVE_HOST + '\" %*\\r\\n');\n";

  // 整份忘记（A 抓；B 同时响，2 条是故意的）
  const fileLevel = mk('a-file.js', HEAD + SPAWN_BAD);
  // 一份文件两个 spawn，只漏一个（B 抓，A 抓不到）
  const siteLevel = mk('b-site.js', HEAD + SPAWN_GOOD + SPAWN_BAD);
  // 全都成对
  const allGood = mk('c-good.js', HEAD + SPAWN_GOOD + SPAWN_GOOD);
  // 跑的不是宿主（push CLI 只隔离 spool 是对的，CLI 不写回执）
  const cliOnly = mk('d-cli.js', "const { execFileSync } = require('child_process');\n" + CLI);
  // 只在注释里提宿主
  const commentOnly = mk('e-comment.js', "const { execFileSync } = require('child_process');\n"
    + "// 约定与 agent/native-host.mjs 对齐\n" + CLI);
  // 宿主由 Chrome 按 manifest 拉起：wrapper 文本漏了 receipts，而文件**别处**
  // 有 receipts（所以 A 不响）且没有宿主 spawn（所以 B 不响）——只有 C 抓得到。
  const wrapperBad = mk('f-wrapper.js', "const fs = require('fs');\n" + W_HOST + W_BAD
    + "fs.writeFileSync(other, 'set \"PUBKIT_RECEIPT_DIR=' + rcp + '\"');\n");
  const wrapperGood = mk('g-wrapper.js', "const fs = require('fs');\n" + W_HOST + W_GOOD);

  const pA = audit(fileLevel);
  H.check('selfcheck: 整份忘记烤 receipts 必须被 A 抓到', pA.length, 2);
  H.checkContains('selfcheck: 其中一条报的是文件级问题', pA.join('；'), '文件级');
  H.check('selfcheck: 多个 spawn 只漏一个必须被 B 抓到', audit(siteLevel).length, 1);
  H.check('selfcheck: 全部成对必须放过', audit(allGood), []);
  H.check('selfcheck: 跑 push CLI（不写回执）必须放过', audit(cliOnly), []);
  H.check('selfcheck: 只在注释里提宿主必须放过', audit(commentOnly), []);
  const pC = audit(wrapperBad);
  H.check('selfcheck: wrapper 脚本漏烤 receipts 必须被 C 抓到', pC.length, 1);
  H.checkContains('selfcheck: 其中一条报的是脚本级问题', pC.join('；'), '脚本级');
  H.check('selfcheck: wrapper 脚本两者都烤必须放过', audit(wrapperGood), []);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

// ── 正题：审 tests/ 下所有源码 ──
const files = listSources(__dirname, []).sort();
const checked = [];
const offenders = [];
for (const f of files) {
  if (path.basename(f) === SELF) continue;
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  const src = stripComments(fs.readFileSync(f, 'utf8'));
  const calls = callSites(src);
  const consts = hostConsts(src);
  const hostTouching = calls.some(c => mentionsHost(argvOf(c.text), consts))
    || src.indexOf(HOST_FILE) >= 0;
  if (!hostTouching) continue;
  checked.push(rel);
  const problems = audit(f);
  if (problems.length) offenders.push(rel + '：' + problems.join('；'));
}

console.log('  受审（碰宿主的测试文件，' + checked.length + ' 个）：'
  + checked.map(f => '\n    ' + f).join(''));

// 判据必须真的审到了东西——否则目录结构一改，守护就静默失效。
// （自检那段只证明 audit() 的逻辑对，不证明它还在看真文件。）
H.checkTrue('guard: 判据覆盖到至少一个碰宿主的测试文件', checked.length >= 1);
// 出过事的那份必须在清单里：它被删掉/改名时，这条会提醒回来更新守护。
H.check('guard: 出过事的 t_native_host.js 仍在受审清单里',
  checked.indexOf('tests/t_native_host.js') >= 0, true);
H.check('guard: 没有「碰宿主却不隔离 receipts」的测试文件', offenders, []);

H.summary();
