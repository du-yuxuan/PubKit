#!/usr/bin/env node
// PubKit 发布编排 CLI —— Agent 调起链接的入口。
//
// 用法：
//   node cli.js publish <file.html> --platform wechat|xhs|x [--title T] [--tags a,b]
//                       [--cover <path|url>] [--spool-dir DIR] [--browser <id>]
//                       [--set 控件id=值]… [--confirm-risky 控件id]… [--json]
//   node cli.js publish --spec spec.json --platform xhs [--json]
//   node cli.js controls --platform xhs        # 这个平台能配哪些辅助控件
//   node cli.js status [--spool-dir DIR] [--json]
//   node cli.js doctor [--spool-dir DIR] [--json]
//
// 分工（**不重复实现排版**）：
//   · 排版 = 外部可选上游（例如 mpdesign，原 mp-wechat-layout）。本 skill
//     不生成排版，只接受任意**自包含 HTML**（正文可被 <!--pv-body--> 圈住，
//     <head> 可带 <meta name="pubkit-platform"> 声明目标平台）
//   · 投递（组装 spool v2 稿件）    = 本 skill；公开入口 publish / status / doctor
//   · 注入（打开发布页并填好正文）  = 浏览器插件
//
// push 是内部共享实现（lib/shared/push.js），不是对外子命令——对外只用 publish。
//
// 退出码：
//   0 成功；1 用法/文件错误（含平台不支持、浏览器 id 不认识、控件 id 不认识、
//     RISKY 控件没确认、**未知旗标**）；2 稿件级错误
//   （读不到正文 / 取不到标题 / 写盘失败）。status / doctor 的 1 表示「有阻断项」。
//
// 只用 Node 内置模块，不引入任何依赖。
'use strict';

const fs = require('fs');
const path = require('path');

const PUB = require('./lib/publish.js');
const PL = require('./lib/platforms.js');
const SP = require('./lib/spool.js');
// 产物页的平台声明（<meta name="pubkit-platform">）与 spool 写入只有一份实现，
// 在本 skill 的 lib/shared/push.js——PubKit 自包含，不 require 排版技能。
// （push 是内部共享实现；公开入口是 publish。）
const P = require('./lib/shared/push.js');

// 需要取值的旗标缺值时不能静默用默认值——`--platform` 缺值若默默当成 wechat，
// 稿件会被投到错误的平台，而用户以为他指定过了。
const VALUE_FLAGS = ['--platform', '--title', '--tags', '--cover', '--spool-dir', '--browser', '--spec'];

// 可重复的取值旗标：**push 模型**，不是「后者覆盖前者」的字典模型
// （设计 §5.1：现在的 parseArgs 是字典模型，要给它加一个 push 模型的分支）。
//   --set key=value        设一个辅助控件；同键两次，后者赢
//   --confirm-risky <id>   确认一个 RISKY 控件的后果；可重复
const REPEATABLE_FLAGS = ['--set', '--confirm-risky'];

// 每个子命令的合法旗标。两处消费，所以它必须**承重**而不只是喂一句错误信息：
//   ① parseArgs 的 unknownFlag——遇到不认识的 `--` 旗标时列出当前命令的旗标；
//   ② main 的 checkFlagsForCmd——认识但**对这个命令没有意义**的旗标同样拒绝
//      （`controls --spool-dir /tmp/x` 静默忽略它，正是本次要修的那类失败）。
const FLAGS_BY_CMD = {
  publish: VALUE_FLAGS.concat(REPEATABLE_FLAGS, ['--json', '--help']),
  controls: ['--platform', '--json', '--help'],
  status: ['--spool-dir', '--json', '--help'],
  doctor: ['--spool-dir', '--json', '--help']
};
const ALL_FLAGS = VALUE_FLAGS.concat(REPEATABLE_FLAGS, ['--json', '--help']);

