// ──────────────────────────────────────────────────────
// 规则性一键填充（设计文档 §6）
//
// 输入 Agent 产出的 payload v2 JSON，输出各平台的填充计划。全部是纯函数：
// 同一输入永远同一输出，可单测、离线可用——填充决策只在这里做，Agent（大模型）
// 不参与任何填充判断。
//
// 本文件由 service worker 用 importScripts 加载，而 SW 里没有任何 DOM
// （没有 document、也没有 HTML 解析器），所以 HTML 解析全部用正则实现。
// 规则只假定简单结构：第一个 h1/h2、全部 img src、块级标签转换行——
// 不处理嵌套文档、模板继承这类假想中的复杂输入。
// ──────────────────────────────────────────────────────

// 标题上限：小红书 20 / 公众号 64。未知平台按公众号处理——规则引擎不猜平台，
// 截断只认这两个值（非法/未接入平台由 platform-adapters.js 的 routeForPlatform
// 拦，unsupported_platform；X 没有标题字段，标题组装在 composeText 里做）。
function truncateTitle(title, platform) {
  const s = String(title == null ? '' : title);
  const max = platform === 'xhs' ? 20 : 64;
  return s.length > max ? s.slice(0, max) : s;
}

// 远程图（http/https）与本地路径分开封装：下游归一对 {path} 走 file:// 直取、
// 对 {url} 原样使用，所以这里就必须分好类，不能等下游再猜。
function isRemoteSrc(src) {
  // 字符类写 [\\/] 而不是 \/\/：前者不会和注释起始序列撞形，抽取器不会误判。
  return /^https?:[\\/][\\/]/i.test(String(src || ''));
}

function wrapImgSrc(src) {
  return isRemoteSrc(src) ? { url: src } : { path: src };
}

// 相对路径（./a.png、../a.png、a.png）在 SW 里定位不到：既不是远程 URL，
// 也不是 file:// 能直取的绝对路径。按设计文档要求：警告，不静默丢弃。
//
// Windows 的**绝对**路径（本机路径\x\y.png、本机路径/x/y.png）不是相对路径：
// skill 的 push 把本图的原生绝对路径写进 payload.images 与 html，误判成相对
// 路径就等于「永远不去取这张图」——Windows 上本地图根本进不了上传队列
// （2026-11-13 在 Windows 上跑 verify20 实测踩到）。
//
// 同理，**UNC 路径**（\\server\share\x.png，企业环境把用户配置目录重定向到
// 网络共享时 os.homedir() 就是它，push 写出来的路径也就是它）也是绝对路径。
function isRelativePath(p) {
  const s = String(p || '');
  // Windows 盘符绝对路径：C:\… / C:/…
  if (/^[a-zA-Z]:[\\/]/.test(s)) return false;
  // Windows UNC 路径：\\server\share\…
  if (/^[\\/][\\/]/.test(s)) return false;
  return s.charAt(0) !== '/' && s.indexOf('://') < 0;
}

// 把定位不到的图片逐条记进 notes（同一条路径只记一次——封面与图片清单
// 经常指向同一张图，重复记等于噪声）。
function noteRelativePaths(notes, entries) {
  const list = entries || [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e || typeof e.path !== 'string' || !isRelativePath(e.path)) continue;
    const msg = '相对路径图片无法定位: ' + e.path;
    if (notes.indexOf(msg) < 0) notes.push(msg);
  }
}

// 去掉包裹 src 值的引号：src="/a.png" / src='/a.png' / src=/a.png 三种写法
// 都要认。只整段去引，不做转义处理——src 值里出现引号本身就是畸形 HTML，
// 交给下游失败即可，不在这里猜。
//
// 自闭合写法（<img src="/a.png"/>，XHTML 风格，拖拽裸 HTML 会真实带入）的斜杠
// 在引号**外**，会被 src 捕获组一起吞掉："/a.png"/ 首尾引号配对失败，脏值原样
// 穿过，污染 cover/images 与 notes。所以先剥尾部斜杠再配对——只剥引号外的
// （引号内的尾斜杠是 URL 一部分，如 "https://x/a/"，不能动）。
function unquoteAttr(v) {
  let s = String(v || '');
  if (s.charAt(s.length - 1) === '/') s = s.slice(0, -1);
  const c = s.charAt(0);
  if (s.length >= 2 && (c === '"' || c === "'") && s.charAt(s.length - 1) === c) {
    return s.slice(1, -1);
  }
  return s;
}

