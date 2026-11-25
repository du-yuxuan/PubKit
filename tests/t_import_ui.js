// 「导入 HTML」入口 + 工具条按钮官方样式 的回归。
//
// 两个需求各自的判据：
//
// ① 排版注入要能**导入 HTML 文件**（不只是粘贴代码）
//    交互对齐微信官方「导入文档」：选文件 → 读进面板 → 走同一条处理管线。
//
// ② 工具条入口按钮要跟微信官方「导入文档」那个按钮同一套视觉。
//    规格来自真实后台实测（2026-10-24，#js_import_file / .media_extra_item）：
//      高度 36px、**无边框**、圆角 0、**按钮本身透明**（灰底只托住
//      24×24 的图标方块）、字色 rgb(53,53,53)、图标 24×24 居中
//    这里断言的是「规格值」，不是「截图好看」——规格变了测试就该红。
const H = require('./harness.js');
const w = H.makeDom();
const r = H.load(w, '../plugin/content/content.js');
const doc = w.document;
const sleep = ms => new Promise(res => setTimeout(res, ms));

// ── 样式表读取工具（与 t_ui_render.js 同一套做法）──
//
// ruleCssText：按选择器**精确**取规则的原始文本。
// 为什么不用 rule.style：jsdom 的 CSSStyleDeclaration 属性枚举不可靠——
// `background: rgba(...) url(...) no-repeat ...` 这种复合简写、`color: #fff`
// 这种短写法都可能拿不到值。cssText 是原始文本，稳。
function ruleCssText(selector) {
  for (const sheet of doc.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) {
      if (rule.selectorText === selector) return rule.cssText;
    }
  }
  return '';
}

function findRule(needle) {
  for (const sheet of doc.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) {
      if (rule.selectorText && rule.selectorText.indexOf(needle) >= 0) return rule;
    }
  }
  return null;
}
function ruleStyle(needle) {
  const rule = findRule(needle);
  if (!rule || !rule.style) return null;
  const out = {};
  for (let i = 0; i < rule.style.length; i++) {
    const p = rule.style[i];
    out[p] = rule.style.getPropertyValue(p).trim();
  }
  return out;
}

// ══════════════════════════════════════════════════════
// A. 「导入 HTML」按钮存在且能读文件
// ══════════════════════════════════════════════════════
console.log('--- A: 导入 HTML ---');

const importBtn = doc.getElementById('mpi-import-html-btn');
H.checkTrue('A: 导入 HTML 按钮存在', !!importBtn);
H.check('A: 按钮 type=button', importBtn && importBtn.getAttribute('type'), 'button');
H.checkTrue('A: 按钮在 HTML 内容标签行里', !!(importBtn && importBtn.closest('.mpi-label-row')));
H.checkTrue('A: 按钮文本是「导入 HTML」', !!(importBtn && /导入\s*HTML/.test(importBtn.textContent || '')));
H.checkTrue('A: 按钮有图标（svg）', !!(importBtn && importBtn.querySelector('svg')));
H.checkTrue('A: 按钮有 title 提示', !!(importBtn && /HTML/.test(importBtn.getAttribute('title') || '')));
H.checkTrue('A: 标签行里 label 的 for 指向 textarea',
  doc.querySelector('.mpi-label-row label[for="mpi-html-input"]') !== null);
H.checkTrue('A: textarea 的 placeholder 提到「导入 HTML」',
  /导入\s*HTML/.test(doc.getElementById('mpi-html-input').getAttribute('placeholder') || ''));

// ══════════════════════════════════════════════════════
// B. 读文件：真的把 .html 内容读进面板并走处理管线
// ══════════════════════════════════════════════════════
console.log('--- B: 读文件进管线 ---');