// 认识、但对这个子命令没有意义的旗标：拒绝。
// 放它在这里而不是在 parseArgs 里，是因为「当前是哪个命令」要等位置参数收齐才知道
// （`--json publish …` 与 `publish --json …` 的命令都在 args._[0]）。
function checkFlagsForCmd(cmd, args) {
  const allowed = FLAGS_BY_CMD[cmd];
  if (!allowed) return;
  for (const f of (args.seen || [])) {
    if (allowed.indexOf(f) < 0) {
      fail('"' + f + '" 对 ' + cmd + ' 没有意义（' + cmd + ' 的合法旗标：'
        + allowed.join(' ') + '）');
    }
  }
}

// 未知 `--` 旗标：**拒绝，不塞进 args._**。
//
// 这是设计 §5.1 第 3 条要修的现存缺陷，而且是它只堵了一半的那一半。今天的
// parseArgs 把不在 VALUE_FLAGS 且不含 `=` 的 `--xxx` 直接 args._.push(a)，于是：
//   · `publish out.html --schedual 20:00` → args._ = ['out.html','--schedual','20:00']
//     → **稿件照常投出去，用户以为定时设上了**（静默丢弃，看起来成功）；
//   · `publish --schedual 20:00 out.html` → fileArg = '--schedual'
//     → 报「读不到正文文件」（这个至少是响的）。
// `--set` 只堵住「`--set` 里键名拼错」这一半——用户直接打 `--location 北京`
// 照样静默丢。所以这里对**任何**不认识的 `--` 前缀参数一律退出码 1。
//
// 怎么区分位置参数与未知旗标：只看 `--` 前缀。位置参数（`out/article.html`、
// 甚至 `a=b.html`）都不带 `--` 前缀，照旧进 args._；带 `--` 前缀又不认识 → 拒绝。
// 不猜「它长得像不像一个路径」——猜就会把 `--weird-name.html` 当成文件名，
// 而那种东西几乎总是写错的旗标。
function unknownFlag(a, args) {
  const cmd = args._[0];
  const known = Object.prototype.hasOwnProperty.call(FLAGS_BY_CMD, cmd);
  const list = known ? FLAGS_BY_CMD[cmd] : ALL_FLAGS;
  fail('"' + a + '" 不是合法旗标' + (known ? '（' + cmd + '）' : '') + '。'
    + '合法旗标：' + list.join(' ')
    + '。位置参数（正文文件路径）直接写，不要加 -- 前缀');
}

// `--set key=value` 按**第一个** `=` 切（设计 §5.1）。
// 时间是 `2026-11-20T20:00:00+08:00`、不含 `=`，但不能因此假设所有值都不含：
// text 类控件的值完全可能含 `=`（一段正文、一个 URL 的 query）。
// 键去空白——`--set "schedule = x"` 这种多打了空格的，键照样对得上表；
// 值**不**在这里去，按 kind 收窄时各归各（select 的选项文案要对页面上那个字符串）。
function parseSetValue(flagName, rest) {
  const eq = rest.indexOf('=');
  if (eq <= 0) {
    fail(flagName + ' 需要 key=value 形式（控件 id=值），收到 "' + rest + '"。'
      + '有哪些键：node cli.js controls --platform <wechat|xhs|x>');
  }
  return { key: rest.slice(0, eq).trim(), value: rest.slice(eq + 1) };
}

