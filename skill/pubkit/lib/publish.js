// 稿件组装：把一份 HTML（或一份 spec）变成 **spool v2 稿件**。
//
// 为什么用本 skill 内的 shared/push.js 而不是另写一份：
//   · spool v2 的字段、图片落盘（dataURL → <spool>/assets/<id>/<n>.<ext>）、
//     正文边界（<!--pv-body-->）、原子写（.tmp → rename）全都在
//     `skill/pubkit/lib/shared/push.js` 里，那是 PubKit 的**唯一一份**实现
//     （与 mpdesign 的 外部排版层/lib/push.js 同源，合并后手动同步）；
//   · 本 skill（PubKit 发布编排）**不重复实现排版，也不重复实现 spool 写入**：
//     它只做「按平台把元数据（platform/title/cover/tags/images）组装成 payload」；
//   · PubKit 自包含：不 require 任何外部 skill / 目录；mpdesign 是可选上游。
//
// 于是这里的做法是：**用 push.js 做图片/资产/正文处理，再按平台覆盖元数据字段**。
// 字段序与 docs/PUBKIT_PROTOCOL.md 第二节逐字一致。
//
// 三条硬约束（继承自 push.js，不在这里另立一套）：
//   1. 传输层零 Base64（图片解码落盘，html 里改写成绝对路径）。
//   2. 纯函数：buildPublishPayload 不碰文件系统，只返回 {payload, files}。
//   3. 超限不静默截断——上限是平台规则，Skill 侧只**核对并提示**，
//      截不截断由插件侧 composeText 决定（它也只上报不截断）。
'use strict';

const path = require('path');

// 复用本 skill 的共享实现（相对 require，不复制粘贴）。
const P = require('./shared/push.js');
const B = require('./shared/browsers.js');
const PL = require('./platforms.js');

// v2 payload 的固定值（与 push.js 一致）。
const PAYLOAD_VERSION = P.PAYLOAD_VERSION;

// Phase 2a 允许进 payload 的 kind 域（设计 §2.2 的类型列）。
// 与插件那份 `PAYLOAD_KINDS`（plugin/background/platform-adapters.js）同域，
// 由 tests/t_pubkit_skill.js 跨文件锁死——两边各自加一个 kind 就会红。
// text / number / menu 与 '—' 都**进不了 payload**：前者没有证据（§8.1），
// '—' 是「没有值类型可言」（文件输入还是弹层未定）。
const PAYLOAD_KINDS = ['toggle', 'select', 'datetime'];

// 带偏移的 ISO-8601（设计 §2.2：datetime 的 value 必须带时区偏移）。
// 不收空格分隔的 "2026-11-20 20:00" 与不带偏移的 "2026-11-20T20:00:00"——
// 后者要按某个本地时区解释，而定时发布的后果是「内容在未来自动发出」，
// 猜错一个时区等于把发布时刻挪几个小时。宁可在命令行上就拦住。
const ISO_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

// 平台归一：缺省 wechat；未知平台抛错（Agent 侧要立刻知道写错了什么）。
//
// 未知平台**不静默降级成 wechat**——降级会把稿件投到错误的平台，
// 而用户以为他指定过了。
function resolvePlatform(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 'wechat';
  const id = PL.normalizePlatform(value);
  if (!id) {
    throw new Error('platform 只支持 ' + PL.supportedPlatformIds().join(' / ')
      + '（收到 "' + value + '"）');
  }
  return id;
}

// 标题：显式标题 → HTML 首个 <h1>/<h2>。
//
// **X 例外**：X 没有独立标题字段（平台表 titleLimit = 0），插件侧 composeText
// 只把「显式标题」折进正文首行，不走标题推导链（推导出来的标题就是正文首句，
// 折进去等于把第一段在原位重复一遍）。所以这里对 X 只认显式标题。
//
// 其余两个平台必须有标题：取不到就报错，不投一篇没标题的稿
// （与 push.js 的老约定一致）。
function resolveTitle(platform, html, explicit) {
  const explicitTitle = (typeof explicit === 'string') ? explicit.trim() : '';
  const spec = PL.getPlatform(platform);
  if (spec && spec.titleLimit === 0) return explicitTitle;
  const title = explicitTitle || P.firstTitleFromHtml(html);
  if (!title) {
    throw new Error('取不到文章标题：正文里没有 <h1> 或 <h2>，也没有显式指定标题（--title）');
  }
  return title;
}