async function fileTests() {
// 造一个假的文件选择器：content.js 里 input.onchange 读 input.files。
// 这里直接驱动 onchange，验证「读到的文本进了 htmlInput 且 processedHtml 更新」。
const htmlInput = doc.getElementById('mpi-html-input');
const api = w.__mpInjector;

const sample = '<section style="color:#333"><p>来自文件的正文</p>' +
  '<svg viewBox="0 0 750 400"><animate attributeName="opacity" values="0;1" dur="2s"/></svg></section>';

let capturedInput = null;
// 拦截 document.createElement('input')，把 file input 抓下来，
// 然后手动喂 files + 触发 onchange。
const origCreate = doc.createElement.bind(doc);
doc.createElement = function (tag, ...rest) {
  const el = origCreate(tag, ...rest);
  if (String(tag).toLowerCase() === 'input') capturedInput = el;
  return el;
};

// 点按钮 → 它会 createElement('input') + input.click()
// jsdom 里 input.click() 不弹窗也不报错，直接忽略即可。
importBtn.click();
H.checkTrue('B: 点按钮后创建了 file input', !!capturedInput);
H.checkTrue('B: file input 的 accept 收 html', capturedInput && /\.(html|htm)/.test(capturedInput.accept || ''));
H.check('B: file input 的 type=file', capturedInput && capturedInput.type, 'file');

// 造一个 File 并触发 onchange
const FileCtor = w.File;
const file = new FileCtor([sample], 'article.html', { type: 'text/html' });
Object.defineProperty(capturedInput, 'files', { value: [file], configurable: true });
capturedInput.onchange();
await sleep(600);

H.check('B: 文件内容进了 HTML 输入框', htmlInput.value, sample);
H.checkTrue('B: processedHtml 已更新（走过了处理管线）', api.getState().processedHtmlLength > 0);
H.checkTrue('B: 注入按钮已可用', !doc.getElementById('mpi-inject-btn').disabled);

// BOM：UTF-8 with BOM 的文件开头有 U+FEFF，不去掉会在正文最前面多一个空白。
const bomFile = new FileCtor(['﻿<p>BOM 测试</p>'], 'bom.html', { type: 'text/html' });
Object.defineProperty(capturedInput, 'files', { value: [bomFile], configurable: true });
capturedInput.onchange();
await sleep(500);
H.checkTrue('B: BOM 被剥掉（正文不以 U+FEFF 开头）', htmlInput.value.charCodeAt(0) !== 0xFEFF);
H.checkTrue('B: BOM 文件内容确实读进来了', /BOM 测试/.test(htmlInput.value));

// 空文件不应把面板清成一句话
const emptyFile = new FileCtor(['   \n  '], 'empty.html', { type: 'text/html' });
const beforeEmpty = htmlInput.value;
Object.defineProperty(capturedInput, 'files', { value: [emptyFile], configurable: true });
capturedInput.onchange();
await sleep(500);
H.check('B: 空白文件不覆盖已有内容', htmlInput.value, beforeEmpty);
}

// ══════════════════════════════════════════════════════
// C. 工具条入口按钮 = 微信官方「导入文档」规格
// ══════════════════════════════════════════════════════
console.log('--- C: 入口按钮官方规格 ---');

const btn = doc.getElementById('mpi-toggle-btn');
H.checkTrue('C: 工具条按钮存在', !!btn);

