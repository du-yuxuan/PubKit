// 微信公众号排版产物合规校验。12 项检查，返回 {errors, warnings, stats}。
// Node 环境无 DOMParser，全部用正则 + 轻量字符串扫描实现，除 Node 内置外零依赖。
// 每条 error/warning 都携带定位片段 snippet，便于调用方直接指出问题位置。
'use strict';
const L = require('./limits.js');

function findOpenTags(html) {
  const re = /<([a-zA-Z][\w:-]*)\b([^>]*?)(\/?)>/g;
  const out = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    out.push({ tag: m[1].toLowerCase(), attrsRaw: m[2], selfClose: m[3] === '/', index: m.index });
  }
  return out;
}

// 从一段属性字符串里解析出 {name, value, raw, index} 列表。
function parseAttrs(attrsRaw) {
  const re = /([a-zA-Z_][\w:.-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]*)))?/g;
  const out = [];
  let m;
  while ((m = re.exec(attrsRaw)) !== null) {
    if (!m[1]) continue;
    const value = m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : (m[5] !== undefined ? m[5] : ''));
    out.push({ name: m[1], value: value, raw: m[0], index: m.index });
  }
  return out;
}

function getAttr(attrs, name) {
  for (const a of attrs) if (a.name.toLowerCase() === name.toLowerCase()) return a;
  return null;
}

function classifyImages(html) {
  const stats = { total: 0, mmbiz: 0, dataURL: 0, needsUpload: 0, list: [] };
  const seen = new Set();

  // 两种图片来源都要统计：
  //   ① <img src="…">                   —— HTML 图片
  //   ② style 里的 background-image:url(…) —— SVG 图形上的背景图
  //
  // ② 是必需的：微信把 <foreignObject> 里的 HTML 提到 SVG 图层之外按正文流渲染
  // （WECHAT_LIMITS §3.5），而 SVG <image href> 又因 href 被禁不可用，
  // 所以 skill 生成的图片一律走 <rect> + background-image。
  //
  // 早先只扫 <img>，统计值会漏掉全部背景图 —— 于是「N 张图片要上传」
  // 的提示与实际不符，插件那边也会因为找不到图而不做转存。
  function take(src) {
    if (!src || seen.has(src)) return;
    seen.add(src);
    let cat;
    if (/mmbiz/i.test(src)) cat = 'mmbiz';
    else if (/^data:/i.test(src)) cat = 'dataURL';
    else cat = 'needsUpload';
    stats.total++;
    stats[cat]++;
    stats.list.push({ src: src, category: cat });
  }

  const imgRe = /<img\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = imgRe.exec(html)) !== null) {
    take(m[2] !== undefined ? m[2] : m[3]);
  }
  const bgRe = /background-image\s*:\s*url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
  while ((m = bgRe.exec(html)) !== null) {
    take(m[2]);
  }
  return stats;
}

// 扫描一段 HTML 里**全部**标签（开标签 + 闭标签），按文档顺序返回。
//
// findOpenTags 只吃开标签（正则要求 `<` 后紧跟字母），拿不到 `</foreignObject>`。
// 规则 ③ 需要知道某个元素**是否在 foreignObject 内**（与插件的
// `el.closest('foreignObject')` 同语义），就必须按文档顺序配平 fo 的开/闭，
// 所以另备这一个扫描器。
function findAllTags(html) {
  const re = /<(\/?)([a-zA-Z][\w:-]*)\b([^>]*?)(\/?)>/g;
  const out = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    out.push({
      tag: m[2].toLowerCase(),
      closing: m[1] === '/',
      attrsRaw: m[3],
      selfClose: m[4] === '/',
      index: m.index,
    });
  }
  return out;
}