// 收集全部 <img> 的 src（原始字符串，不封装）。
// 为什么要先抽整个标签再取 src：src 的取值可能带引号，直接写一条正则会把
// 引号混进捕获组；分两步还能天然避开 data-src / srcset 这类干扰属性
// （'src' 后面必须紧跟 '='）。
function collectImgSrcs(html) {
  const out = [];
  const tagRe = /<img\b[^>]*>/gi;
  const srcRe = /(^|\s)src\s*=\s*([^\s>]+)/i;
  const s = String(html || '');
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    const sm = srcRe.exec(m[0]);
    if (sm) out.push(unquoteAttr(sm[2]));
  }
  return out;
}

// 实体解码只做四个：&amp;/&lt;/&gt;/&nbsp;。不上完整实体表——Agent 产的 HTML
// 由 skill 侧生成，不面向任意网页。&amp; 放最后解：否则 '&amp;lt;' 会被解成
// '<'（二次解码）。&nbsp; 解成普通空格：产物要进纯文本编辑器，NBSP 在那边
// 是个不换行的怪字符。
function decodeEntities(s) {
  return String(s || '')
    .split('&lt;').join('<')
    .split('&gt;').join('>')
    .split('&nbsp;').join(' ')
    .split('&amp;').join('&');
}

// HTML 第一个 h1/h2 的文本（文档序，不是 h1 优先）。取不到返回空串，
// 由调用方继续往「正文首句」回退。
function firstTitleFromHtml(html) {
  const re = /<(h[12])\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const s = String(html || '');
  let m;
  while ((m = re.exec(s)) !== null) {
    // 标题里可能嵌行内标签（<h1><em>甲</em></h1>），先剥再规范化空白
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return '';
}

// 正文首文本块的第一句（含句末标点）。没有标点就整块当标题——反正后面有
// truncateTitle 兜长度。
function firstSentence(text) {
  const lines = String(text || '').split('\n');
  let block = '';
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t) { block = t; break; }
  }
  const m = /[。！？!?…]/.exec(block);
  return m ? block.slice(0, m.index + 1) : block;
}

// 正文里所有 #标签 token，按出现顺序去重（小红书话题）。
// 字符类只认中英文与数字下划线——'#甲，' 不会把逗号吞进标签。
function extractTags(text) {
  const out = [];
  const re = /#([\w\u4e00-\u9fa5]+)/g;
  const s = String(text || '');
  let m;
  while ((m = re.exec(s)) !== null) {
    if (out.indexOf(m[1]) < 0) out.push(m[1]);
  }
  return out;
}

// 纯文本的第一块（第一个非空行）是不是就是这段文字。
// 用来判「标题已经写在正文开头」：见 platform-adapters.js 的 composeText——
// X 没有标题框，标题要折进正文首行，但作者把标题写成正文第一个 <h1> 时
// 不能再折一遍。
function startsWithLine(text, lead) {
  const t = String(text == null ? '' : text);
  const want = String(lead == null ? '' : lead).replace(/\s+/g, ' ').trim();
  if (!want) return false;
  const lines = t.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const b = lines[i].replace(/\s+/g, ' ').trim();
    if (!b) continue;
    return b === want;
  }
  return false;
}

