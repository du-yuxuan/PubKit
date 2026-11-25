const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const doc = w.document;
const ta = doc.getElementById('mpi-html-input');

(async () => {
  // ---- CSS inlining + SVG sanitize + no images ----
  ta.value = '<div class="a"><p style="color:blue">hi</p></div><style>.a p { font-weight: bold }</style>';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 600));

  const st = w.__mpInjector.getState();
  H.check('classified no images', st.classified && st.classified.dataUrl.length === 0 && st.classified.remote.length === 0 && st.classified.local.length === 0, true);
  H.check('image section hidden', doc.getElementById('mpi-image-section').style.display, 'none');
  H.check('inject enabled after valid input', doc.getElementById('mpi-inject-btn').disabled, false);

  // verify inline style actually landed in processedHtml
  H.checkContains('inline style applied', st.processedHtml, 'font-weight');

  // ---- inject ----
  doc.getElementById('mpi-inject-btn').click();
  await new Promise(r => setTimeout(r, 100));
  H.checkContains('editor got content', w.__pm.innerHTML, 'hi');
  H.checkContains('editor got bold', w.__pm.innerHTML, 'font-weight');
  H.checkContains('editor kept inline color', w.__pm.innerHTML, 'color: blue');
  H.check('inject btn now says 清空内容', doc.getElementById('mpi-inject-btn').textContent.trim(), '清空内容');

  // ---- clear via inject button ----
  doc.getElementById('mpi-inject-btn').click();
  await new Promise(r => setTimeout(r, 100));
  H.check('editor cleared', w.__pm.innerHTML, '<section><span leaf=""><br class="ProseMirror-trailingBreak"></span></section>');
  H.check('textarea cleared', ta.value, '');

  // ---- reset via clear button ----
  ta.value = '<p>x</p>';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 500));
  doc.getElementById('mpi-clear-btn').click();
  await new Promise(r => setTimeout(r, 50));
  H.check('clear btn empties textarea', ta.value, '');
  H.check('clear btn disables inject', doc.getElementById('mpi-inject-btn').disabled, true);

  H.summary();
})();
