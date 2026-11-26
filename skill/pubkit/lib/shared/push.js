// 共享层：PubKit 的 spool 投递实现（唯一实现）。
//
// 来源：外部排版层/lib/push.js，以 merge-base c08ff2e 为 base 做过
// PubKit 分支与 mpdesign 分支的三方合并。合并内容：
//   - PubKit 侧：PV_PLATFORM_META / readPlatformFromHtml / stripHead /
//     平台 meta 缺省与「x 请走 skill/pubkit publish」报错；
//   - mpdesign 侧：PV_TITLE_RE / PV_TITLE_STRIP_RE / pv-title 标题优先 /
//     extractBody 剥标题标记 / rewriteImages 的 path.sep→/ 归一。
//
// 本文件只依赖 ./browsers.js 与 Node 内置模块（fs/path/os/crypto）。
// 不要 require limits.js 或 layout 侧其它文件——PubKit 必须自包含。
//
// fork 后需手动同步：外部排版层/lib/push.js 与 mpdesign 工作树
// 的同名文件各自独立，改这里不会自动回灌，反之亦然。

// Agent → 宿主的稿件投递：把文章页变成 v2 spool 稿件。
//
// 这一层是 docs/PUBKIT_PROTOCOL.md 第二节的**唯一实现**。宿主
// （agent/native-host.mjs）扫 spool、按 payload.id 转发 draft；插件侧
// （plugin/background/fill-rules.js）按同一套字段算填充计划。两端逐字对齐，
// 改字段名或语义必须同时改协议文档。
//
// 三条硬约束：
//   1. **传输层零 Base64**。<img src> 与 background-image:url() 里的 dataURL
//      一律解码落盘到 <spool>/assets/<id>/<n>.<ext>，html 里改写为绝对路径。
//      两种来源都要扫——组件的图有的走 <img>、有的走背景图，只扫一种会漏整批图。
//   2. **纯函数**。buildPushPayload 不碰文件系统，只返回 {payload, files}；
//      落盘由调用方按清单执行（CLI 用 writeFiles 走「资产先写、spool JSON
//      先 .tmp 再 rename」的原子写约定）。
//   3. **不猜**。tags 恒为 []、cover 恒为 null——话题标签与封面的推导规则在
//      插件侧，Agent 侧预填会让两套规则漂移。
//
// 只用 Node 内置模块（fs / path / os / crypto），不引入任何依赖。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const B = require('./browsers.js');

// v2 payload 的固定值。
const PAYLOAD_VERSION = 2;
const SUPPORTED_PLATFORMS = ['wechat', 'xhs'];

// 文章页里正文区的标记。渲染层（render.js）按协议在正文两侧写这两个标记，
// push / check 都按它切正文——这是「产物页 → 稿件」之间唯一的正文边界。
const PV_BODY_START = '<!--pv-body-->';
const PV_BODY_END = '<!--/pv-body-->';

// 构建期写下的显式标题标记（assemble.mjs 把它写在正文边界之外 / 裸 body 最前面）。
// 取标题时它先于 <h1> 被认：h1 可能是多个 `display:block` 的 span，cleanText()
// 剥完标签后块级分行会丢，两句话直接黏在一起。标记是原样写下的，不受分行影响。
const PV_TITLE_RE = /<!--\s*pv-title\s*:([\s\S]*?)-->/i;
// 同一标记的「整条剥掉」版本（extractBody 用）。带 g，用后不需要复用 lastIndex。
const PV_TITLE_STRIP_RE = /<!--\s*pv-title\s*:[\s\S]*?-->/gi;

// 文章页 <head> 里声明目标平台的 meta。渲染层（render.js）按 doc.platform 写它，
// push / publish / bridge 读它——**下游读标记，不猜平台**。
// AI 生成小红书稿时忘了带 --platform，产物页自己说得清是哪一篇。
const PV_PLATFORM_META = 'pubkit-platform';

// mime → 扩展名。没在表里就从 mime 的子类型推，推不出来兜底 png。
const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/avif': 'avif',
};