// 把 HTML 剥成纯文本：去 <!doctype>/注释/<head>/<title>/<style>/<script> 内容、
// 块级标签与 <br> 转换行、剩余标签整体剥掉、实体解码、折叠连续空行。
function htmlToPlainText(html) {
  let s = String(html || '');
  // <!doctype>、HTML 注释、<head>（含 <title>）连内容一起删：文档噪声不是正文。
  //
  // 为什么非得在剥标签**之前**删（2026-11-17 真机实测）：旧的实现只删
  // <script>/<style>，剩下的标签由末尾那条「整体剥掉」的正则处理——标签没了，
  // **标签间的内容留下**。于是 <head><title> 的文字以正文第一行的身份漏进
  // 纯文本。测试稿的 <head><title> 与正文 <h1> 同文，标题就在 X 发布框里
  // 出现了 3 次（1 次 composeText 前插 + h1 + head/title）。doctype 与注释
  // 同理：它们从来不是作者写的正文。
  s = s.replace(/<!doctype[^>]*>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '');
  s = s.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, '');
  // <style>/<script> 连内容一起删（CSS/JS 不是正文）
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  // <br>/<hr> 与块级开标签 → 换行；块级闭标签删掉。
  // 只转开标签是有意的：开关都转会在两个 <p> 之间留下两个换行，
  // 与「保留换行、折叠连续空行」的预期不符。
  s = s.replace(/<(br|hr)\b[^>]*>/gi, '\n');
  s = s.replace(/<(p|div|h[1-6]|li|tr|ul|ol|table|blockquote|section|article|figure|figcaption|pre)\b[^>]*>/gi, '\n');
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|ul|ol|table|blockquote|section|article|figure|figcaption|pre)\b[^>]*>/gi, '');
  // 剩下的行内/孤立标签整体剥掉
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  // 收拾行内多余空白、换行两边的空白，连续空行最多留一个
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/[ \t]*\n[ \t]*/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

// 规则引擎入口：payload v2 → 填充计划。回退链（设计文档 §6）：
//   标题  payload.title → HTML 首个 h1/h2 → 正文首句，再按平台截断
//   封面  payload.cover → HTML 首图 → payload.images[0] → null（记 note）
//   图片  payload.images → HTML 全部 img src
//   标签  payload.tags → 正文 #token（出现序去重）
//   正文  wechat 原样给 html；xhs 剥纯文本（约 1000 字上限）
function resolveFillPlan(payload) {
  const p = payload || {};
  const platform = p.platform || 'wechat';
  const html = p.html || '';
  const notes = [];

  const images = (Array.isArray(p.images) && p.images.length)
    ? p.images.slice()
    : collectImgSrcs(html).map(wrapImgSrc);

  let cover = p.cover || null;
  if (!cover) {
    const srcs = collectImgSrcs(html);
    if (srcs.length) cover = wrapImgSrc(srcs[0]);
    else if (images.length) cover = images[0];
  }
  if (!cover) notes.push('封面缺失');
  noteRelativePaths(notes, images);
  noteRelativePaths(notes, [cover]);

  const title = truncateTitle(
    (typeof p.title === 'string' ? p.title.trim() : '')
      || firstTitleFromHtml(html)
      || firstSentence(htmlToPlainText(html)),
    platform);

  const tags = (Array.isArray(p.tags) && p.tags.length)
    ? p.tags.slice()
    : extractTags(htmlToPlainText(html));

  // 小红书编辑器不接富文本，正文按规则剥纯文本；公众号直接用 html
  // （照旧走 CSS 内联 + SVG 净化）。上限 1000 字是规则不是平台特例。
  const text = platform === 'xhs' ? htmlToPlainText(html).slice(0, 1000) : null;

  return {
    platform: platform,
    title: title,
    html: html,
    cover: cover,
    images: images,
    tags: tags,
    text: text,
    notes: notes
  };
}

// CommonJS 出口（node 单测用：platform-adapters.js 要复用这里的函数，它在 SW 里
// 经 importScripts 进全局、在 node 里 require）。SW 里没有 module，整段被跳过，
// 顶层函数照旧进全局——行为与加上这段之前完全一致。
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    truncateTitle: truncateTitle,
    isRemoteSrc: isRemoteSrc,
    wrapImgSrc: wrapImgSrc,
    isRelativePath: isRelativePath,
    noteRelativePaths: noteRelativePaths,
    unquoteAttr: unquoteAttr,
    collectImgSrcs: collectImgSrcs,
    decodeEntities: decodeEntities,
    firstTitleFromHtml: firstTitleFromHtml,
    firstSentence: firstSentence,
    startsWithLine: startsWithLine,
    extractTags: extractTags,
    htmlToPlainText: htmlToPlainText,
    resolveFillPlan: resolveFillPlan
  };
}