// 封面：{path}（绝对路径）或 {url}（http/https）或 null。
// 相对路径按当前工作目录解析成绝对路径——插件侧只认绝对路径。
function normalizeCover(cover) {
  if (cover === undefined || cover === null) return null;
  const s = String(cover).trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return { url: s };
  return { path: path.resolve(s) };
}

// 话题标签：数组或逗号分隔串 → 去掉 '#'、去空、去重（保持出现序）。
//
// 不带 '#'：插件侧 fill-rules 的 extractTags 返回的也是**不带 #** 的 token，
// 两边形状一致，composeText 才会在正文里补成 #token。
function normalizeTags(tags) {
  let list = [];
  if (Array.isArray(tags)) list = tags;
  else if (typeof tags === 'string') list = tags.split(',');
  const out = [];
  for (const raw of list) {
    const t = String(raw === undefined || raw === null ? '' : raw).trim().replace(/^#+/, '').trim();
    if (!t) continue;
    if (out.indexOf(t) === -1) out.push(t);
  }
  return out;
}

// 图片条目归一：'https://…' → {url}，其余 → {path}（绝对路径）。
function normalizeImage(item) {
  if (!item) return null;
  if (typeof item === 'object') {
    if (item.url) return { url: String(item.url) };
    if (item.path) return { path: path.resolve(String(item.path)) };
    return null;
  }
  const s = String(item).trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return { url: s };
  return { path: path.resolve(s) };
}

// 图片清单合并：push 抽出来的（正文里的图）+ 调用方显式给的。
// 去重按整个条目（同一张图既在正文里又被显式列一次，只留一条）。
function mergeImages(derived, extra) {
  const out = [];
  const seen = new Set();
  const add = function (im) {
    const key = JSON.stringify(im);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(im);
  };
  (derived || []).forEach(add);
  (extra || []).forEach(function (raw) {
    const im = normalizeImage(raw);
    if (im) add(im);
  });
  return out;
}

// 用 push.js 做「HTML → 正文 + 资产 + images」。
//
// push.js 的平台白名单是 wechat/xhs（那是公众号排版线在管的**旧**技能，
// 本 skill 不去改它——改了就动到 mpdesign 那条线）。这里一律用 'wechat'
// 走它的资产流水线，**平台字段在后面按目标平台覆盖**。
//
// 唯一一处需要绕开的是「取不到标题就报错」：X 平台没有标题字段，
// 标题为空是合法的。绕法是先用占位标题过一遍资产处理，之后把 payload.title
// 清回 ''（占位标题不会进 html，也不会进 images）。
const TITLE_PLACEHOLDER = '__pubkit_no_title__';

function buildViaPush(html, o) {
  try {
    return P.buildPushPayload(html, {
      platform: 'wechat',
      targetBrowser: o.targetBrowser,
      spoolDir: o.spoolDir,
      id: o.id,
      now: o.now,
      title: o.title || undefined
    });
  } catch (e) {
    if (!/取不到文章标题/.test(String(e && e.message))) throw e;
    const r = P.buildPushPayload(html, {
      platform: 'wechat',
      targetBrowser: o.targetBrowser,
      spoolDir: o.spoolDir,
      id: o.id,
      now: o.now,
      title: TITLE_PLACEHOLDER
    });
    r.payload.title = '';
    return r;
  }
}

// 控件信封（协议 §二 的 controls 字段）：{ [控件id]: {kind, value} }。
//
// 这一层**不做内容校验**——协议把「这个平台认不认这个 id / kind 与 value 匹不匹配」
// 判给插件侧的 normalizeControls（plugin/background/platform-adapters.js）与 CLI 的
// resolveControls（设计 docs/CONTROLS_ENVELOPE.md §6.3：硬错误在 CLI、软失败在内容脚本）。
// 这里只做落盘决策：**空值时整个键不出现**，与 targetBrowser 完全同一个先例
// （设计 §2.3）。于是不带控件的稿件 Object.keys(payload) 与今天逐字相同，
// t_pubkit_skill.js 的字段序断言不用改一个字。
//
// 但**形状错了要报错，不静默丢**：传进来一个字符串 / 数组意味着调用方把 controls
// 当成了别的东西，那篇稿件的控件配置会整批消失，而用户以为设上了。
function normalizeControlsOpt(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('controls 必须是 { 控件id: {kind, value} } 的映射（收到 '
      + (Array.isArray(raw) ? '数组' : typeof raw) + '）');
  }
  return Object.keys(raw).length ? raw : null;
}