// spool 目录：PUBKIT_SPOOL_DIR 优先，默认 ~/.pubkit/spool。
// 与 agent/native-host.mjs 的 SPOOL **同序同值**——两边不一致，Agent 写的
// 稿件宿主看不见，稿件就永远躺在 spool 里。
function defaultSpoolDir() {
  const env = process.env.PUBKIT_SPOOL_DIR;
  if (env && String(env).trim()) return String(env).trim();
  return path.join(os.homedir(), '.pubkit', 'spool');
}

// 稿件 id：本地时间 YYYYMMDD-HHMMSS + 4 位 hex。
// 宿主按 payload.id 登记「已转发未 ack」，ack 时据此删文件——所以 id 必须
// 非空且在同一篇稿件的整个生命周期里稳定。
function makeId(now) {
  const d = now ? new Date(now) : new Date();
  const p2 = function (n) { return String(n).padStart(2, '0'); };
  const stamp = String(d.getFullYear()) + p2(d.getMonth() + 1) + p2(d.getDate()) +
    '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
  return stamp + '-' + crypto.randomBytes(2).toString('hex');
}

// HTML 实体解码。只解常见几个 + 数字实体，单遍替换（&amp;lt; 不会被解两次）。
function decodeEntities(s) {
  return String(s).replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#x27);/g, function (m, g) {
    switch (g) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return ' ';
      case '#39': return "'";
      case '#x27': return "'";
      default: return m;
    }
  });
}

// 剥标签 + 解实体 + 压空白。用于标题与可见文本。
function cleanText(s) {
  let t = String(s == null ? '' : s).replace(/<[^>]*>/g, '');
  t = decodeEntities(t);
  return t.replace(/\s+/g, ' ').trim();
}

// 取标题：先认显式标记 `<!--pv-title:…-->`，没有才取第一个非空的 <h1>/<h2>
// （**文档序**，不是「先 h1 再 h2」）。
//
// 为什么标记优先（而不是直接看 h1）：h1 是块级分行的两个 span 时，
// cleanText() 剥标签会把行与行之间的分隔一起剥掉（「…Agent」「能拖能点…」
// 黏成一句）。构建期写下的标记保留了作者给的标点，是唯一确定性的来源。
//
// 规则仍与插件侧 fill-rules.js 的 firstTitleFromHtml 同款（h1/h2 文档序），
// 但**插件侧不需要同步这条标记逻辑**：payload 里已经带了正确的 title，
// 插件路径是 `given || firstTitleFromHtml(html)`（fill-rules.resolveFillPlan 与
// platform-adapters.deriveTitle 都以 payload.title 优先），给了值就用 given。
function firstTitleFromHtml(html) {
  const s = String(html || '');
  const tm = PV_TITLE_RE.exec(s);
  if (tm) {
    const marked = cleanText(tm[1]);
    if (marked) return marked;
  }
  const re = /<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const t = cleanText(m[2]);
    if (t) return t;
  }
  return '';
}

// 从一段「属性串」里取某个属性的值。
//
// 大小写与三种引号形态都要容忍：<meta> 由渲染层写，也可能来自人手改过的产物页，
// 模板生成时引号与大小写都不保证；只认 `name="…" content="…"` 一种形态会漏
// （漏了的表现是「push 认得、面板不认」，同一个产物页在两条入口上落到不同平台）。
function attrValueOf(attrs, key) {
  const re = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  const m = re.exec(String(attrs || ''));
  if (!m) return '';
  return m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : (m[3] || ''));
}

// 产物页声明的目标平台：<meta name="pubkit-platform" content="xhs">。
// 取不到（旧产物页 / 裸 HTML）返回**空串**，让调用方走各自的缺省。
//
// **这里不做合法性校验**：校验归 normalizePlatform（push）与 publish 的
// resolvePlatform。HTML 里写错平台时要得到「platform 只支持 wechat / xhs」
// 这种明确报错——在这里静默降级成缺省值，等于把一篇小红书稿投到公众号，
// 而用户以为他声明过了。
//
// 多个 meta 取**第一个**（文档序）：渲染层只写一个，多写一个是人手改过的，
// 先声明的那一个才是页面自己想表达的那个。
function readPlatformFromHtml(html) {
  const s = String(html == null ? '' : html);
  const metaRe = /<meta\b([^>]*)>/gi;
  let m;
  while ((m = metaRe.exec(s)) !== null) {
    const attrs = m[1];
    if (attrValueOf(attrs, 'name').trim().toLowerCase() !== PV_PLATFORM_META) continue;
    return attrValueOf(attrs, 'content').trim().toLowerCase();
  }
  return '';
}