function parseArgs(argv) {
  const args = { _: [], setList: [], confirmList: [], seen: [] };
  const seen = function (flag) { if (args.seen.indexOf(flag) < 0) args.seen.push(flag); };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { args.json = true; seen(a); continue; }
    if (a === '-h' || a === '--help') { args.help = true; seen('--help'); continue; }
    if (VALUE_FLAGS.indexOf(a) >= 0) {
      const v = argv[i + 1];
      if (v === undefined || v.indexOf('--') === 0) { args.missingValue = a; continue; }
      args[a.slice(2)] = v;
      seen(a);
      i++;
      continue;
    }
    if (REPEATABLE_FLAGS.indexOf(a) >= 0) {
      const v = argv[i + 1];
      if (v === undefined || v.indexOf('--') === 0) { args.missingValue = a; continue; }
      if (a === '--set') args.setList.push(parseSetValue(a, v));
      else args.confirmList.push(v);
      seen(a);
      i++;
      continue;
    }
    if (a.indexOf('--') === 0 && a.indexOf('=') > 0) {
      const name = a.slice(0, a.indexOf('='));
      const rest = a.slice(a.indexOf('=') + 1);
      if (VALUE_FLAGS.indexOf(name) >= 0) { args[name.slice(2)] = rest; seen(name); continue; }
      if (name === '--set') { args.setList.push(parseSetValue(name, rest)); seen(name); continue; }
      if (name === '--confirm-risky') {
        if (!rest) fail('--confirm-risky 需要控件 id（哪些要确认：node cli.js controls --platform <id>）');
        args.confirmList.push(rest);
        seen(name);
        continue;
      }
      unknownFlag(a, args);
      continue;
    }
    if (a.indexOf('--') === 0) { unknownFlag(a, args); continue; }
    args._.push(a);
  }
  return args;
}

function fail(msg, code) {
  console.error('[pubkit] ' + msg);
  process.exit(code === undefined ? 1 : code);
}

// 稿件级错误：退出码 2（与「命令写错了」的 1 区分开）。
function failDraft(msg) {
  fail(msg, 2);
}

function readTextFile(p, what) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (e) {
    fail('读不到' + (what || '文件') + ' ' + p + '：' + e.message, 2);
  }
  return '';
}

function readJsonFile(p, what) {
  const raw = readTextFile(p, what || '文件');
  try {
    return JSON.parse(raw);
  } catch (e) {
    fail((what || '文件') + '不是合法 JSON（' + p + '）：' + e.message, 2);
  }
  return null;
}