// 组装一份 spool v2 稿件。
//
// opts:
//   platform      —— 'wechat'（默认） / 'xhs' / 'x'（别名也认）。**优先级**：
//                    旗标（= CLI `pick()` 的结果，已含 spec.platform）>
//                    产物页 <head> 里 <meta name="pubkit-platform"> 的声明 >
//                    缺省 wechat。
//                    后两者都缺省才落 wechat；meta 里写了非法平台由 resolvePlatform
//                    报错（不静默降级——降级等于把小红书稿投到公众号）。
//
//                    ★ spec 层不在本函数里 ★：`opts.spec` **从来没有被读过**。
//                    「spec.platform」只存在于 CLI 的 pick()——它在调本函数之前
//                    就把 spec.platform 折进了 opts.platform。所以直接调这个库的
//                    人按「旗标 > spec.platform > meta」写预期会出错：坏 spec 值
//                    会被 meta 静默盖掉、不报错。要 spec 层请走 CLI。
//   title         —— 显式标题；不传从 HTML 首个 <h1>/<h2> 取（X 例外，见 resolveTitle）
//   html          —— 文章页 HTML（默认取 opts.html）
//   cover         —— 封面（路径或 http(s) URL）
//   tags          —— 话题标签（数组或 'a,b'）
//   images        —— 额外的图片清单（与正文里抽出来的合并）
//   targetBrowser —— 浏览器 slug；不传 = 任意浏览器
//   controls      —— 辅助控件 { [控件id]: {kind, value} }；空 = 整个键不出现
//   spoolDir      —— spool 目录；不传用 push.js 的 defaultSpoolDir()
//   id / now      —— 测试用的注入点（生成稿件 id 与 createdAt）
//
// 返回 {payload, files}：
//   payload —— v2 稿件本体
//   files   —— 落盘清单 [{path, buffer}]，**资产在前、spool JSON 在最后**
function buildPublishPayload(html, opts) {
  opts = opts || {};
  // 平台来源：旗标（CLI pick() 的结果，已含 spec.platform）> 产物页自己声明的
  // meta > wechat 缺省。**本函数不读 opts.spec**——spec 层在 CLI 的 pick() 里，
  // 它已经把 spec.platform 折进 opts.platform 了。
  // 读 meta 复用 push.js 的 readPlatformFromHtml（唯一一份 HTML 解析实现）。
  const platform = resolvePlatform(opts.platform || P.readPlatformFromHtml(html));
  // spool 目录一律解析成绝对路径：payload.images 里的 {path} 是**本地绝对路径**
  // （插件按 file:// 直取），相对路径定位不到。
  const spoolDir = path.resolve(opts.spoolDir || P.defaultSpoolDir());
  const targetBrowser = B.normalizeTargetBrowser(opts.targetBrowser);
  const controls = normalizeControlsOpt(opts.controls);
  const id = opts.id || P.makeId(opts.now);
  const title = resolveTitle(platform, html, opts.title);

  // 正文 / 资产 / images：复用 push.js。
  const built = buildViaPush(html, {
    spoolDir: spoolDir,
    id: id,
    now: opts.now,
    targetBrowser: targetBrowser,
    title: title
  });

  const payload = {
    version: PAYLOAD_VERSION,
    platform: platform,
    // targetBrowser 是可选字段，不传时**整个键不出现**（旧稿件必须继续兼容）。
    // 键位留在协议文档的序里（version / platform / targetBrowser / id / …）。
    targetBrowser: targetBrowser || undefined,
    id: id,
    title: title,
    html: built.payload.html,
    cover: normalizeCover(opts.cover),
    images: mergeImages(built.payload.images, opts.images),
    tags: normalizeTags(opts.tags),
    // controls 同上：空值时整个键不出现。键位在 tags 之后、createdAt 之前——
    // createdAt 在这份协议里一直扮演收尾字段，可选扩展挂在它之前，收尾地位才保得住
    // （设计 §2.3）。带了控件时期望序变成 …,tags,controls,createdAt。
    controls: controls || undefined,
    createdAt: built.payload.createdAt
  };
  if (!targetBrowser) delete payload.targetBrowser;
  if (!controls) delete payload.controls;

  // 文件名按协议：<id>-<platform>.json。push.js 产出的是 <id>-wechat.json，
  // 这里换成目标平台的名字（资产文件与顺序原样保留）。
  const files = built.files.slice(0, Math.max(0, built.files.length - 1));
  files.push({
    path: path.join(spoolDir, id + '-' + platform + '.json'),
    buffer: Buffer.from(JSON.stringify(payload, null, 2), 'utf8')
  });

  return { payload: payload, files: files };
}