// 切正文：文章页用 <!--pv-body--> 标记；不是文章页（裸 HTML）就整篇当正文。
//
// markedBody 只认标记、没标记返回 null（调用方要能区分「有正文边界」与
// 「整篇都是正文」）；extractBody 是投递用的版本，没有标记就整篇当正文。
function markedBody(html) {
  const m = /<!--\s*pv-body\s*-->([\s\S]*?)<!--\s*\/pv-body\s*-->/i.exec(String(html == null ? '' : html));
  return m ? m[1].trim() : null;
}

// 裸 HTML 的 <head> 剥离子。
//
// 为什么无标记分支不能整篇当正文：没有 <!--pv-body--> 时整篇都是正文，于是
// <head> 里的 <meta charset> / <meta name="pubkit-platform"> / <title> 一起被
// 投递出去——微信编辑器会把这些当正文内容渲染（charset 与 viewport 早就漏了，
// 2026-11 又多了平台 meta 这一个）。带标记的正常产物页不受影响：标记外的内容
// 从来不进稿件。
//
// 三条语义，改的时候别破（t_skill_push.js §4d 各有一条断言锁着）：
// ① **<meta> 一律不进稿件**，而且是全局摘除、不是只摘 <head> 里那一段。
//    <meta> 是 void 元素，正文里没有任何合法用途；全局摘才能让 <head> 没闭合的
//    病态输入也不把平台标记漏进稿件。只摘 meta、不碰 <title>：SVG 的 <title>
//    （tooltip）是合法正文内容。
// ② **<head> 里的 <style> 必须保留**。微信剥 <style> 与 link
//    （mpdesign 的微信排版边界文档 一·1），样式全靠插件侧 convertStylesToInline 内联
//    ——processHtmlInput() 第一件事就是 convertStylesToInline(rawHtml)，它靠
//    container.querySelectorAll('style') 收集样式再内联。把 head 里的 <style>
//    删掉，裸 HTML 作者的排版就**静默**消失：.lead 的字号颜色、p 的段距全丢，
//    且没有任何提示。title / link / base 仍然丢（它们不是样式输入）。
// ③ 判据是**「有没有配对的 </head>」**，不再是「有没有 <body>」：后者会让只有
//    <head> 的输入（无 <body>）连平台 meta 一起漏出去。
function stripHead(html) {
  const s = String(html == null ? '' : html);
  // ① meta 是 void 元素，正文里没有合法用途，全局摘掉
  const noMeta = s.replace(/<meta\b[^>]*>/gi, '');
  // ②/③ 配对的 </head> 才是切分点
  const headRe = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i;
  const m = headRe.exec(noMeta);
  if (!m) return noMeta;
  const kept = (m[1].match(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi) || []).join('\n');
  const bodyRe = /<body\b[^>]*>([\s\S]*)<\/body\s*>/i;
  const b = bodyRe.exec(noMeta);
  const rest = b ? b[1] : noMeta.replace(headRe, '');
  return kept ? rest + '\n' + kept : rest;
}

function extractBody(html) {
  const s = String(html == null ? '' : html);
  const marked = markedBody(s);
  const body = marked === null ? stripHead(s) : marked;
  // 标题标记是构建期元数据，不是正文：有 pv-body 边界的文章页里它本来就在边界
  // 之外（这里剥不到东西）；裸 body 整篇当正文，它写在最前面，必须剥掉，
  // 否则会作为 HTML 注释跟着 payload.html 投递出去。
  return body.replace(PV_TITLE_STRIP_RE, '');
}

