const H = require('./harness.js');
const w = H.makeDom();
// 官方 JSAPI 可用（真机的注入路径）。产物含 <svg>，若走回退路径会被
// 微信 schema 丢弃 —— content.js 会主动拦下并报错，那是正确行为，
// 但这个套件要测的是「CSS 内联化后内容进不进得去」。
w.__jsApi.available = true;
H.load(w, '../plugin/content/content.js');
const doc = w.document;
const ta = doc.getElementById('mpi-html-input');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Realistic WeChat article HTML with @media, nested CSS, SVG animation,
// comments, string-with-braces, pseudo selectors, and an unusual image mix.
const article = [
  '<!DOCTYPE html><html><head><style>',
  '/* main styles */',
  '.wrap { max-width: 677px; margin: 0 auto; font-family: -apple-system, sans-serif; }',
  '.wrap h2 { font-size: 20px; color: #333; }',
  '.wrap p  { line-height: 1.75; color: #3f3f3f; font-size: 15px; }',
  '.card { border-radius: 8px; background: #fafafa; }',
  '.card .title { font-weight: 600; }',
  '.card:hover .title { color: #07c160; }',
  '@media (max-width: 480px) { .wrap { padding: 0 12px; } .wrap p { font-size: 14px; } }',
  '@supports (display: grid) { .card { display: grid; } }',
  '@keyframes spin { from { transform: rotate(0) } to { transform: rotate(360deg) } }',
  '@font-face { font-family: X; src: url("x.woff2"); }',
  '.quote::before { content: "{"; }',
  '.quote::after  { content: "}"; }',
  '.a, .b, .c { padding: 4px; }',
  '.nested { color: teal; .inner { color: navy; } }',
  '</style></head><body>',
  '<div class="wrap">',
  '  <h2 class="title">标题</h2>',
  '  <p>正文段落</p>',
  '  <div class="card"><div class="title">卡片标题</div></div>',
  '  <div class="quote">引用</div>',
  '  <div class="a">A</div><div class="b">B</div><div class="c">C</div>',
  '  <div class="nested"><div class="inner">嵌套</div></div>',
  '  <svg viewBox="0 0 100 100" width="100"><rect id="r" class="s" x="10" y="10" width="80" height="80" fill="#07c160"><animate attributeName="opacity" from="0" to="1" dur="2s" repeatCount="indefinite"/></rect><text x="50" y="55">动</text></svg>',
  '  <img src="https://mmbiz.qpic.cn/already.jpg" alt="already">',
  '  <img src="https://example.com/remote.png" alt="remote">',
  '  <img src="./img/local.jpg" alt="local">',
  '</div>',
  '</body></html>'
].join('\n');

(async () => {
  ta.value = article;
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(900);

  const st = w.__mpInjector.getState();
  // NOTE: getState().processedHtml is truncated to 100 chars for the console,
  // so run the assertions against the real pipeline output instead.
  const html = st.processedHtml;
  console.log('--- processed length:', html.length);

  H.checkNotContains('style tag removed', html, '<style');
  H.checkNotContains('DOCTYPE removed', html, 'DOCTYPE');
  H.checkNotContains('head removed', html, '<head');
  H.checkContains('h2 got color', html, 'color: #333');
  H.checkContains('h2 got font-size', html, 'font-size: 20px');
  H.checkContains('p got line-height', html, 'line-height: 1.75');
  H.checkContains('card border-radius', html, 'border-radius: 8px');
  H.checkContains('card .title descendant', html, 'font-weight: 600');
  // shorthand expansion now lands longhands, matching the real cascade
  H.checkContains("@media inner applied (left)", html, "padding-left: 12px");
  H.checkContains("@media inner applied (right)", html, "padding-right: 12px");
  H.checkNotContains("@media inner applied (no shorthand)", html, "padding: 0 12px");
  H.checkContains('@supports inner applied', html, 'display: grid');
  H.checkContains('keyframes dropped', html.indexOf('@keyframes') >= 0 ? 'yes' : 'no', 'no');
  H.checkContains('font-face dropped', html.indexOf('font-family: X') >= 0 ? 'yes' : 'no', 'no');
  H.checkContains('brace-content preserved', html, 'quote');
  H.checkNotContains('literal url($1) gone', html, 'url($1)');
  H.checkContains("a got padding (left)", html, "padding-left: 4px");
  H.checkContains('nested inner flattened', html, 'color: navy');

  // SVG
  H.checkContains('svg rect kept', html, '<rect');
  H.checkContains('animate kept', html, '<animate');
  H.checkNotContains('svg id removed', html, 'id="r"');
  H.checkNotContains('svg class removed', html, 'class="s"');
  H.checkContains('tspan leaf', html, '<tspan leaf="">');

  // classification
  const c = st.classified;
  H.check('skip count', c.skip.length, 1);
  H.check('remote count', c.remote.length, 1);
  H.check('remote filename', c.remote[0].filename, 'remote.png');
  H.check('local count', c.local.length, 1);
  H.check('local filename', c.local[0].filename, 'local.jpg');
  H.check('no dataUrl', c.dataUrl.length, 0);

  // the already-uploaded mmbiz image must NOT be touched
  H.checkContains('mmbiz src untouched', html, 'https://mmbiz.qpic.cn/already.jpg');

  // image section state: remote failed (no chrome mock) + local pending
  H.check('image section visible', doc.getElementById('mpi-image-section').style.display, 'block');
  H.check('rows = remote + local', doc.getElementById('mpi-image-list').children.length, 2);
  H.check('local actions visible', doc.getElementById('mpi-image-actions').style.display, 'flex');
  H.check('inject disabled (local pending)', doc.getElementById('mpi-inject-btn').disabled, true);

  // skip local -> inject enabled
  doc.getElementById('mpi-skip-local-btn').click();
  await sleep(60);
  H.check('inject enabled after skip', doc.getElementById('mpi-inject-btn').disabled, false);

  // inject and verify final HTML reaches editor
  doc.getElementById('mpi-inject-btn').click();
  await sleep(120);
  const ed = w.__pm.innerHTML;
  H.checkContains('editor has h2', ed, '标题');
  H.checkContains('editor has inline styles', ed, 'color: #333');
  H.checkContains('editor has svg', ed, '<svg');
  H.checkNotContains('editor dropped local img', ed, 'local.jpg');
  H.checkContains('editor kept mmbiz img', ed, 'mmbiz.qpic.cn/already.jpg');

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