// ── publish：组装 spool v2 稿件并原子写入 ──────────────────────
//
// 产物：<spool>/<id>-<platform>.json + <spool>/assets/<id>/<n>.<ext>。
// 图片走 push.js 的既有流水线（dataURL 解码落盘、html 里改写成绝对路径），
// 落盘走「资产先写、spool JSON 先 .tmp 再 rename」的原子写约定——宿主每 500ms
// 扫一遍 spool，任何时刻读到半包 JSON 都会丢稿。
function cmdPublish(args) {
  if (args.missingValue) {
    fail(args.missingValue + ' 缺少取值。用法：node cli.js publish <file.html> --platform wechat|xhs|x');
  }

  const specPath = args.spec;
  const fileArg = args._[1];
  if (specPath && fileArg) {
    fail('用法：node cli.js publish <file.html> … 或 node cli.js publish --spec spec.json …（两者只能给一个）');
  }
  if (!specPath && !fileArg) {
    fail('用法：node cli.js publish <file.html> --platform wechat|xhs|x [--title T] [--tags a,b] [--cover P]');
  }

  // 1. 取正文 HTML。
  //    spec 形态：{platform?, title?, html?, file?, cover?, images?, tags?, controls?}
  let spec = null;
  let html = '';
  if (specPath) {
    spec = readJsonFile(specPath, '规格文件');
    if (!spec || typeof spec !== 'object') fail('规格文件顶层必须是对象');
    if (typeof spec.html === 'string' && spec.html) {
      html = spec.html;
    } else if (spec.file) {
      html = readTextFile(String(spec.file), '正文文件');
    } else {
      fail('规格文件里既没有 html 也没有 file', 2);
    }
  } else {
    html = readTextFile(fileArg, '正文文件');
  }

  // 2. 命令行旗标覆盖 spec 里的同名字段（旗标优先级最高）。
  const pick = function (flag, specKey) {
    if (args[flag] !== undefined) return args[flag];
    if (spec && spec[specKey] !== undefined) return spec[specKey];
    return undefined;
  };

  const platform = pick('platform', 'platform');
  const title = pick('title', 'title');
  const tags = pick('tags', 'tags');
  const cover = pick('cover', 'cover');
  const images = pick('images', 'images');

  // 2b. 控件预检（设计 §6.3 的 checkControls）。
  //
  // 平台要先归一一次，因为「这个平台认不认这个控件」是一次**平台表查询**，
  // 而 skill 侧的 lib/platforms.js 镜像就是 CLI 做这个预检的唯一依据。
  // 取的平台与 buildPublishPayload **同一条来源链**（旗标 > spec.platform >
  // 产物页 <meta name="pubkit-platform"> > wechat）：拿 wechat 去查一篇小红书稿
  // 的控件，会得到「不在支持清单里」这种张冠李戴的报错。
  // 平台不认识时**不在这里报错**：保持今天的顺序——先读正文、再由
  // buildPublishPayload 报平台错（退出码 1）。这里只是拿一个能查表的平台 id，
  // 拿不到就整体跳过控件预检，让后面的老路径去响。
  let platformId = null;
  try { platformId = PUB.resolvePlatform(platform || P.readPlatformFromHtml(html)); } catch (e) { platformId = null; }
  const ctl = platformId
    ? PUB.resolveControls(platformId, {
      setList: args.setList,
      specControls: spec ? spec.controls : undefined,
      confirmList: args.confirmList
    })
    : { controls: {}, errors: [], notes: [], warnings: [] };
  // 旗标级提醒走 stderr：它说的是「你这个旗标白给了」，不是稿件的属性，
  // 所以不进 payload 也不进 notes；stderr 也让 --json 的 stdout 保持可解析。
  for (const w of ctl.warnings) console.error('[pubkit] 注意：' + w);
  // 硬错误一次全列出来再退：让调用方「改一轮就能全对」，而不是修一个再撞下一个。
  if (ctl.errors.length) {
    for (const e of ctl.errors) console.error('[pubkit] ' + e);
    process.exit(1);
  }

  // 3. 组稿（纯函数）。平台不合法 → 命令错误（1）；取不到标题 → 稿件错误（2）。
  let built;
  try {
    built = PUB.buildPublishPayload(html, {
      platform: platform,
      title: title,
      tags: tags,
      cover: cover,
      images: images,
      targetBrowser: args.browser,
      controls: ctl.controls,
      spoolDir: args['spool-dir']
    });
  } catch (e) {
    // 平台/浏览器 slug 不认识 = 命令写错了（1）；其余 = 稿件级（2）。
    const msg = String(e && e.message ? e.message : e);
    if (/^platform 只支持/.test(msg) || /^只支持这些浏览器 id/.test(msg)) fail(msg, 1);
    failDraft(msg);
  }

  // 4. 落盘（资产先写、spool JSON 走 .tmp → rename）。
  let written;
  try {
    written = PUB.writePublishFiles(built.files);
  } catch (e) {
    failDraft('写 spool 失败：' + (e && e.message ? e.message : e));
  }

  const payload = built.payload;
  const spoolFile = written[written.length - 1];
  const platformSpec = PL.getPlatform(payload.platform);
  const label = platformSpec ? platformSpec.label : payload.platform;
  // 控件软提示与上限提示并列（设计 §6.3：checkControls 与 checkLimits 并列）。
  const notes = PUB.checkLimits(payload.platform, payload).concat(ctl.notes);

  if (args.json) {
    process.stdout.write(JSON.stringify({
      ok: true,
      platform: payload.platform,
      platformLabel: label,
      id: payload.id,
      file: spoolFile,
      spoolDir: path.dirname(spoolFile),
      title: payload.title,
      images: payload.images.length,
      tags: payload.tags,
      targetBrowser: payload.targetBrowser || null,
      controls: payload.controls || null,
      createdAt: payload.createdAt,
      notes: notes
    }, null, 2) + '\n');
    return 0;
  }

  console.log('[pubkit] 已投放稿件：' + spoolFile);
  console.log('[pubkit] 平台：' + label + '（' + payload.platform + '）');
  console.log('[pubkit] 稿件 id：' + payload.id);
  console.log('[pubkit] 标题：' + (payload.title || '（无标题字段的平台）'));
  console.log('[pubkit] 图片 ' + payload.images.length + ' 张（已落盘资产 ' +
    Math.max(0, written.length - 1) + ' 个）');
  if (payload.tags.length) console.log('[pubkit] 话题：' + payload.tags.join(' '));
  if (payload.targetBrowser) console.log('[pubkit] 目标浏览器 ' + payload.targetBrowser);
  if (payload.controls) {
    const ids = Object.keys(payload.controls);
    console.log('[pubkit] 辅助控件 ' + ids.length + ' 项：' + ids.join('、'));
    for (const id of ids) {
      const v = payload.controls[id].value;
      console.log('      ' + id + '（' + payload.controls[id].kind + '）= '
        + (typeof v === 'string' ? v : JSON.stringify(v)));
    }
  }
  for (const n of notes) console.log('[pubkit] 注意：' + n);
  console.log('[pubkit] 下一步：' + nextStepHint(payload.platform, payload));
  return 0;
}