const tb = ruleStyle('#mp-injector-root .mpi-toolbar-btn');
H.checkTrue('C: 找到 .mpi-toolbar-btn 样式规则', !!tb);
if (tb) {
  // 官方实测值（#js_import_file / .media_extra_item）：
  //   56×36、背景 rgba(0,0,0,0.03)、无边框无圆角、font-size:0、
  //   图标是 **background-image**（24×24 data URI，fill 固定 #4a4a51），
  //   文字靠 <a class="weui-desktop-tooltip"> hover 才显示
  H.check('C: 宽度 56px（官方同款）', tb.width, '56px');
  H.check('C: 高度 36px（官方同款）', tb.height, '36px');
  // jsdom 把 0 序列化成 '0'，真实浏览器是 '0px'——两种都算「无边框」。
  const borderW = tb['border-top-width'] || tb.border || '';
  H.check('C: 无边框（官方同款）', /^0(px)?( none)?$/.test(borderW) || borderW === '0', true);
  H.check('C: 圆角 0（官方同款）', tb['border-radius'], '0');
  // 背景 = 淡灰底 + 图标 data URI（与官方同一套画法）
  const bgText = ruleCssText('#mp-injector-root .mpi-toolbar-btn');
  // 这几条用 checkContains 而不是 check+正则：正则里的 \s \. 在不同写法下
  // 转义容易走样，而 background 这组是**原始文本**，直接按子串找最稳，
  // 也不会被换行/空格排版影响。
  //
  // 注意这里断言的是 **longhand**（background-color / background-image /
  // background-repeat / background-position / background-size 各自一条），
  // 不是 background 简写——简写里 `/ <size>` 后面只能跟尺寸，写成
  // `/ auto padding-box border-box` 整条声明会被浏览器判非法而整体丢弃。
  H.checkContains('C: 背景含淡灰底 rgba(0,0,0,0.03)', bgText, 'rgba(0, 0, 0, 0.03)');
  H.checkContains('C: 图标走 background-image（与官方同一套画法）',
    bgText, 'url("data:image/svg+xml');
  H.checkContains('C: 图标颜色固定 #4a4a51（不跟字色走）', bgText, '%234a4a51');
  H.checkContains('C: 图标不重复（background-repeat: no-repeat）',
    bgText, 'background-repeat: no-repeat');
  H.checkContains('C: 图标居中（background-position: 50% 50%）',
    bgText, 'background-position: 50% 50%');
  H.checkContains('C: 图标 24×24（background-size: 24px 24px）',
    bgText, 'background-size: 24px 24px');
  // background 简写里带 size + padding-box/border-box 是**非法**的组合，
  // 浏览器会把整条声明丢弃（底色和图标一起消失）。守住 longhand。
  H.checkNotContains('C: 不用 background 简写（slash 后不能跟 box 值）',
    bgText, 'padding-box border-box');
  H.check('C: 字色 rgb(53,53,53)（官方同款）', tb.color, 'rgb(53, 53, 53)');
  // 文字隐藏（同官方 font-size:0），靠 tooltip 说明
  H.check('C: 字号 0（文字隐藏，靠 tooltip）', tb['font-size'], '0');
  // jsdom 不展开简写：只给 'padding: 0'，没有 padding-left。
  const padParts = (tb.padding || '').split(/\s+/);
  const padL = tb['padding-left'] || padParts[1] || padParts[0];
  H.check('C: 水平内边距 0px（padding: 0）', padL, '0');
}

// 展开态：底色换成微信淡绿（图标是背景图，不跟字色走）
const openRule = ruleStyle('#mp-injector-root .mpi-toolbar-btn[aria-expanded="true"]');
H.checkTrue('C: 找到展开态样式规则', !!openRule);
if (openRule) {
  H.check('C: 展开态底色是微信淡绿（--mpi-accent-weak）',
    openRule['background-color'], 'var(--mpi-accent-weak)');
}

// tooltip：官方那套（深灰底白字，在按钮下方，带一个朝上的箭头）
const tipRule = ruleStyle('#mp-injector-root .mpi-tooltip');
H.checkTrue('C: 找到 tooltip 样式规则', !!tipRule);
if (tipRule) {
  H.check('C: tooltip 底色 rgb(85,85,86)（官方同款）',
    tipRule.background || tipRule['background-color'], 'rgb(85, 85, 86)');
  H.checkContains('C: tooltip 字色白色', ruleCssText('#mp-injector-root .mpi-tooltip'), 'color: #fff');
  H.check('C: tooltip 字号 12px', tipRule['font-size'], '12px');
  H.check('C: tooltip 高 24px', tipRule.height, '24px');
  H.check('C: tooltip 默认隐藏（opacity 0）', tipRule.opacity, '0');
  H.check('C: tooltip 默认 visibility hidden', tipRule.visibility, 'hidden');
  H.check('C: tooltip 在按钮下方（top 36px）', tipRule.top, '36px');
  // 官方气泡是**居中**在按钮上的：left 28px（按钮宽 56 的一半）
  // + translateX(-32px)（气泡宽 64 的一半）
  H.check('C: tooltip 居中（left 28px = 按钮宽一半）', tipRule.left, '28px');
  H.check('C: tooltip 用 translateX(-32px) 居中（气泡宽 64 的一半）',
    tipRule.transform, 'translateX(-32px)');
  // 官方气泡与按钮之间留 10px 间距（jsdom 可能序列化成 "10px 0 0" 或 "10px 0px 0px"）
  H.checkTrue('C: tooltip 与按钮间距 10px（margin-top）',
    /^10px\s+0(px)?\s+0(px)?$/.test(tipRule.margin || ''), String(tipRule.margin));
}
// 朝上的箭头：官方是 ::before 的 0×0 方块 + border 三角
const tipBefore = ruleStyle('#mp-injector-root .mpi-tooltip::before');
H.checkTrue('C: 找到 tooltip 箭头（::before）样式规则', !!tipBefore);
if (tipBefore) {
  // jsdom 把 width:0 序列化成 '0'，真实浏览器是 '0px'——两种都算 0。
  H.checkTrue('C: 箭头是 0×0 的方块（用 border 画三角）',
    (tipBefore.width === '0' || tipBefore.width === '0px') &&
    (tipBefore.height === '0' || tipBefore.height === '0px'),
    tipBefore.width + 'x' + tipBefore.height);
  H.check('C: 箭头在气泡上方（top -10px）', tipBefore.top, '-10px');
  H.check('C: 箭头横向居中（left 32px）', tipBefore.left, '32px');
  H.checkContains('C: 箭头用 border 三角画',
    ruleCssText('#mp-injector-root .mpi-tooltip::before'), 'border: 5px solid transparent');
  H.checkContains('C: 箭头颜色跟气泡一致',
    ruleCssText('#mp-injector-root .mpi-tooltip::before'), 'border-bottom-color: rgb(85, 85, 86)');
}
// hover 时出现
const tipHover = ruleStyle('#mp-injector-root .mpi-toolbar-btn:hover .mpi-tooltip');
H.checkTrue('C: 找到 tooltip 的 hover 规则', !!tipHover);
if (tipHover) {
  H.check('C: hover 时 tooltip 出现（opacity 1）', tipHover.opacity, '1');
  H.check('C: hover 时 tooltip 可见（visibility visible）', tipHover.visibility, 'visible');
}