// platform 归一：默认 wechat，只接受 wechat / xhs。
//
// **SUPPORTED_PLATFORMS 保持 ['wechat','xhs'] 不动**：这是公众号排版线的旧入口
// （t_pubkit_skill.js 有一条断言专门锁它不许被顺手扩成三平台）。三平台发布走
// skill/pubkit 的 publish。
//
// 报错文案要点名「x 请走 skill/pubkit」：render({platform:'x'}) 是本链路支持的
// 输出，而那份 HTML 喂到旧 push 只会得到「platform 只支持 wechat / xhs
// （收到 "x"）」——读起来像使用者打错了字，实际是他走错了入口。消息要把这两件事分开。
function normalizePlatform(value) {
  if (value === undefined || value === null || value === '') return 'wechat';
  const v = String(value).trim().toLowerCase();
  if (SUPPORTED_PLATFORMS.indexOf(v) === -1) {
    throw new Error('platform 只支持 ' + SUPPORTED_PLATFORMS.join(' / ') + '（收到 "' + value + '"）'
      + (v === 'x'
        ? '。x 平台请走 skill/pubkit 的 publish 入口（本入口是公众号排版线的旧 push，只认 wechat / xhs）'
        : ''));
  }
  return v;
}

// mime → 扩展名。
function extForMime(mime) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (!m) return 'png';
  if (MIME_EXT[m]) return MIME_EXT[m];
  const sub = (m.split('/')[1] || '').replace(/[^a-z0-9]+/g, '');
  return sub || 'png';
}

// 解 data URL → {ext, buffer}。
function decodeDataUrl(src) {
  const s = String(src);
  const m = /^data:([^,]*),([\s\S]*)$/i.exec(s);
  if (!m) throw new Error('不是合法的 data URL');
  const meta = m[1];
  const data = m[2];
  const isBase64 = /;base64$/i.test(meta);
  const mime = meta.replace(/;base64$/i, '').split(';')[0].trim();
  let buffer;
  if (isBase64) {
    buffer = Buffer.from(data.replace(/\s+/g, ''), 'base64');
  } else {
    // 非 base64 的 data URL 是百分号编码的原始字节。
    let decoded = data;
    try { decoded = decodeURIComponent(data); } catch (e) { /* 保持原样 */ }
    buffer = Buffer.from(decoded, 'binary');
  }
  return { mime: mime, ext: extForMime(mime), buffer: buffer };
}

// 这个 url() 是不是 background-image 声明里的？
//
// 不能只看「前面有没有 background-image」——同一段 CSS 里可能先有
// background:url(a) 再有 background-image:url(b)。所以先回溯到**最近一条
// 声明的起点**（; { } > 四个边界），再看这条声明是不是 background-image。
function isBackgroundUrl(html, index) {
  const prefix = html.slice(Math.max(0, index - 600), index);
  let cut = 0;
  for (const ch of [';', '{', '}', '>']) {
    const p = prefix.lastIndexOf(ch);
    if (p >= 0 && p + 1 > cut) cut = p + 1;
  }
  return /background-image\s*:[^;{}]*$/i.test(prefix.slice(cut));
}