// ── controls：这个平台能配哪些辅助控件（发现性子命令，设计 §5.4）───
//
// 存在的理由：`--set` 的键空间是平台的控件表，而 Agent 不读六份 DOM 分析文档。
// 这是它「知道能设什么、设了会怎样」的唯一入口，也是 §5.1 那句「错误信息列出全部
// 合法键」的数据来源（同一张表，两处消费）。
function cmdControls(args) {
  if (args.missingValue) {
    fail(args.missingValue + ' 缺少取值。用法：node cli.js controls --platform wechat|xhs|x');
  }
  // **要求显式 --platform**，不像 publish 那样缺省 wechat。publish 的缺省是把稿子
  // 投到某个平台，猜错的代价是投错地方；这里是「看清单」，缺省成 wechat 会让一个
  // 忘了传旗标的 Agent 看到 10 个公众号控件，然后以为小红书一个都不能配。
  if (args.platform === undefined) {
    fail('controls 需要 --platform（' + PL.supportedPlatformIds().join(' / ')
      + '）——不然你不知道自己在看哪个平台的控件表。用法：node cli.js controls --platform xhs');
  }
  const spec = PL.getPlatform(args.platform);
  if (!spec) {
    fail('platform 只支持 ' + PL.supportedPlatformIds().join(' / ')
      + '（收到 "' + args.platform + '"）');
  }
  const table = spec.controls || {};
  const ids = Object.keys(table);
  // 形状统一：warn 在表里是可选的，输出里补成 null——Agent 不该为一个字段写
  // 「可能在可能不在」的两套分支。
  const out = {};
  for (const id of ids) {
    const d = table[id];
    out[id] = {
      kind: d.kind,
      safety: d.safety,
      impl: d.impl === true,
      warn: d.warn || null,
      evidence: d.evidence || null
    };
  }
  if (args.json) {
    process.stdout.write(JSON.stringify({
      ok: true,
      platform: spec.id,
      platformLabel: spec.label,
      count: ids.length,
      controls: out
    }, null, 2) + '\n');
    return 0;
  }
  console.log('[pubkit] ' + spec.label + '（' + spec.id + '）的辅助控件 ' + ids.length + ' 项：');
  for (const id of ids) {
    const d = out[id];
    console.log('  · ' + id + '  [' + d.kind + ' / ' + d.safety + ' / '
      + (d.impl ? 'impl:true' : 'impl:false') + ']');
    if (d.warn) console.log('      后果：' + d.warn);
    console.log('      证据：' + d.evidence);
  }
  console.log('[pubkit] Phase 2a 全部 impl:false——这一份是**声明**，一个控件都不自动填'
    + '（设计 §8.2：编目落地、门落地，接入等真机证据）。');
  console.log('[pubkit] 设一个：--set ' + (ids[0] || '<控件id>') + '=<值>；'
    + 'RISKY 级的还要 --confirm-risky <控件id>（后果见上面每一项）。');
  return 0;
}