// 按钮里必须真的放了 tooltip 元素
const btnHtml = (doc.getElementById('mpi-toggle-btn') || {}).innerHTML || '';
H.checkTrue('C: 按钮里有 tooltip 元素', /mpi-tooltip/.test(btnHtml));
H.checkTrue('C: tooltip 的文字是「排版注入」', /排版注入/.test(btnHtml));

// ══════════════════════════════════════════════════════
// D. 紧凑/中性按钮样式（导入 HTML 按钮用）
// ══════════════════════════════════════════════════════
console.log('--- D: 导入按钮样式 ---');

const quiet = ruleStyle('#mp-injector-root .mpi-btn-quiet');
H.checkTrue('D: 找到 .mpi-btn-quiet 规则', !!quiet);
if (quiet) {
  // weui 主题：面板用 --mpi-surface（浅灰 #F7F7F7）+ 分隔线边框，
  // 字色 --mpi-ink-2——不是微信工具条那层 rgba(0,0,0,0.03)（白底上等于没有）。
  H.check('D: 底色用 --mpi-surface（PubKit 面色，不再是微信浅灰）',
    quiet.background || quiet['background-color'], 'var(--mpi-surface)');
  H.check('D: 字色 --mpi-ink-2', quiet.color, 'var(--mpi-ink-2)');
}

const compact = ruleStyle('#mp-injector-root .mpi-btn-compact');
H.checkTrue('D: 找到 .mpi-btn-compact 规则', !!compact);
if (compact) {
  H.check('D: 紧凑按钮不撑满（flex 0 0 auto）', compact.flex, '0 0 auto');
  H.check('D: 紧凑按钮字号 13px', compact['font-size'], '13px');
}

const labelRow = ruleStyle('#mp-injector-root .mpi-label-row');
H.checkTrue('D: 找到 .mpi-label-row 规则', !!labelRow);
if (labelRow) {
  H.check('D: 标签行是 flex 布局', labelRow.display, 'flex');
}

// ══════════════════════════════════════════════════════
// E. 样式作用域没被破坏
// ══════════════════════════════════════════════════════
console.log('--- E: 作用域 ---');
// 作用域检查：每条规则的**第一个选择器**必须锚在插件自己的 id 上。
// 锚点可以是 #mp-injector-root，也可以是 #mp-injector-sidebar（面板自己的
// id）——id 选择器天然唯一，不会撞到宿主页面的同名类。
const OWN_IDS = ['#mp-injector-root', '#mp-injector-sidebar'];
const leaked = [];
for (const sheet of doc.styleSheets) {
  let rules;
  try { rules = sheet.cssRules; } catch (e) { continue; }
  for (const rule of rules) {
    if (!rule.selectorText) continue;
    const first = rule.selectorText.split(',')[0].trim();
    if (!OWN_IDS.some(id => first.indexOf(id) === 0)) leaked.push(rule.selectorText);
  }
}
H.check('E: 所有选择器都以 #mp-injector-root 开头', leaked.length, 0);

fileTests().then(() => H.summary());