// 图片处理的上下文：资产清单 + images 清单 + 去重表。
function makeContext(spoolDir, id) {
  const assets = [];            // {path, buffer}
  const bySource = new Map();   // 源地址 → 资产条目（dataURL 去重靠它）
  const images = [];            // {path} | {url}
  const seen = new Set();       // 非 dataURL 地址去重

  return {
    assets: assets,
    images: images,
    // dataURL → 落盘 + 记 images + 返回绝对路径
    saveDataUrl: function (src) {
      const hit = bySource.get(src);
      if (hit) return hit.path;
      const decoded = decodeDataUrl(src);
      // 路径分隔符必须归成正斜杠。Windows 的 path.join 产出反斜杠，而这个串
      // 同时写进 payload.images 的 {path} 与 html 的 url()/<img src>；CSS 里
      // 未加引号的 url() 中反斜杠是**转义字符**——无头 Chrome 实测
      // url(本机路径\…\1.png) 被解成 file:///C:/Users%C2%ADministrator…（\U→软
      // 连字符、\s→s、\A→A），42 个图址全 requestfailed。而 mpdesign 的微信排版边界文档
      // §3.1 记着「url() 带引号 → 地址被丢弃，单双引号都不能加」，所以不能靠加
      // 引号绕过，只能把路径本身归一。
      //
      // 只按 path.sep 拆：POSIX 上文件名允许含字面反斜杠，不能一律替换；
      // Windows 上文件名不可能含反斜杠，path.sep 拆干净。
      //
      // 两端必须是**同一个字符串**：插件侧 replaceImgSrc 按 src === images[].path
      // 的严格相等回填 dataURL（service-worker.js），JSON 与 HTML 各改一半就对不上。
      const abs = path.join(spoolDir, 'assets', id, (assets.length + 1) + '.' + decoded.ext)
        .split(path.sep).join('/');
      const item = { path: abs, buffer: decoded.buffer };
      bySource.set(src, item);
      assets.push(item);
      images.push({ path: abs });
      return abs;
    },
    // 非 dataURL 的地址：{url}（http/https）或 {path}（其余）。
    // 相对路径定位不到是插件侧的活（它记 notes 警告），这里只如实登记。
    noteRemote: function (src) {
      if (!src || seen.has(src)) return;
      seen.add(src);
      if (/^https?:\/\//i.test(src)) images.push({ url: src });
      else images.push({ path: src });
    },
  };
}

// 改写一个 url(...) token。
function rewriteUrlToken(quote, value, ctx) {
  if (!value) return 'url(' + quote + value + quote + ')';
  if (!/^data:/i.test(value)) {
    ctx.noteRemote(value);
    return 'url(' + quote + value + quote + ')';
  }
  const asset = ctx.saveDataUrl(value);
  return 'url(' + quote + asset + quote + ')';
}

// 改写一个 <img> 标签：src 的值 + 标签内部的 background-image url()。
function rewriteImgTag(tag, ctx) {
  let text = tag;

  // ① 标签内部可能还有 background-image:url(...)（组件图有走背景图的）。
  {
    const urlRe = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
    let out = '';
    let cursor = 0;
    let m;
    while ((m = urlRe.exec(text)) !== null) {
      if (!isBackgroundUrl(text, m.index)) continue;
      out += text.slice(cursor, m.index) + rewriteUrlToken(m[1], m[2], ctx);
      cursor = m.index + m[0].length;
    }
    text = out + text.slice(cursor);
  }

  // ② src 属性。
  // 三种引号形态都要认（无引号自闭合的尾部 '/' 不是 URL 的一部分）。
  const srcRe = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  const m = srcRe.exec(text);
  if (!m) return text;
  const quoted = m[1] !== undefined ? '"' : (m[2] !== undefined ? "'" : '');
  let value = m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]);
  if (!quoted && value && value.charAt(value.length - 1) === '/') {
    value = value.slice(0, -1);   // 无引号自闭合的尾斜杠
  }
  if (!value) return text;
  if (!/^data:/i.test(value)) {
    ctx.noteRemote(value);
    return text;
  }
  const asset = ctx.saveDataUrl(value);
  const attr = (quoted ? quoted + asset + quoted : asset);
  // m[0] 可能包含 src 前面的空白，整体替换掉。
  const head = m[0].slice(0, m[0].indexOf('src'));
  const prefix = head === m[0] ? '' : head;
  return text.slice(0, m.index) + prefix + 'src=' + attr + text.slice(m.index + m[0].length);
}

// 把一段 HTML 里的图片来源全部改写掉（<img src> 与 background-image:url()）。
// 事件按文档序处理，所以 images 清单与资产编号都跟正文阅读顺序一致。
function rewriteImages(html, ctx) {
  const events = [];
  const imgRe = /<img\b[^>]*>/gi;
  let m;
  while ((m = imgRe.exec(html)) !== null) {
    events.push({ kind: 'img', start: m.index, end: m.index + m[0].length, text: m[0] });
  }
  const urlRe = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
  while ((m = urlRe.exec(html)) !== null) {
    events.push({ kind: 'url', start: m.index, end: m.index + m[0].length, quote: m[1], value: m[2] });
  }
  events.sort(function (a, b) { return a.start - b.start; });

  let out = '';
  let cursor = 0;
  for (const ev of events) {
    if (ev.start < cursor) continue;   // 已被外层 <img> 标签吃掉
    let replacement = null;
    if (ev.kind === 'img') {
      replacement = rewriteImgTag(ev.text, ctx);
    } else {
      if (!isBackgroundUrl(html, ev.start)) continue;
      replacement = rewriteUrlToken(ev.quote, ev.value, ctx);
    }
    out += html.slice(cursor, ev.start) + replacement;
    cursor = ev.end;
  }
  return out + html.slice(cursor);
}