// 交付提示（按平台说清「接下来谁点什么」）。
//
// 三个平台都是**只填不发**：插件把内容填进发布页就停，发布永远由用户自己点。
// 公众号那一步还多一件事：正文填好后插件会顺手点一次「保存为草稿」。
// 带了 RISKY 控件时再多一句：命令行那道闸过了不算确认完（设计 §4.2）。
function nextStepHint(platform, payload) {
  let hint;
  if (platform === 'wechat') {
    hint = '打开浏览器，先登录公众号后台（打开一次 mp.weixin.qq.com，让地址栏出现 token=），'
      + '插件会新开编辑器页、填好正文并顺手存成草稿；**发布由你自己点**。';
  } else if (platform === 'xhs') {
    hint = '打开浏览器并登录小红书，插件会打开发布页，把标题/正文/图片/话题填好；'
      + '**发布由你自己点**。';
  } else {
    hint = '打开浏览器并登录 X，插件会打开发布页，把正文与话题填好（X 没有标题字段，'
      + '给了 --title 会折进正文首行）；**发布由你自己点**。';
  }
  const risky = riskyControlIds(platform, payload);
  if (risky.length) {
    hint += ' 另外这篇稿带了 ' + risky.length + ' 项要二次确认的控件（' + risky.join('、')
      + '）：填入前插件会要你在预览卡上逐项勾选，**命令行上的 --confirm-risky 只是提前'
      + '把后果说给你听，不是确认完成**。';
  }
  return hint;
}

// payload 里哪些控件是 RISKY（安全级查平台表，不查 payload——payload 里没有 safety，
// 设计 §2.2：放了只会制造「谁说话算数」的问题）。
function riskyControlIds(platform, payload) {
  const c = payload && payload.controls;
  if (!c) return [];
  const spec = PL.getPlatform(platform);
  const table = (spec && spec.controls) || {};
  return Object.keys(c).filter(function (id) { return table[id] && table[id].safety === 'RISKY'; });
}

// status 的控件摘要：这篇稿带了哪些辅助控件、哪些要二次确认。
//
// `SP.listPending`（spool.js）只回一组固定字段、不认 controls，所以这里按它给的
// file 路径再读一次——只为回答「我设的定时发布到底**带上**没」（设计 §6.4 的前半句）。
// 「到底**设上**没」要等回执带 controls 字段，那是宿主侧的事，不在这个文件里。
function pendingControls(file) {
  let doc = null;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
  const c = doc && doc.controls;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const ids = Object.keys(c);
  if (!ids.length) return null;
  const spec = PL.getPlatform(doc.platform);
  const table = (spec && spec.controls) || {};
  return {
    count: ids.length,
    ids: ids,
    risky: ids.filter(function (id) { return table[id] && table[id].safety === 'RISKY'; })
  };
}