// 落盘：复用 push.js 的 writeFiles（资产先写、spool JSON 走 .tmp → rename）。
function writePublishFiles(files) {
  return P.writeFiles(files);
}

// ── 控件预检（设计 docs/CONTROLS_ENVELOPE.md §6.3 的 checkControls）──────
//
// CLI 侧的三件硬错误全在这里判：平台认不认这个控件 id、kind 与值形状匹不匹配、
// RISKY 控件缺没缺确认。返回 {controls, errors, notes, warnings}：
//   controls —— 通过了校验的 { [id]: {kind, value} }（空 = 整个键不出现）
//   errors   —— 硬错误，CLI 逐条打印后退出码 1
//   notes    —— 软提示，与 checkLimits 的返回并列进 publish 的 notes
//   warnings —— 旗标级提醒（走 stderr）：不阻断，但不说就是静默
//
// **分工**：硬错误在 CLI、软失败在内容脚本（§6.3）。CLI 能判的都是「查表就知道」
// 的三样；「填上没填上」只有内容脚本知道，那边一律进 notes、不动 ok（§6.1：
// 控件失败永不升级为稿件失败——正文没进去这篇稿才废了，定时没设上它还能发）。
//
// opts:
//   setList      —— [{key, value}]，来自可重复的 --set key=value
//   specControls —— spec JSON 里的 controls 映射（--set 覆盖同 id 的 value）
//   confirmList  —— [控件id]，来自可重复的 --confirm-risky
function resolveControls(platform, opts) {
  opts = opts || {};
  const spec = PL.getPlatform(platform);
  const table = (spec && spec.controls) || {};
  const label = spec ? spec.label : String(platform);
  const errors = [];
  const notes = [];
  const warnings = [];

  // 合并顺序：spec 打底，--set 覆盖同 id 的 value（**合并而非整体替换**——
  // Agent 常常只想在 spec 基础上改一个，设计 §5.3）。同键两次 --set，后者赢，
  // 但赢的那一项留在原来的位置上（键序不因重复而抖动）。
  const wanted = [];
  const at = {};
  const want = function (id, raw, fromFlag, declaredKind) {
    if (Object.prototype.hasOwnProperty.call(at, id)) {
      const w = wanted[at[id]];
      w.raw = raw;
      w.fromFlag = fromFlag;
      w.declaredKind = declaredKind;
      return;
    }
    at[id] = wanted.length;
    wanted.push({ id: id, raw: raw, fromFlag: fromFlag, declaredKind: declaredKind });
  };

  const specCtl = opts.specControls;
  if (specCtl !== undefined && specCtl !== null) {
    if (typeof specCtl !== 'object' || Array.isArray(specCtl)) {
      errors.push('spec 里的 controls 必须是 { 控件id: {kind, value} } 的映射（收到 '
        + (Array.isArray(specCtl) ? '数组' : typeof specCtl) + '）');
    } else {
      for (const id of Object.keys(specCtl)) {
        const entry = specCtl[id];
        // spec 侧的条目形状照插件那份 normalizeControls 逐字 mirror：非法就报错，
        // 不静默丢。静默丢的表现是「用户以为定时设上了，而插件从来没收到过它」。
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          errors.push('spec 里控件 ' + id + ' 的条目必须是 {kind, value} 对象（收到 '
            + (Array.isArray(entry) ? '数组' : typeof entry) + '）');
          continue;
        }
        const extra = Object.keys(entry).filter(function (k) { return k !== 'kind' && k !== 'value'; });
        if (extra.length) {
          errors.push('控件 ' + id + ' 的条目只允许 kind / value 两个字段（收到 ' + extra[0]
            + '）。safety 以平台表为权威、confirm 是预览卡上的显式勾选，两者都不进 payload'
            + '（docs/CONTROLS_ENVELOPE.md §2.2 / §4.2）');
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(entry, 'kind')) {
          errors.push('控件 ' + id + ' 缺 kind 字段（合法值：' + PAYLOAD_KINDS.join(' / ') + '）');
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(entry, 'value')) {
          errors.push('控件 ' + id + ' 缺 value 字段');
          continue;
        }
        want(id, entry.value, false, entry.kind);
      }
    }
  }
  for (const item of (opts.setList || [])) want(String(item.key), item.value, true, null);

  const controls = {};
  for (const w of wanted) {
    const d = table[w.id];
    if (!d) {
      // 「控件id.confirm」是非法键：确认必须是**另一个动作**，否则 Agent 会在设值的
      // 同时顺手确认，那道「读过后果」的门就没了（设计 §5.1）。
      if (/\.confirm$/.test(w.id)) errors.push(confirmKeyError(w.id, table, label));
      else errors.push(unsupportedControlError(w.id, label, table));
      continue;
    }
    // 平台表是 kind 的权威：声明与表不一致时按表归一，并说一句（设计 §3.1）。
    if (w.declaredKind && w.declaredKind !== d.kind) {
      notes.push('控件 ' + w.id + ' 的 kind 声明是 ' + w.declaredKind + '，按平台表归一并成 '
        + d.kind + '（表是权威，docs/CONTROLS_ENVELOPE.md §3.1）');
    }
    if (PAYLOAD_KINDS.indexOf(d.kind) < 0) {
      errors.push('控件 ' + w.id + ' 的 kind 是 "' + d.kind + '"，Phase 2a 不能进 payload'
        + '（只有 ' + PAYLOAD_KINDS.join(' / ') + ' 能进，见 docs/CONTROLS_ENVELOPE.md §2.2）'
        + (d.safety === 'UNKNOWN'
          ? '；它的安全级是 UNKNOWN——语义未定的控件插件永不自动碰（§3.3 / §6.2 的 refused_unknown）'
          : '')
        + (d.warn ? '；' + d.warn : ''));
      continue;
    }
    const v = coerceControlValue(w, d);
    if (v.error) { errors.push(v.error); continue; }
    controls[w.id] = { kind: d.kind, value: v.value };
  }

  // RISKY 闸（设计 §4.2 的门①）：payload 里要出现 RISKY 控件而没有对应的
  // --confirm-risky → 退出码 1，消息逐字列出控件 id、后果（取自表的 warn）和该加什么。
  // 它**不写进 payload**，全部工作就是「让 Agent 在发出这篇稿件之前把后果读一遍」。
  const confirm = opts.confirmList || [];
  const unconfirmed = wanted.filter(function (w) {
    return table[w.id] && table[w.id].safety === 'RISKY' && confirm.indexOf(w.id) < 0;
  });
  if (unconfirmed.length) {
    const lines = unconfirmed.map(function (w) {
      const d = table[w.id];
      return '  · ' + w.id + '（' + d.kind + '）→ '
        + describeValue(Object.prototype.hasOwnProperty.call(controls, w.id) ? controls[w.id].value : w.raw)
        + (d.warn ? '\n      后果：' + d.warn : '');
    });
    errors.push('这篇稿件要设 ' + unconfirmed.length + ' 项会让内容在未来自动发出 / 改分发面的控件，'
      + '得先确认后果：\n' + lines.join('\n')
      + '\n  确认请加 ' + unconfirmed.map(function (w) { return '--confirm-risky ' + w.id; }).join(' ')
      + '\n  **这只是三道门里的第一道**：插件预览卡上还有一次显式勾选，那一道才是承重墙，'
      + 'CLI 闸过了不等于确认完成（docs/CONTROLS_ENVELOPE.md §4.2）');
  }

  // --confirm-risky 给了非 RISKY（或根本不是）控件 id：**警告，不报错**。
  // 选警告而不选报错的三条理由：
  //   ① 这个旗标的全部工作是「把后果读一遍」，它**不是**授权动作——授权在预览卡
  //      那次勾选上（设计 §4.2：面板闸才是承重墙）。给一道不承重的闸加硬失败，
  //      等于让 CLI 闸承担它不该有的权威。
  //   ② 报错会打断「批量确认」的用法：一个脚本对着一篇稿把该平台的 RISKY 控件
  //      全列一遍，平台一改表（某控件从 RISKY 降成 CONFIG）整条命令就红，
  //      而那一篇稿其实没有任何需要确认的东西。
  //   ③ 反向（该报的不报）才是危险方向，那个方向已经由上面的硬错误守住了。
  for (const id of confirm) {
    const d = table[id];
    if (!d) {
      warnings.push('--confirm-risky ' + id + '：' + id + ' 不在' + label
        + '的支持清单里，这项确认没有对应对象。这个平台能配什么：'
        + 'node cli.js controls --platform ' + (spec ? spec.id : '<id>'));
      continue;
    }
    if (d.safety !== 'RISKY') {
      warnings.push('--confirm-risky ' + id + '：' + id + ' 的安全级是 ' + d.safety
        + '，不需要确认（只有会让内容在未来自动发出 / 改分发面的 RISKY 控件才要）');
    }
  }

  const ids = Object.keys(controls);
  if (ids.length) {
    // 协议 §二 明确记着的兼容缺口：旧插件会静默忽略 controls，这里先把话说在前面。
    notes.push('控件配置需要较新的 PubKit 扩展，旧版扩展会忽略它们'
      + '（协议 §二：这是本协议唯一无法关闭的兼容缺口，兜它的只有文档与升级）');
    const notImpl = ids.filter(function (id) { return table[id] && table[id].impl !== true; });
    if (notImpl.length === ids.length) {
      notes.push(ids.length + ' 项辅助控件全部尚未接入（Phase 2a 是编目阶段：已声明、未接线），'
        + '插件会逐条记「已编目未接入」的 note，不会自动填（设计 §6.2 的 not_implemented）');
    }
    if (ids.some(function (id) { return table[id] && table[id].safety === 'RISKY'; })) {
      notes.push('RISKY 控件已在命令行确认，但填入前还需要你在插件预览卡上勾选——'
        + '面板那道闸才是承重墙，命令行这一道只是提前响（docs/CONTROLS_ENVELOPE.md §4.2）');
    }
  }

  return { controls: controls, errors: errors, notes: notes, warnings: warnings };
}

