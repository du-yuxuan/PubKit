// weui 令牌一致性（parity）——面板与 popup 必须是同一套视觉语言。
//
// 背景：面板（plugin/content/content.js，注入到微信编辑器里）与扩展弹窗
// （plugin/popup/popup.html）是两处**各自内联**样式的实现。为什么不共用
// 一个文件：content script 的样式必须在**挂载之前同步注入**
// （docs/DOM_ANALYSIS.md §「样式注入必须在挂载之前」）——外部 CSS 要等
// fetch 回来，那一刻 root 还没有 position:relative，面板会退化成 static
// 参与正常布局（实测 root 被撑到 385×159px）。
//
// 所以选的是「**两处内联 + 单测守 parity**」这条路：本文件那张
// CANONICAL 表就是**唯一事实源**，它同时断言
//   ① 每一档字值 = weui@2.6.26 的官方值（不是我们自创的配色）
//   ② content.js 与 popup.html 两处字值**逐条相同**
//   ③ 深色主题的残留（sheen / 衬线标题 / 等宽元信息 / 钴蓝石墨底）已清干净
//   ④ 两处都带 MIT 授权与版本钉（vendor 了字值就得说清出处）
//
// 字值来源：weui@2.6.26（MIT，https://github.com/weui/weui）设计令牌表的
// **最小子集**。不含 weui 的完整 CSS 包，也没有运行时 CDN 依赖。
const fs = require('fs');
const H = require('./harness.js');

const contentSrc = fs.readFileSync('../plugin/content/content.js', 'utf8');
const popupSrc = fs.readFileSync('../plugin/popup/popup.html', 'utf8');
const popupJs = fs.readFileSync('../plugin/popup/popup.js', 'utf8');

// ── 唯一事实源：weui 2.6.26 官方字值 ──────────────────────────────
const CANONICAL = {
  // weui --weui-WHITE / 页面底
  '--mpi-bg': '#FFFFFF',
  '--mpi-page': '#EDEDED',
  // 输入框 / 次级填充底
  '--mpi-surface': '#F7F7F7',
  '--mpi-surface-2': '#F7F7F7',
  // weui --weui-SEPARATOR-0 / -1
  '--mpi-line': 'rgba(0,0,0,0.1)',
  '--mpi-line-strong': 'rgba(0,0,0,0.15)',
  // weui --weui-FG-0 / -1 / -2
  '--mpi-ink': 'rgba(0,0,0,0.9)',
  '--mpi-ink-2': 'rgba(0,0,0,0.55)',
  '--mpi-ink-3': 'rgba(0,0,0,0.3)',
  // weui --weui-BRAND / -120
  '--mpi-accent': '#07C160',
  '--mpi-accent-soft': '#38CD7F',
  '--mpi-accent-dim': 'rgba(7,193,96,0.1)',
  '--mpi-on-accent': '#FFFFFF',
  // weui --weui-LINK
  '--mpi-link': '#576B95',
  // weui 圆角 / 动效
  '--mpi-radius-sm': '4px',
  '--mpi-radius': '8px',
  '--mpi-radius-lg': '8px',
  '--mpi-ease': 'cubic-bezier(.22,1,.36,1)',
  // weui 系统字体栈（代码输入框保留等宽）
  '--mpi-font': '-apple-system,BlinkMacSystemFont,"Helvetica Neue",Helvetica,Segoe UI,Arial,Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
  '--mpi-font-mono': 'ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace',
  // weui --weui-RED / --weui-ORANGE
  '--mpi-danger': '#FA5151',
  '--mpi-danger-dim': 'rgba(250,81,81,0.1)',
  '--mpi-warn': '#FA9D3B',
  '--mpi-warn-dim': 'rgba(250,157,59,0.1)',
  // 工具条入口按钮那组（微信官方规格，verify13 ⑫-B 钉住）
  '--mpi-wx-accent': '#07C160',
  '--mpi-accent-weak': '#e8f8ef',
  '--mpi-wx-ring': '0 0 0 2px rgba(7,193,96,0.2)',
  '--mpi-ring': '0 0 0 2px rgba(7,193,96,0.2)'
};

// 深色主题时代的字值/令牌：全部应该已经从两处消失。
const DARK_LEFTOVERS = [
  '--mpi-sheen',          // 左上 sheen 渐变
  '--mpi-font-serif',     // 宋体标题栈
  '0C0D10',               // 石墨底
  '6E9BFF',               // 钴蓝强调色
  'A9C4FF',               // 钴蓝浅档
  'ECEDEF',               // 浅色文字
  '9C9DA6',
  '83848E',
  '131418',
  'FF8A7A',               // 深色底上的红
  'F5C344',               // 深色底上的黄
  'Songti SC'             // 衬线标题
];