// ── status：spool 里还剩什么 + 回执到哪一步 ────────────────────
function cmdStatus(args) {
  const dir = SP.spoolDir(args['spool-dir']);
  const rdir = SP.receiptsDir();
  const pending = SP.listPending(dir);
  const receipts = SP.listReceipts(rdir, 10);
  for (const p of pending) {
    p.controls = p.broken ? null : pendingControls(p.file);
  }

  if (args.json) {
    process.stdout.write(JSON.stringify({
      ok: true,
      spoolDir: dir,
      receiptsDir: rdir,
      pending: pending,
      receipts: receipts
    }, null, 2) + '\n');
    return 0;
  }

  console.log('[pubkit] spool 目录：' + dir);
  if (pending.length === 0) {
    console.log('[pubkit] 待投递稿件：0 篇（spool 里没有 .json）');
  } else {
    console.log('[pubkit] 待投递稿件 ' + pending.length + ' 篇：');
    for (const p of pending) {
      if (p.broken) {
        console.log('  · ' + p.name + '  （坏 JSON：宿主会忽略，等下一轮轮转）');
        continue;
      }
      console.log('  · ' + (p.id || p.name) + '  平台 ' + (p.platform || '?') +
        '  标题《' + (p.title || '（无）') + '》' +
        (p.createdAt ? '  ' + p.createdAt : '') +
        '  图片 ' + p.images + ' 张' +
        '  ' + p.bytes + ' 字节');
      if (p.controls) {
        console.log('      辅助控件 ' + p.controls.count + ' 项（' + p.controls.ids.join('、') + '）'
          + (p.controls.risky.length
            ? '，其中 ' + p.controls.risky.join('、') + ' 要你在预览卡上二次确认'
            : ''));
      }
    }
  }

  console.log('[pubkit] 回执目录：' + rdir);
  if (receipts.length === 0) {
    console.log('[pubkit] 最近回执：（无）');
  } else {
    console.log('[pubkit] 最近回执：');
    for (const r of receipts) {
      console.log('  · ' + r.id + '  ' + (r.state || '?') +
        (r.detail ? '  ' + r.detail : '') +
        (r.at ? '  ' + r.at : ''));
    }
  }
  console.log('[pubkit] 提示：acked = 插件已受理并开页；injected = 正文真的填进去了。');
  console.log('[pubkit] 提示：辅助控件**带上没带上**在这里看；**填上没填上**要等回执带 controls 字段。');
  return 0;
}

// ── doctor：能不能投递（只读检查，不改注册）────────────────────
function cmdDoctor(args) {
  const dir = SP.spoolDir(args['spool-dir']);
  const rdir = SP.receiptsDir();
  const spool = SP.checkSpoolDir(dir);
  const host = SP.checkHost();
  const receiptsExists = (function () {
    try { fs.accessSync(rdir); return true; } catch (e) { return false; }
  })();

  const problems = [];
  if (spool.exists && !spool.writable) problems.push('spool 目录不可写');
  if (!host.ok) problems.push('native messaging 宿主未注册');

  if (args.json) {
    process.stdout.write(JSON.stringify({
      ok: problems.length === 0,
      spool: spool,
      receipts: { path: rdir, exists: receiptsExists },
      host: host,
      problems: problems
    }, null, 2) + '\n');
    return problems.length ? 1 : 0;
  }

  console.log('[pubkit] doctor');
  console.log('  · spool 目录 ' + dir + '：' +
    (!spool.exists ? '不存在（publish 时会自动创建）' : (spool.writable ? '存在且可写' : '不可写')));
  if (spool.note && spool.exists) console.log('      ' + spool.note);
  console.log('  · 回执目录 ' + rdir + '：' + (receiptsExists ? '存在' : '不存在（宿主首次转发后创建）'));

  if (host.browsers.length === 0) {
    console.log('  · 本机浏览器：未检测到 Chromium 系浏览器');
  } else {
    console.log('  · 本机浏览器：');
    for (const b of host.browsers) {
      console.log('      ' + b.id + '（' + b.label + '）' +
        (b.hostRegistered ? '  宿主已注册' : '  宿主未注册') +
        (b.extensionPath ? '  扩展已检测到' : '  未检测到扩展'));
    }
  }
  console.log('  · native messaging 宿主：' +
    (host.ok ? ('已注册（' + host.registered.join(' / ') + '）') : '未注册（走网页一键入口也能送稿）'));
  if (!host.ok) {
    console.log('      注册命令：bash agent/register.sh --extension-id <扩展 ID>（注册后重启浏览器）');
  }
  if (problems.length) {
    console.log('[pubkit] 未就绪：' + problems.length + ' 项待处理（' + problems.join('、') + '）');
    return 1;
  }
  console.log('[pubkit] 一切就绪。');
  return 0;
}