function validate(html) {
  const errors = [];
  const warnings = [];
  const at = (snippet) => snippet.length > 60 ? snippet.slice(0, 57) + '...' : snippet;

  // ① 无 script/style 元素、无 on* 事件属性（微信禁 JS，on* 属性等同于内联脚本）。
  {
    const tags = findOpenTags(html);
    for (const t of tags) {
      if (t.tag === 'script' || t.tag === 'style') {
        errors.push({ code: 'BANNED_ELEMENT', tag: t.tag, snippet: at('<' + t.tag + '>'), why: '微信过滤 <' + t.tag + '>，必须改为 SMIL / 内联 style' });
      }
      // ② 曾经的「SVG <text> 一律不用」规则已删除（2026-10-31 更正）。
      //
      // 原规则依据：2026-10-28 真机看到 SVG <text> 的字号/行距/颜色变成
      // 正文样式、内容脱离 SVG 定位 → 判定「微信把 <text> 提取成正文流渲染」。
      //
      // 更正理由（两宗误判，同一形态）：
      //   ① 那轮真机测试撞上的其实是 **execCommand 回退把整棵 SVG 展平**——
      //      SVG  wrapper 没了，<text> 自然变成正文里的一段普通文字。与
      //      「foreignObject 会被拆掉」是同一回事（那次也已平反，见检查②
      //      与 WECHAT_LIMITS §3.4）。JSAPI 通道修好后展平不再发生。
      //   ② 参考案例（mp.weixin.qq.com/s/lcIkBMOKHSvkRYELgkduMg，E2 流派
      //      动态图解卡片）：全文 30 张卡、**490 个 <text>**，全部
      //      `<tspan leaf="">` 包裹，已发布文章里渲染完全正常。
      //      分析见 立项调研资料：案例分析-E2动态图解卡片.md。
      //
      // 现行约定：SVG <text> 合法，且是 **viewBox svg 组件唯一可靠的文字
      // 写法**——真机上 foreignObject 里 HTML 的子元素（p/span 文字）会被
      // 丢弃，只剩 section 自己的背景色（2026-10-31 真机反馈「翻牌卡片
      // 没有字」「三条带子前面还是没有文字」）。文字是否包 <tspan leaf="">
      // 由检查⑨（TEXT_NO_TSPAN_LEAF）管，这里不再重复拦。
      for (const a of parseAttrs(t.attrsRaw)) {
        if (/^on/i.test(a.name)) {
          errors.push({ code: 'BANNED_ON_ATTR', attr: a.name, snippet: at('<' + t.tag + ' ' + a.raw + '>'), why: 'on* 事件属性等于内联 JS，微信会过滤' });
        }
      }
    }
  }

  // ② ⛔ 带 <foreignObject> / SMIL 动画的 SVG **只能走 JSAPI 注入**（2026-10-28）
  //
  // 真相（这里踩过两次相反的坑，必须写准）：
  //
  //   · 微信**平台**是支持 SVG 交互的 —— 135 编辑器的一整套 SVG 效果
  //     （点击展开/移入/翻书/换图）在公众号里都能用。
  //   · 丢 SVG 的是**注入路径**：回退到 execCommand('insertHTML') 时，
  //     ProseMirror 的 schema 解析不认 <svg>，整棵 SVG 子树被丢弃。
  //
  //   本仓库的插件已经修好了这条通道（service worker 用
  //   chrome.scripting.executeScript({world:'MAIN'}) 在主世界调官方 API，
  //   见 plugin/background/service-worker.js 的 handleEditorApiCall）。
  //
  // ★ 这条检查**不再作为产物级警告**存在 ★
  //
  //   原因：它把「插件的注入路径是否正确」这个**运行时状态**，
  //   报成了「产物有问题」——而产物完全没问题。挂在那里会让作者
  //   每次都看到一条无法自行处理的警告（真机反馈：「这个是这样的」）。
  //
  //   通道是否正确，应该由**插件自己**在运行时判断并上报，而不是
  //   让产物侧的校验器去猜。所以它被移到插件的运行时诊断里：
  //   content.js 的 injectHTML() 在回退到 execCommand 时会打日志，
  //   并且**回退路径会主动禁用 SVG 交互产物**（避免静默产出被展平的内容）。
  //
  // 详见 docs/WECHAT_LIMITS.md §3.4。

  // ②b SVG 元素的 width 属性必须是微信正文容器宽（677），不能是 750
  //
  // 微信「内容结构检测」是编辑器侧的**静态分析**——它看的是 width 属性值，
  // 不是实际渲染宽度。写 750 会被判「存在溢出问题 / 居中布局不一致」
  // （真机反馈原文）。
  //
  // ★ viewBox 宽现在也必须是 677，不是 750 ★（2026-10-30 改）
  //
  // 旧规约是「viewBox 750 + width 677 + height = viewBox高×677/750」，
  // 靠 0.9027 的缩放比锁定。但**微信对 foreignObject 里的 HTML 不走
  // viewBox 缩放**（按 CSS px 直接渲染）——Chrome 里 750px 内容被缩到
  // 677px，微信里不缩 → 750px 落进 677px 容器，宽出 10.8%。
  // 真机两次反馈「展开时继续变大」都是这个根因。
  //
  // 现在画布宽 = width = 677，缩放比恒 1，两个渲染器结果一致。
  // 高度同理：height 直接写坐标系数值，不再乘 677/750。
  //
  // 正确组合：<svg viewBox="0 0 677 300" width="677" height="158">
  {
    const svgRe = /<svg\b[^>]*>/gi;
    let m;
    while ((m = svgRe.exec(html)) !== null) {
      const tag = m[0];
      const wAttr = /\bwidth="(\d+)"/i.exec(tag);
      if (!wAttr) continue;
      const w = Number(wAttr[1]);
      // 750 画布是 SVG 内部坐标系，写在 width 属性上就是溢出。
      if (w === 750) {
        errors.push({
          code: 'SVG_WIDTH_NOT_BODY',
          snippet: at(tag),
          why: 'SVG 的 width 属性要写微信正文容器宽 677，不能写 750（微信的内容结构检测按 width 属性值判「存在溢出问题 / 居中布局不一致」）。viewBox 宽也要写 677（不是 750）——画布与 width 一致才能让缩放比恒为 1，否则微信不缩放 foreignObject 内容，会比容器宽出 10.8%',
        });
      }
      const vbW = /viewBox="0 0 (\d+)/i.exec(tag);
      if (vbW && Number(vbW[1]) !== w) {
        errors.push({
          code: 'VIEWBOX_WIDTH',
          snippet: at(tag),
          why: 'viewBox 宽必须等于 svg 的 width 属性（当前 viewBox ' + vbW[1] + ' ≠ width ' + w +
            '）。两者不一致就自带一个缩放比，而微信对 foreignObject 里的 HTML 不走 viewBox 缩放，' +
            '结果内容比容器宽出一截（真机反馈「展开时继续变大」）。画布与 width 都用 677',
        });
      }
    }
  }

  // ②c 有 height 动画的 SVG，viewBox 高必须 ≥ 动画最大值
  //
  // 画布 1:1（viewBox 宽 = width）后缩放比恒 1，原本「高比超过宽比导致放大」
  // 的机制消失了。但这条规则仍要留，理由变了：**viewBox 高必须容纳动画终点**，
  // 否则动画后半段内容被 viewBox 裁掉（看不到）。
  //
  // 旧版（画布 750 + width 677）按 `maxH × 750/677` 算下限，是为了把高比压到
  // 宽比以下来锁定 0.9027。现在 width = viewBox 宽，下限就是 maxH 本身。
  //
  // ⚠ 只认 **<svg> 直接子元素**上的 height 动画。
  // 嵌套在 rect / g 里的 height 动画是另一回事——layer-reveal 的热区缩成 0、
  // wipe-reveal 的带子被擦掉，那些值跟 svg 自身高度无关。拿它们当「svg 最大高」
  // 会误报（实测：layer-reveal 的热区 height 400;400;0 让 viewBox 400 被判不足）。
  {
    const svgBlocks = html.match(/<svg\b[\s\S]*?<\/svg>/gi) || [];
    for (const block of svgBlocks) {
      const openTag = /<svg\b[^>]*>/i.exec(block);
      if (!openTag) continue;
      const vbH = /viewBox="0 0 (\d+) (\d+)"/i.exec(openTag[0]);
      if (!vbH) continue;
      // 取 <svg> 开标签之后紧接着那一段连续的 <animate>（直接子元素）
      const rest = block.slice(openTag.index + openTag[0].length);
      const lead = /^\s*(?:<animate\b[^>]*>)+/.exec(rest);
      if (!lead) continue;
      const anims = lead[0].match(/<animate\b[^>]*attributeName="height"[^>]*values="[^"]*"/gi) || [];
      if (!anims.length) continue;
      let maxH = 0;
      for (const a of anims) {
        const v = /values="([^"]*)"/i.exec(a);
        if (!v) continue;
        const nums = v[1].split(';').map(function (x) { return Number(x.trim()); });
        for (const n of nums) if (n > maxH) maxH = n;
      }
      if (!maxH) continue;
      const vbHeight = Number(vbH[2]);
      if (vbHeight < maxH) {
        errors.push({
          code: 'SVG_SCALE_JUMP',
          snippet: at(openTag[0]),
          why: '有 height 动画的 SVG，viewBox 高必须 ≥ 动画最大值（当前 ' + vbHeight + ' < ' + maxH +
            '）。画布 1:1 后缩放比恒 1，但 viewBox 太矮会裁掉动画后半段的内容',
        });
      }
    }
  }

  // ②d slice 的 SVG，height 属性不能超过 viewBox 高
  //
  // 2026-10-29 真机截图：图片比正文文字列宽出 10%，顶到屏幕两侧。
  // 用户原话「图片在手机端都太大了，应该是以图片左右为最大才对啊」。
  //
  // 根因（旧版画布 750 + width 677）：height 直接写 viewBox 高 →
  // slice 缩放比 = max(677/750, 1.0) = 1.0 → 750 坐标系 1:1 渲染，宽出 10.8%。
  //
  // 现在画布 = width = 677，缩放比恒 1，height 直接写坐标系数值即可。
  // 规则简化为：height ≤ viewBox 高（超出说明 viewBox 装不下，内容会被裁）。
  {
    const svgBlocks = html.match(/<svg\b[\s\S]*?<\/svg>/gi) || [];
    for (const block of svgBlocks) {
      const tag = /<svg\b[^>]*>/i.exec(block);
      if (!tag) continue;
      if (!/slice/i.test(tag[0])) continue;
      const vbH = /viewBox="0 0 (\d+) (\d+)"/i.exec(tag[0]);
      const hAttr = /\bheight="(\d+)"/i.exec(tag[0]);
      if (!vbH || !hAttr) continue;
      const height = Number(hAttr[1]);
      const vbHeight = Number(vbH[2]);
      if (height > vbHeight) {
        errors.push({
          code: 'SVG_HEIGHT_TOO_TALL',
          snippet: at(tag[0]),
          why: 'SVG 的 height 属性写成 ' + height + '，超过 viewBox 高 ' + vbHeight +
            '。画布 1:1 时 height 就是视口高度，超出 viewBox 会裁掉内容',
        });
      }
    }
  }

  // ③ SVG 内无 id/class/defs/href/xlink:*。
  // 仅扫描 svg 子树：用 svg 块边界约束禁用属性扫描范围，匹配 content.js 的 sanitize 行为。
  //
  // ★ 2026-11-01 修（controller 裁定）：fo 里的 HTML 不按 SVG 图形规则判 ★
  //
  // 旧判据把 svg 块内**任何**元素的禁用属性都报出来，没有 foreignObject 例外——
  // 于是它禁掉了 fo 内的 `<a href>`，而那正是外链在编辑器注入链路
  // **唯一可能存活的载体**（插件侧的 scrub 本来就放它过去）。
  //
  // 插件的真实现状（plugin/content/content.js:869-884）：
  //
  //   const nodes = Array.from(svg.querySelectorAll('*')).filter(el => !el.closest('foreignObject'));
  //   for (const el of nodes) { scrubBannedAttrs(el); … }
  //
  // 注释原文：「foreignObject carries ordinary HTML that WeChat renders as body
  // content, not as SVG graphics. The outline fix and the attribute scrub below
  // target SVG rendering artifacts, so HTML inside a foreignObject is left untouched.」
  //
  // 也就是说：**fo 内的 HTML 子树完全不过 scrub**，id / class / href / xlink:*
  // 在那里一律放行。这条规则现在与插件**逐条对齐**，而不是各判各的。
  //
  // 与 P0 的 validate ⑬ 修同一条纪律：**验收硬门（validate 0 error）与校验器
  // 自身和插件矛盾时，改校验器**——产物没错，是校验器的判据抄错了插件的行为。
  //
  // 例外覆盖**整条** ③（不只 href）：插件对 fo 内 HTML 零 scrub，fo 内的
  // id / class 同样不该按 SVG 图形规则判。fo 内的元素按 HTML 语义看，
  // id/class 在微信正文里是允许的（ProseMirror 自己就在用 class）。
  //
  // 边界与插件一致（逐条对齐）：
  //   · fo 内的 HTML 子树完全不过 scrub（`!el.closest('foreignObject')`），
  //     且 **closest 含自身** → fo 元素自身的属性也不过 scrub；
  //   · 但 **每个 <svg> 根无条件 scrub**（content.js:867 的
  //     `scrubBannedAttrs(svg)` 在 filter 之前、没有 fo 判断）——
  //     所以 fo 里嵌的 <svg> 根**自身**的 id/class/href 照剥，
  //     只是它里面的元素被 fo 豁免；
  //   · 只有**裸 svg**（fo 之外）的禁用属性照报。
  //
  // ★ 作用域改为「深度扫描」而非「正则圈块」 ★
  //
  // 旧实现用 `/<svg\b[\s\S]*?<\/svg>/` 圈块，而该正则是**非贪婪**的：
  // 遇到嵌套 svg 时，它在外层 <svg> 与**内层** </svg> 之间就截断了，
  // 于是「内层 svg 之后、仍在外层 svg 里的兄弟元素」根本不在任何块里，
  // 压根没被检查（漏报）。实测（插件真实现状对照）：
  //
  //   <svg A><svg B><rect/></svg><rect id="afterInner"/></svg>
  //   → 插件：afterInner 的 id 被剥；旧 validate：不报（漏）
  //
  // 现在改为按**文档顺序**维护 svgDepth / foDepth 两个计数器，
  // 逐标签判定「是否在 svg 内」「是否在 fo 内」，嵌套与兄弟关系都正确。
  {
    const allTags = findAllTags(html);
    let svgDepth = 0;   // 当前开着的 <svg> 数（= 是否在某个 svg 内）
    let foDepth = 0;    // 当前开着的 <foreignObject> 数（= 是否在某个 fo 内）
    for (const t of allTags) {
      if (t.closing) {
        if (t.tag === 'svg') svgDepth = Math.max(0, svgDepth - 1);
        else if (t.tag === 'foreignobject') foDepth = Math.max(0, foDepth - 1);
        continue;
      }
      const isSvgRoot = t.tag === 'svg';
      const isFoEl = t.tag === 'foreignobject';
      // closest 含自身 → fo 元素自身算「在 fo 内」。
      const inForeignObject = foDepth > 0 || isFoEl;
      const inSvg = svgDepth > 0 || isSvgRoot;
      // 豁免条件：fo 内一律豁免，**但 <svg> 根自身不豁免**
      //（插件对每个 svg 根无条件 scrubBannedAttrs）。
      const exempt = inForeignObject && !isSvgRoot;
      if (inSvg && !exempt) {
        for (const a of parseAttrs(t.attrsRaw)) {
          if (L.isBannedAttr(a.name) || L.isBannedAttrPrefix(a.name)) {
            errors.push({
              code: 'BANNED_ATTR_IN_SVG',
              attr: a.name,
              snippet: at(t.tag + ' 出现在 svg 内（' + a.raw + '）'),
              why: 'SVG 内 ' + a.name + ' 会被微信过滤（id/class/defs/href/xlink:* 均禁用）。'
                + '注意：foreignObject 里的 HTML 不受这条约束（插件对 fo 内零 scrub，'
                + 'fo 内的 <a href> 是外链唯一能活过的载体）——'
                + '但 fo 里嵌的 <svg> 根自身仍然照剥（插件对每个 svg 根无条件 scrub）',
            });
          }
        }
      }
      if (!t.selfClose) {
        if (isSvgRoot) svgDepth++;
        else if (isFoEl) foDepth++;
      }
    }
  }

  // ③ background:url() 地址不得加引号（单双都不行）。
  {
    const re = /url\(\s*(["'])([^"']*)\1\s*\)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      errors.push({ code: 'URL_QUOTED', snippet: at(m[0]), why: 'background:url() 内地址不能加引号，否则被微信丢弃' });
    }
  }

  // ④ 无 width="100%" / max-width / 负 margin-left；position 非 static 需 flex 祖先前提。
  {
    const tags = findOpenTags(html);
    for (const t of tags) {
      const styleAttr = getAttr(parseAttrs(t.attrsRaw), 'style');
      if (!styleAttr) continue;
      const s = styleAttr.value.replace(/\s+/g, '');
      // 只有设成具体值的 max-width 才会被微信忽略。`max-width:none`（常见于
      // `!important` 抵消微信注入的宽度约束）恰恰是正确的对抗写法，不能报错——
      // 否则所有横向滚动轮播都会被误判。
      const mw = /max-width:([^;!]+)/i.exec(s);
      if (mw && !/^none$/i.test(mw[1].trim())) {
        errors.push({ code: 'MAX_WIDTH', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: 'max-width 会被微信忽略，请写死像素宽度（max-width:none 例外，它是抵消微信注入约束的正确写法）' });
      }
      // 负 margin 会被微信抹去。
      //
      // 两种写法都要查：
      //   ① 显式 margin-left:-20px
      //   ② margin 简写 margin:-28px -20px —— 微信把它拆成四个 longhand，
      //      负的 margin-left 同样被抹掉。之前只查 ①，漏了 ②，
      //      于是 reveal 的封面块（用负 margin 抵消父级 padding）
      //      在微信里比容器宽出 2×20px → 真机报「存在溢出问题 / 居中布局不一致」。
      if (/margin-left:-\d/i.test(s)) {
        errors.push({ code: 'NEG_MARGIN_LEFT', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: 'margin-left 负值会被微信抹去' });
      } else {
        // margin 简写：四个值依次是 上 右 下 左（1 个值 = 四边相同，
        // 2 个 = 上下/左右，3 个 = 上/左右/下，4 个 = 上右下左）。
        const mshorthand = /margin:([^;]+)/i.exec(s);
        if (mshorthand) {
          const vals = mshorthand[1].trim().split(/\s+/);
          let left = null;
          if (vals.length === 1) left = vals[0];
          else if (vals.length === 2 || vals.length === 3) left = vals[1];
          else if (vals.length >= 4) left = vals[3];
          if (left && /^-\d/.test(left)) {
            errors.push({ code: 'NEG_MARGIN_LEFT', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: 'margin 简写里的负 margin-left 会被微信抹去（简写会被拆成 longhand）——请改用不依赖负边距的布局（如让子块自己满宽 + padding）' });
          }
        }
      }
      if (/position:(absolute|fixed|relative)/i.test(s) && !/display:flex/i.test(s)) {
        errors.push({ code: 'POSITION_NO_FLEX', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: 'position/z-index 需在 display:flex 容器前提下才生效' });
      }
    }
    // 元素级百分比 width 属性。
    //
    // ★ 2026-10-31 修正：只禁 <svg> 元素本身的百分比宽 ★
    // 旧规则禁一切百分比 width，前提是「微信忽略 width="100%"、按 viewBox 1:1
    // 渲染」——那句调研结论只对 **svg 元素自身**成立（它确实被忽略，svg 会
    // 按 viewBox 尺寸渲染）。对 HTML section / img / foreignObject 子元素，
    // 百分比不仅没被忽略，反而是**唯一能让内容铺满正文框的写法**：
    // 真机实测（2026-10-31，用户截图逐像素比对）677px 的 HTML 内容不会被钳到
    // 正文框宽（~432px，设备相关），原样渲染后被设备右缘裁掉一半——
    // 「图片只能看到一半」。所以 drag-carousel 改用
    // 容器 100% → 帧 100% → 图 100% 的三级链，reveal 的 foreignObject 也用
    // 100%（svg 盒本身仍写死 677，由微信钳到框宽）。
    for (const t of tags) {
      if (t.tag !== 'svg') continue;
      const w = getAttr(parseAttrs(t.attrsRaw), 'width');
      if (w && /%$/.test(w.value.trim())) {
        errors.push({ code: 'PERCENT_WIDTH', snippet: at('<' + t.tag + ' width="' + w.value + '">'), why: '<svg> 的 width 属性不能写百分比——微信会忽略它、按 viewBox 尺寸渲染，布局不可控。svg 的 width 写死 677（微信会把它钳到正文框宽并缩放内容）；要让 HTML 内容铺满框宽，用 foreignObject/section/img 的百分比链（见 drag-carousel）' });
      }
    }
  }

  // ⑤ 微信**明确丢弃**的能力（2026-10 真机实测）
  //
  // 这一组不是「忽略」而是「直接丢弃」——用了等于没写，且**不报错**，
  // 症状往往在真机上才显现：
  //
  //   float  → 帧退化成块级堆叠 → 横向滑动失效、图片竖排
  //   position:absolute → 错层覆盖失效
  //   <div>  → 被改写成别的标签，结构变形
  //   display:grid → 被丢弃
  //
  // 清单来自官方排版 skill（gzh-design）的确定性校验器
  // scripts/validate_gzh_html.py，那里的规则是 ERROR 级（会被公众号过滤
  // 或导致样式失效）。本仓库逐条真机验证过。
  {
    const tags = findOpenTags(html);
    for (const t of tags) {
      const styleAttr = getAttr(parseAttrs(t.attrsRaw), 'style');
      if (!styleAttr) continue;
      const s = styleAttr.value.replace(/\s+/g, '');
      if (/float\s*:/.test(s)) {
        errors.push({ code: 'FLOAT_UNSUPPORTED', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: '微信丢弃 float：帧会退化成块级堆叠（横向滑动失效、图片竖排）。改用 display:inline-block + vertical-align:top' });
      }
      if (/position\s*:\s*(absolute|fixed|sticky)/i.test(s)) {
        errors.push({ code: 'POSITION_UNSUPPORTED', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: '微信丢弃 position:absolute/fixed/sticky：错层覆盖会失效。改用 margin-top 负边距或 SVG 图层' });
      }
      if (/display\s*:\s*grid/i.test(s)) {
        errors.push({ code: 'GRID_UNSUPPORTED', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: '微信丢弃 display:grid，改用 display:flex' });
      }
      if (t.tag === 'div') {
        errors.push({ code: 'DIV_REWRITTEN', snippet: at('<div>'), why: '微信会把 <div> 改写成别的标签，结构会变形。改用 <section>' });
      }
    }
    // flex-basis 用百分比：微信可能丢弃 → 帧宽塌陷 → 竖排。
    // 用写死像素 + flex-shrink:0 代替。
    for (const t of tags) {
      const styleAttr = getAttr(parseAttrs(t.attrsRaw), 'style');
      if (!styleAttr) continue;
      const s = styleAttr.value.replace(/\s+/g, '');
      if (/flex\s*:/.test(s) && /%/.test(s)) {
        errors.push({ code: 'FLEX_BASIS_PERCENT', snippet: at('<' + t.tag + ' style="' + styleAttr.value + '">'), why: '微信可能丢弃 flex-basis 百分比：帧宽塌陷、横向滑动失效。改用 inline-block + 写死像素宽' });
      }
    }
  }

  // ⑤ 无 width/height 动画 + repeatCount=indefinite（2022.3 后循环失效）。
  {
    const tags = findOpenTags(html);
    for (const t of tags) {
      if (t.tag !== 'animate') continue;
      const attrs = parseAttrs(t.attrsRaw);
      const name = (getAttr(attrs, 'attributeName') || {}).value;
      const rep = ((getAttr(attrs, 'repeatCount') || {}).value || '').toLowerCase();
      if ((name === 'width' || name === 'height') && rep === 'indefinite') {
        errors.push({ code: 'WH_INDEFINITE', snippet: at('<animate attributeName="' + name + '" repeatCount="indefinite">'), why: 'width/height + repeatCount=indefinite 在 2022.3 后循环会失效，请改用有限次数' });
      }
    }
  }

  // ⑥ 顶层 svg viewBox 宽必须等于其 width 属性（画布 1:1）
  //
  // 2026-10-30 改：旧规则要求 viewBox 宽恒为 750，配套「width 677 +
  // height = viewBox高×677/750」把缩放比锁在 0.9027。但**微信对 foreignObject
  // 里的 HTML 不走 viewBox 缩放**（按 CSS px 直接渲染），于是 750px 内容落进
  // 677px 容器宽出 10.8%——真机两次反馈「展开时继续变大」都是这个根因。
  //
  // 现在画布宽 = width = 677，缩放比恒 1。规则相应改为「viewBox 宽必须等于
  // width 属性」：不一致就自带一个缩放比，正是放大的来源。
  {
    let depth = 0;
    const tags = findOpenTags(html);
    for (const t of tags) {
      if (t.tag === 'svg' && t.selfClose === false) {
        const wasTop = depth === 0;
        depth++;
        if (wasTop) {
          const attrs = parseAttrs(t.attrsRaw);
          const vb = (getAttr(attrs, 'viewBox') || {}).value || '';
          const wAttr = (getAttr(attrs, 'width') || {}).value || '';
          // viewBox="minX minY width height"：宽度是第 3 个值（索引 2），不是第一个。
          const parts = vb.trim().split(/[\s,]+/);
          const widthNum = (parts[2] || '').trim();
          const wNum = String(wAttr).trim();
          if (widthNum && wNum && widthNum !== wNum) {
            errors.push({
              code: 'VIEWBOX_WIDTH',
              snippet: at('<svg viewBox="' + vb + '" width="' + wAttr + '">'),
              why: 'viewBox 宽必须等于 svg 的 width 属性（当前 ' + widthNum + ' ≠ ' + wNum +
                '）。两者不一致就自带一个缩放比，而微信对 foreignObject 里的 HTML 不走 viewBox ' +
                '缩放，内容会比容器宽出一截（真机反馈「展开时继续变大」）。画布与 width 都用 677'
            });
          }
        }
      } else if (t.tag === '/svg') {
        if (depth > 0) depth--;
      }
    }
  }

  // ⑦ 图片 src 分类统计（mmbiz / dataURL / 需上传），仅统计，不报错。
  const images = classifyImages(html);

  // ⑦b 所有 <img> 必须带 `max-width:none !important`。
  //
  // 2026-10-31 真机反馈「图片没有占满阅读框」：微信的图片组件默认带
  // max-width:100%，且按**变换后**的容器宽度解析它——foreignObject 里的
  // 677px 图被视口变换（0.638）缩一次后，图片组件又缩一次，真机只剩 64%
  // 宽、右边一溜黑（HTML 侧的图不受影响，所以拖拽轮播一直通栏）。
  // 写死 max-width:none !important 让图保持显式宽度，只受一次变换。
  {
    const imgRe = /<img\b[^>]*>/gi;
    let m;
    while ((m = imgRe.exec(html)) !== null) {
      const styleAttr = getAttr(parseAttrs(m[0]), 'style');
      const s = (styleAttr ? styleAttr.value : '').replace(/\s+/g, '');
      if (!/max-width:none!important/i.test(s)) {
        errors.push({
          code: 'IMG_MAX_WIDTH',
          snippet: at(m[0].slice(0, 80)),
          why: '<img> 必须带 max-width:none !important——微信的图片组件按变换后的容器宽度解析 max-width:100%，foreignObject 里的图会被缩两次（真机只剩 64% 宽）。组件侧用 primitives.img / leafImg，已统一加',
        });
      }
    }
  }

  // ⑧ 文末必须有 <mp-style-type data-value="10000">。
  {
    const ok = /<mp-style-type\b[^>]*\bdata-value\s*=\s*["']?10000/i.test(html);
    if (!ok) {
      errors.push({ code: 'NO_MP_STYLE_TYPE', snippet: '(文末缺失)', why: '必须追加 <mp-style-type data-value="10000"> 启用微信特殊渲染' });
    }
  }

  // ⑨ <text> 内文字必须都用 <tspan leaf=""> 包裹，否则不渲染。
  {
    const textRe = /<text\b[^>]*>([\s\S]*?)<\/text>/gi;
    let m;
    while ((m = textRe.exec(html)) !== null) {
      const inner = m[1];
      const hasLeaf = /<tspan\b[^>]*\bleaf\s*=/.test(inner);
      const hasPlainText = /[^\s<]/.test(inner) && !hasLeaf;
      if (hasPlainText) {
        errors.push({ code: 'TEXT_NO_TSPAN_LEAF', snippet: at('<text>' + inner.slice(0, 30)), why: '<text> 内裸文本需包进 <tspan leaf="">，否则微信不渲染' });
      }
    }
  }

  // ⑩ 内联 style 总字节 ≤ 50000（微信样式预算）。
  {
    const re = /style\s*=\s*("([^"]*)"|'([^']*)')/gi;
    let total = 0;
    let m;
    while ((m = re.exec(html)) !== null) {
      total += (m[2] !== undefined ? m[2] : m[3]).length;
    }
    if (total > L.RAW.limits.styleBudgetChars) {
      errors.push({ code: 'STYLE_BUDGET', snippet: '内联 style 共 ' + total + ' 字节', why: '内联 style 总字节超过 50000 上限，可能被微信截断' });
    }
  }

  // ⑪ 不依赖 @media 断点（微信正文没有视口概念，@media 语义丢失）。
  {
    if (/@media/i.test(html)) {
      errors.push({ code: 'MEDIA_QUERY', snippet: at(/@media[\s\S]{0,40}/.exec(html)[0]), why: '@media 断点在微信正文无效，样式需无条件内联' });
    }
  }

  // ⑫ SMIL 动画属性必须落在白名单内。
  // 语义按元素区分，不能一律查 attributeName——调研 §三 那张表列名叫「可用 attributeName」，
  // 但 animateTransform 的 attributeName 恒为 transform（可动画维度在 type），
  // animateMotion 根本不用 attributeName（可动画维度在 path）。一律查 attributeName
  // 会把每一行合法的轮播代码误判为违规。
  {
    const tags = findOpenTags(html);
    for (const t of tags) {
      if (!L.isSmilElement(t.tag)) continue;
      // findOpenTags 已把 tag 小写化，这里统一用小写比较，不要写 'animateTransform'。
      const el = t.tag;
      const attrs = parseAttrs(t.attrsRaw);
      const name = (getAttr(attrs, 'attributeName') || {}).value;
      if (el === 'animatetransform') {
        if (name && name.toLowerCase() !== 'transform') {
          errors.push({
            code: 'SMIL_BAD_ATTRIBUTE_NAME', element: t.tag, attributeName: name,
            snippet: at('<' + t.tag + ' attributeName="' + name + '">'),
            why: '<animateTransform> 的 attributeName 只能是 transform，变换种类由 type 指定',
          });
        }
        const type = (getAttr(attrs, 'type') || {}).value;
        if (!type) {
          errors.push({
            code: 'SMIL_MISSING_TYPE', element: t.tag, snippet: at('<' + t.tag + '>'),
            why: '<animateTransform> 必须显式指定 type（translate/scale/rotate/skewX/skewY）',
          });
        } else if (!L.isTransformType(type)) {
          errors.push({
            code: 'SMIL_TYPE_NOT_ALLOWED', element: t.tag, type: type,
            snippet: at('<' + t.tag + ' type="' + type + '">'),
            why: 'animateTransform 不支持 type=' + type + '（白名单见 shared/wechat-limits.json smilTransformTypes）',
          });
        }
        continue;
      }
      if (el === 'animatemotion') {
        if (name) {
          errors.push({
            code: 'SMIL_UNEXPECTED_ATTRIBUTE_NAME', element: t.tag, attributeName: name,
            snippet: at('<' + t.tag + ' attributeName="' + name + '">'),
            why: '<animateMotion> 不用 attributeName，运动轨迹写在 path 上',
          });
        }
        const path = (getAttr(attrs, 'path') || {}).value;
        if (path && !L.isMotionAttr('path')) {
          errors.push({ code: 'SMIL_MOTION_ATTR_NOT_ALLOWED', snippet: at('<' + t.tag + ' path="...">'), why: 'animateMotion 的 path 不在白名单内' });
        }
        continue;
      }
      if (!name) continue;
      if (!L.isSmilAnimatable(t.tag, name)) {
        errors.push({ code: 'SMIL_ATTR_NOT_ALLOWED', element: t.tag, attributeName: name, snippet: at('<' + t.tag + ' attributeName="' + name + '">'), why: '该 SMIL 元素不允许动画 ' + name + '（白名单见 shared/wechat-limits.json）' });
      }
    }
  }

  // ⑬ HTML 侧的行内内容必须包在 <span leaf=""> 里（2026-10 真机定位的头号根因）
  //
  // 微信正文是 ProseMirror，它的 schema **只承认 leaf span 承载行内内容**。
  // 没被 leaf 包住的文字会退回**默认正文样式**——字号、行距、颜色全丢，
  // 看起来就是「一段普通段落」。同一批没被包住的 <img> 会被踢出容器、
  // 各自成为独立块，于是竖着排成一条。
  //
  // 真机症状（三个症状同源，此前被误当成三件事分别修）：
  //   · reveal / card-flip 的文案糊成一段正文
  //   · 轮播的图竖着排一条，横向滑动失效
  //
  // 规则来自官方排版 skill（gzh-design）的确定性校验器
  // scripts/validate_gzh_html.py，那里的规则是 ERROR 级，措辞是
  // 「全文没有任何 <span leaf=""> 包裹——粘贴到公众号后样式会大面积丢失」。
  //
  // 注意这与 SVG 的 <tspan leaf=""> 是**两套东西**：
  //   · <tspan leaf=""> 管 SVG 内的 <text>；
  //   · <span leaf="">  管 HTML 侧的行内内容（含 foreignObject 里的 HTML）。
  {
    const leafCount = (html.match(/<span\b[^>]*\bleaf\s*=/gi) || []).length;
    // 只在有中文正文时要求——纯图无文的产物不必强求。
    const hasText = /[一-鿿]/.test(html);
    // ★ 2026-10-31 修正：文字全在 SVG <text> 里时，不要求 HTML 侧 span leaf ★
    // 纯 SVG 卡片（card-flip / wipe-reveal 等，2026-10-31 起文字改原生
    // SVG <text><tspan leaf="">）没有 HTML 行内内容——SVG 文字的 leaf
    // 纪律由检查⑨（TEXT_NO_TSPAN_LEAF）管，这里再报就是误报
    // （参考文章：295 个 span leaf 管 HTML 文字 + 980 个 tspan leaf 管
    // SVG 文字，两套纪律各管各的）。
    // 判定：把 <text>…</text> 整段抠掉后再看有没有中文——抠完没有，
    // 说明中文全在 SVG 里，HTML 侧无行内文字，放行。
    //
    // ★ 2026-11-01 再修正：抠完 <text> 还要**剥掉全部标签（连属性）**再测 ★
    // 上一版只抠 <text> 段就测 CJK，属性值里的中文被当成了「中文正文」——
    // `aria-label="插图"`（image-card / svgBgCard 的无障碍标签，a4 参考文章
    // 76/76 全带）让纯图产物误报 NO_LEAF_SPAN。实验坐实：中文 aria 无 span
    // → 误报；英文 aria 无 span → 不报；无 aria 无 span → 不报；
    // 中文 aria 有 span → 不报。**规则错了不是产物错**——⑬ 的意图从第一条
    // 注释就是「只在有中文正文时要求」，属性值不是正文。
    // 剥标签后 <text> 外的 HTML 文字（<p>你好</p>）仍然算，防松动的方向没变。
    const htmlWithoutSvgText = html.replace(/<text\b[\s\S]*?<\/text>/gi, '');
    const textOnly = htmlWithoutSvgText.replace(/<[^>]*>/g, '');
    const hasHtmlText = /[一-鿿]/.test(textOnly);
    if (hasText && leafCount === 0 && hasHtmlText) {
      errors.push({
        code: 'NO_LEAF_SPAN',
        snippet: '(全文无 <span leaf="">)',
        why: '微信正文是 ProseMirror，只承认 leaf span 承载行内内容。文字与图片都要包进 <span leaf="">，否则样式大面积丢失（文字变成正文段落、图片被踢出容器竖排）。（文字全在 SVG <text> 里的纯 SVG 卡片不适用——那由 <tspan leaf=""> 管，见检查⑨）',
      });
    }
  }

  const styleBytes = (function () {
    const re = /style\s*=\s*("([^"]*)"|'([^']*)')/gi;
    let total = 0, m;
    while ((m = re.exec(html)) !== null) total += (m[2] !== undefined ? m[2] : m[3]).length;
    return total;
  })();

  const stats = {
    svgCount: (html.match(/<svg\b/gi) || []).length,
    imageCount: images.total,
    images: images,
    styleBytes: styleBytes,
    styleBudgetChars: L.RAW.limits.styleBudgetChars,
  };

  return { errors, warnings, stats };
}

module.exports = { validate, classifyImages, findOpenTags, parseAttrs };