// 「平台不支持这个控件」的文案。与插件侧 §6.2 的 `unsupported` 态**逐字同头**——
// 设计 §6.2 要求两边锁同一个字符串常量，所以前缀一个字都不要动。
function unsupportedControlError(id, label, table) {
  const ids = Object.keys(table);
  return '控件 ' + id + ' 不在' + label + '的支持清单里（当前支持：' + ids.join(' / ') + '）'
    + '。能配什么先看 node cli.js controls --platform <wechat|xhs|x>';
}

// `--set schedule.confirm=true` 的专用错误：确认不是控件的值，是另一个动作。
function confirmKeyError(key, table, label) {
  const base = key.replace(/\.confirm$/, '');
  const d = table[base];
  return '控件键 "' + key + '" 不合法：确认不是控件的值，是另一个动作。'
    + '请拆成两步——先 --set ' + base + '=<值>，再 --confirm-risky ' + base
    + (d
      ? '（' + base + ' 的安全级是 ' + d.safety
        + (d.safety === 'RISKY' ? '，会让内容在未来自动发出 / 改分发面' : '') + '）'
      : '（不过 ' + base + ' 也不在' + label + '的支持清单里，先用 node cli.js controls 查）')
    + '。docs/CONTROLS_ENVELOPE.md §5.1：允许 "' + key + '" 的话，Agent 会在设值的同时'
    + '顺手确认，那道「读过后果」的门就没了';
}