function usage() {
  console.log([
    'PubKit CLI —— 发布编排（不生成排版，接受任意自包含 HTML；注入交给浏览器插件）',
    '',
    '  node cli.js publish <file.html> --platform wechat|xhs|x [--title T] [--tags a,b]',
    '                      [--cover <path|url>] [--spool-dir DIR] [--browser <id>]',
    '                      [--set 控件id=值]… [--confirm-risky 控件id]… [--json]',
    '  node cli.js publish --spec spec.json --platform xhs [--json]',
    '  node cli.js controls --platform xhs      # 这个平台能配哪些辅助控件',
    '  node cli.js status [--spool-dir DIR] [--json]',
    '  node cli.js doctor [--spool-dir DIR] [--json]',
    '',
    'publish：把文章页（或 spec）组装成 spool v2 稿件并原子写入 spool。',
    '  · --platform  目标平台（wechat / xhs / x，别名也认：小红书、twitter…）',
    '  · --title     显式标题；不给就从 HTML 第一个 <h1>/<h2> 取（X 没有标题字段）',
    '  · --tags      话题标签，逗号分隔（带不带 # 都行）',
    '  · --cover     封面（本地路径或 http(s) URL）',
    '  · --browser   定向到某个浏览器（chrome / arc / edge / brave / chromium / zigzag / ego）',
    '  · --spool-dir spool 目录（默认 ~/.pubkit/spool，可用 PUBKIT_SPOOL_DIR 覆盖）',
    '  · --set       **可重复**：设一个辅助控件，--set schedule=2026-11-20T20:00:00+08:00。',
    '               键必须是该平台控件表里的 id（node cli.js controls --platform xhs 查）；',
    '               同键两次后者赢；按**第一个** = 切，所以值里可以含 =',
    '  · --confirm-risky  **可重复**：确认一个 RISKY 控件（定时发布 / 改分发面）的后果。',
    '               它不写进 payload，也**不能代替**插件预览卡上那次勾选',
    '  spec 形态：{ "platform": "xhs", "title": "…", "html": "…或 file": "…",',
    '               "cover": "…", "images": […], "tags": […],',
    '               "controls": { "schedule": {"kind":"datetime","value":"…"} } }',
    '',
    'controls：列出某个平台的全部辅助控件（id / kind / safety / impl / warn / evidence）。',
    '  这是 Agent 不读六份 DOM 分析文档就知道「能设什么、设了会怎样」的唯一入口。',
    '',
    'status：spool 里还剩哪些稿子在等 + 最近回执（acked / injected）。',
    'doctor：宿主注册没、spool 能不能写、回执目录在不在（只读检查，不改注册）。',
    '  退出码 0 = 一切就绪；1 = 有待处理项（宿主未注册 / spool 不可写）。',
    '',
    '**未知旗标一律拒绝（退出码 1）**，不再静默丢进位置参数——以前',
    '`publish out.html --schedual 20:00` 会照常投出去，而用户以为定时设上了。',
    '',
    '三个平台都**只填不发**：插件把标题/正文/图片/话题填进发布页就停，',
    '发布永远由你自己点。公众号那篇还会自动存一次草稿。',
  ].join('\n'));
  return 0;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (args.help || !cmd) return usage();
  checkFlagsForCmd(cmd, args);
  if (cmd === 'publish') return cmdPublish(args);
  if (cmd === 'controls') return cmdControls(args);
  if (cmd === 'status') return cmdStatus(args);
  if (cmd === 'doctor') return cmdDoctor(args);
  fail('未知命令 "' + cmd + '"，用 --help 看用法');
  return 1;
}

if (require.main === module) {
  const code = main();
  if (typeof code === 'number' && code !== 0) process.exitCode = code;
}

module.exports = { main, parseArgs };