// 抽出一段源码里所有 `--mpi-xxx: value;` 声明。
// 只认声明（冒号），不认 var(--mpi-xxx) 的引用。
function tokens(src) {
  const out = {};
  const re = /(--mpi-[a-z0-9-]+)\s*:\s*([^;{}]+);/gi;
  let m;
  while ((m = re.exec(src))) {
    out[m[1].toLowerCase()] = m[2].trim().replace(/\s+/g, ' ');
  }
  return out;
}

const norm = v => String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase();

const contentTokens = tokens(contentSrc);
const popupTokens = tokens(popupSrc);

console.log('--- A: 字值 = weui 2.6.26 官方值（content.js）---');
for (const name of Object.keys(CANONICAL)) {
  H.check('content.js ' + name, norm(contentTokens[name]), norm(CANONICAL[name]));
}
console.log('--- B: 字值 = weui 2.6.26 官方值（popup.html）---');
for (const name of Object.keys(CANONICAL)) {
  H.check('popup.html ' + name, norm(popupTokens[name]), norm(CANONICAL[name]));
}

console.log('--- C: 两处 parity（逐条相同）---');
const contentNames = Object.keys(contentTokens).sort();
const popupNames = Object.keys(popupTokens).sort();
H.check('content.js 的令牌集合与事实源一致',
  contentNames.join(','), Object.keys(CANONICAL).sort().join(','));
H.check('popup.html 的令牌集合与事实源一致',
  popupNames.join(','), Object.keys(CANONICAL).sort().join(','));
for (const name of Object.keys(CANONICAL)) {
  H.check('parity ' + name, norm(contentTokens[name]), norm(popupTokens[name]));
}

console.log('--- D: 深色主题残留已清干净 ---');
for (const needle of DARK_LEFTOVERS) {
  H.checkNotContains('content.js 不含「' + needle + '」', contentSrc, needle);
  H.checkNotContains('popup.html 不含「' + needle + '」', popupSrc, needle);
}
H.checkNotContains('content.js 面板底不再叠 sheen 渐变',
  contentSrc, 'linear-gradient(150deg');
H.checkNotContains('popup.html 页面底不再叠 sheen 渐变',
  popupSrc, 'linear-gradient(150deg');

console.log('--- E: vendor 出处（MIT + 版本钉）---');
for (const [label, src] of [['content.js', contentSrc], ['popup.html', popupSrc]]) {
  H.checkContains(label + ' 注明 weui 版本钉 2.6.26', src, 'weui@2.6.26');
  H.checkContains(label + ' 注明 MIT 授权', src, 'MIT');
  H.checkContains(label + ' 注明上游仓库', src, 'github.com/weui/weui');
  H.checkNotContains(label + ' 没有运行时 CDN 依赖', src, '//unpkg.com');
  H.checkNotContains(label + ' 没有 jsdelivr 依赖', src, 'cdn.jsdelivr.net');
}

console.log('--- F: 面板与 popup 都用同一套绿色 ---');
H.checkContains('content.js 主按钮用品牌绿 var(--mpi-accent)', contentSrc,
  'background: var(--mpi-accent);');
H.checkContains('popup.html 主按钮用品牌绿 var(--mpi-accent)', popupSrc,
  'background: var(--mpi-accent);');

console.log('--- G: UI 里没有彩色 emoji（单色 SVG / 文字才配 weui）---');
//
// 彩色 emoji 是**系统彩色字形**：✉️ 落在微信绿实心按钮上是个粉红/蓝色
// 小信封，跟 weui 的单色语言打架，而且各平台长相还不一样。所以三处 UI
// 文件里一律不许出现「emoji 呈现」的字符：
//   U+2709 ✉ / U+2705 ✅（默认就是 emoji 呈现）
//   U+FE0F 变体选择符-16（把 ⚠ 之类**强制**成彩色 emoji）
// 注释里的不算（注释里的 ⚠ 只是行内标记，读者看不见）。
const COLOR_EMOJI = /[✉✅️]/;
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
for (const [label, src] of [
  ['content.js', contentSrc],
  ['popup.html', popupSrc],
  ['popup.js', popupJs]
]) {
  const body = stripComments(src);
  H.check(label + ' 没有彩色 emoji（✉ / ✅ / VS16）',
    COLOR_EMOJI.test(body) ? false : true, true);
}
// 面板与弹窗的图标一律是**单色 SVG**（stroke=currentColor，跟文字同色）。
H.checkContains('content.js 图标走 currentColor 单色 SVG', contentSrc,
  'stroke="currentColor"');
H.checkContains('popup.html 图标走 currentColor 单色 SVG', popupSrc,
  'stroke="currentColor"');

H.summary();