// 把文章页（HTML）变成 v2 spool 稿件。
//
// opts:
//   platform      —— 'wechat'（默认） / 'xhs'。**优先级**：显式 opts.platform
//                    > 产物页 <head> 里 <meta name="pubkit-platform"> 的声明
//                    > 缺省 wechat。两者都缺省才落 wechat；meta 写了非法值
//                    由 normalizePlatform 报错，不静默降级。
//   targetBrowser —— 浏览器 slug；不传 = 任意浏览器（字段整个不出现）
//   spoolDir      —— spool 目录；不传用 defaultSpoolDir()
//   title         —— 显式标题；不传从 HTML 的第一个 <h1>/<h2> 取
//   id / now      —— 测试用的注入点（生成稿件 id 与 createdAt）
//
// 返回 {payload, files}：
//   payload —— v2 稿件本体（宿主按它转发，插件按它填入）
//   files   —— 落盘清单 [{path, buffer}]，**资产在前、spool JSON 在最后**
function buildPushPayload(html, opts) {
  opts = opts || {};
  const src = String(html == null ? '' : html);
  const platform = normalizePlatform(opts.platform || readPlatformFromHtml(src));
  const targetBrowser = B.normalizeTargetBrowser(opts.targetBrowser);
  const spoolDir = opts.spoolDir || defaultSpoolDir();
  const id = opts.id || makeId(opts.now);
  const createdAt = (opts.now ? new Date(opts.now) : new Date()).toISOString();

  const body = extractBody(src);

  let title = '';
  if (typeof opts.title === 'string' && opts.title.trim()) title = opts.title.trim();
  if (!title) title = firstTitleFromHtml(src);
  if (!title) {
    throw new Error('取不到文章标题：正文里没有 <h1> 或 <h2>，也没有显式指定标题');
  }

  const ctx = makeContext(spoolDir, id);
  const bodyHtml = rewriteImages(body, ctx);

  // 字段序 = 协议文档第二节的序。targetBrowser 是可选字段，不传时**整个键
  // 不出现**（旧的 v2 稿件与旧宿主/插件必须继续兼容）。
  const payload = {
    version: PAYLOAD_VERSION,
    platform: platform,
    targetBrowser: targetBrowser || undefined,
    id: id,
    title: title,
    html: bodyHtml,
    cover: null,
    images: ctx.images,
    tags: [],
    createdAt: createdAt,
  };
  if (!targetBrowser) delete payload.targetBrowser;

  const files = ctx.assets.map(function (a) { return { path: a.path, buffer: a.buffer }; });
  const jsonPath = path.join(spoolDir, id + '-' + platform + '.json');
  files.push({
    path: jsonPath,
    buffer: Buffer.from(JSON.stringify(payload, null, 2), 'utf8'),
  });

  return { payload: payload, files: files };
}

// 按清单落盘：资产直接写，spool JSON 走「同目录 .tmp → rename」。
//
// 原子写是必须的：宿主每 500ms 扫一遍 spool 并挂 fs.watch，任何时刻读到某个
// .json 都可能立刻 parse 并转发。rename 在同一文件系统内是单一原子动作，
// 宿主要么看不到这个文件，要么看到完整的新文件，永远读不到写了一半的 JSON。
function writeFiles(files) {
  const written = [];
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    if (/\.json$/i.test(f.path)) {
      const tmp = f.path + '.tmp';
      fs.writeFileSync(tmp, f.buffer);
      fs.renameSync(tmp, f.path);
    } else {
      fs.writeFileSync(f.path, f.buffer);
    }
    written.push(f.path);
  }
  return written;
}

module.exports = {
  buildPushPayload,
  writeFiles,
  defaultSpoolDir,
  firstTitleFromHtml,
  markedBody,
  extractBody,
  makeId,
  PAYLOAD_VERSION,
  SUPPORTED_PLATFORMS,
  PV_BODY_START,
  PV_BODY_END,
  PV_PLATFORM_META,
  readPlatformFromHtml,
  stripHead,
};
