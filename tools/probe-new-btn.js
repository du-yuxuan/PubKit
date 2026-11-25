// 一次性探针：在真实后台页面里渲染当前代码的工具条按钮，
// 量出实际渲染值并截图，确认「不灰」且「在导入文档那组」。用完即删。
const fs = require('fs');
const { execFileSync } = require('child_process');

const src = fs.readFileSync(__dirname + '/../plugin/content/content.js', 'utf8');

function extractRule(selector) {
  const s = src.indexOf(selector);
  if (s < 0) throw new Error('no rule: ' + selector);
  const open = src.indexOf('{', s);
  const close = src.indexOf('}', open);
  return src.slice(s, close + 1);
}

const css = [
  extractRule('#mp-injector-root .mpi-toolbar-btn {'),
  extractRule('#mp-injector-root .mpi-toolbar-btn svg {'),
  extractRule('#mp-injector-root .mpi-toolbar-btn:hover {'),
  extractRule('#mp-injector-root .mpi-toolbar-btn:hover svg {'),
  extractRule('#mp-injector-root .mpi-toolbar-label {'),
  extractRule('#mp-injector-root .mpi-toolbar-btn[aria-expanded="true"] {'),
  extractRule('#mp-injector-root .mpi-toolbar-btn[aria-expanded="true"] svg {')
].join('\n');

const code = `
(function () {
  var st = document.createElement('style');
  st.textContent = ${JSON.stringify(css)};
  document.head.appendChild(st);

  // 复刻真实结构：挂到「导入文档」那一组 ul.media_extra_list 里
  var list = document.querySelector('.media_extra_inner') || document.querySelector('ul.media_extra_list');
  if (!list) return JSON.stringify({ err: 'no media_extra_list' });

  var root = document.createElement('div');
  root.id = 'mp-injector-root';
  root.style.display = 'inline-flex';
  root.style.position = 'relative';
  root.style.marginLeft = '12px';
  root.style.listStyle = 'none';

  var btn = document.createElement('button');
  btn.id = 'mpi-toggle-btn';
  btn.className = 'mpi-toolbar-btn';
  btn.type = 'button';
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l1.8 5.4L19 9.2l-5.2 1.8L12 16.4l-1.8-5.4L5 9.2l5.2-1.8z"></path><path d="M18.5 14.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"></path></svg><span class="mpi-toolbar-label">排版注入</span>';
  root.appendChild(btn);
  list.appendChild(root);

  var cs = getComputedStyle(btn);
  var svg = btn.querySelector('svg');
  var scs = getComputedStyle(svg);
  var lcs = getComputedStyle(btn.querySelector('.mpi-toolbar-label'));
  var r = btn.getBoundingClientRect();
  var sr = svg.getBoundingClientRect();

  var official = document.getElementById('js_import_file');
  var or = official ? official.getBoundingClientRect() : null;

  return JSON.stringify({
    btnRect: { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    svgRect: { w: Math.round(sr.width), h: Math.round(sr.height) },
    btnBg: cs.backgroundColor,
    svgBg: scs.backgroundColor,
    svgW: scs.width, svgH: scs.height,
    textColor: lcs.color,
    btnColor: cs.color,
    fontSize: cs.fontSize,
    gap: cs.gap,
    officialRect: or ? { l: Math.round(or.left), w: Math.round(or.width), h: Math.round(or.height) } : null,
    officialBg: official ? getComputedStyle(official).backgroundColor : null,
    // 我们与官方按钮之间是否被挤开
    gapToOfficial: (or && r.left >= or.right) ? Math.round(r.left - or.right) : (or ? 'overlap' : null)
  });
})()
`;

const req = '/tmp/wb-probe-' + Date.now() + '.json';
fs.writeFileSync(req, JSON.stringify({ action: 'evaluate', args: { code }, session: 'mp-now' }));
try {
  const out = execFileSync('curl', ['-s', '-m', '60', '-X', 'POST', 'http://127.0.0.1:10086/command',
    '-H', 'Content-Type: application/json', '--data-binary', '@' + req], { encoding: 'utf8' });
  console.log(out);
} finally {
  fs.unlinkSync(req);
}