// 值按 kind 归一/校验。--set 来的值一律是字符串，要按 kind 收窄成真类型；
// spec 来的值已经是 JS 值，只核对类型（与插件 normalizeControls 同一个判据）。
function coerceControlValue(w, d) {
  const id = w.id;
  if (d.kind === 'toggle') {
    if (!w.fromFlag) {
      if (typeof w.raw === 'boolean') return { value: w.raw };
      return { error: typeMismatch(id, 'toggle', 'boolean', w.raw) };
    }
    const s = String(w.raw).trim().toLowerCase();
    if (s === 'true') return { value: true };
    if (s === 'false') return { value: false };
    return { error: '控件 ' + id + ' 是 toggle，--set 的值只认 true / false（收到 "' + w.raw + '"）。'
      + '不认 1 / 0 / yes / no：payload 里必须是真布尔，猜错一个开关比报错更糟' };
  }
  if (d.kind === 'select') {
    if (!w.fromFlag && typeof w.raw !== 'string') return { error: typeMismatch(id, 'select', 'string', w.raw) };
    // select 的 value 是**选项文案**，不是 option 的 value 属性（设计 §2.2）：
    // 平台的下拉 value 是内部 id（小红书的添加地点还是远程搜索动态生成的），
    // 文案才是用户与 Agent 都能稳定指代的东西。所以这里没法校验「选项存不存在」
    // ——那是内容脚本回读的事（选中后 Select 显示这个文案）。
    const s = String(w.raw).trim();
    if (!s) {
      return { error: '控件 ' + id + ' 是 select，值不能为空——它要的是**选项文案**'
        + '（用户在发布页上看到的那个字符串，例如「仅粉丝可评论」），不是 option 的 value 属性' };
    }
    return { value: s };
  }
  // datetime
  if (!w.fromFlag && typeof w.raw !== 'string') return { error: typeMismatch(id, 'datetime', 'string', w.raw) };
  const s = String(w.raw).trim();
  if (!ISO_OFFSET.test(s) || isNaN(Date.parse(s))) {
    return { error: '控件 ' + id + ' 是 datetime，值必须是带时区偏移的 ISO-8601'
      + '（例如 2026-11-20T20:00:00+08:00）。空格分隔的 "2026-11-20 20:00" 和不带偏移的'
      + ' "2026-11-20T20:00:00" 都不收：定时发布的后果是内容在未来自动发出，'
      + '按某个本地时区猜等于把发布时刻挪几个小时（收到 "' + w.raw + '"）' };
  }
  return { value: s };
}

function typeMismatch(id, kind, want, raw) {
  const got = Array.isArray(raw) ? 'array' : (raw === null ? 'null' : typeof raw);
  return '控件 ' + id + ' 的 value 类型与 kind 不符：kind 是 ' + kind + '，value 必须是 '
    + want + '（收到 ' + got + '）';
}

function describeValue(v) {
  return typeof v === 'string' ? '"' + v + '"' : String(v);
}

// 平台上限核对（只提示，不截断）。
//
// 超限在插件侧也只上报不截断（composeText 的 overLimit）——两边口径一致：
// 静默截断会让用户以为全文发出去了。
function checkLimits(platform, payload) {
  const spec = PL.getPlatform(platform);
  if (!spec) return [];
  const notes = [];
  const title = String(payload.title || '');
  if (spec.titleLimit != null && spec.titleLimit > 0 && title.length > spec.titleLimit) {
    notes.push('标题超出' + spec.label + '上限：当前 ' + title.length + ' 字 / 上限 '
      + spec.titleLimit + ' 字（未自动截断，请手动精简）');
  }
  const images = Array.isArray(payload.images) ? payload.images.length : 0;
  if (spec.imageLimit != null && images > spec.imageLimit) {
    notes.push('图片超出' + spec.label + '上限：当前 ' + images + ' 张 / 上限 '
      + spec.imageLimit + ' 张（未自动截断，请手动精简）');
  }
  if (spec.textLimit != null) {
    // 正文长度按纯文本估（html 原文长度不等于平台看到的字数，
    // 精确的正文组装在插件侧 composeText 做）。
    const plain = String(payload.html || '').replace(/<[^>]*>/g, '').trim();
    if (plain.length > spec.textLimit) {
      notes.push('正文超出' + spec.label + '上限：约 ' + plain.length + ' 字 / 上限 '
        + spec.textLimit + ' 字（未自动截断，请手动精简）');
    }
  }
  return notes;
}

module.exports = {
  PAYLOAD_VERSION: PAYLOAD_VERSION,
  PAYLOAD_KINDS: PAYLOAD_KINDS,
  buildPublishPayload: buildPublishPayload,
  writePublishFiles: writePublishFiles,
  resolvePlatform: resolvePlatform,
  resolveTitle: resolveTitle,
  normalizeCover: normalizeCover,
  normalizeTags: normalizeTags,
  normalizeImage: normalizeImage,
  normalizeControlsOpt: normalizeControlsOpt,
  mergeImages: mergeImages,
  checkLimits: checkLimits,
  resolveControls: resolveControls
};
